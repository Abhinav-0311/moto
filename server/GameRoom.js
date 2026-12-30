import crypto from 'node:crypto';
import {
  DEADLINE_CONFIG,
  RIDER_PRESETS,
  SNAPSHOT_RATE,
  TICK_DT,
  TICK_RATE,
  clamp,
} from '../shared/constants.js';
import { DEADLINE_ARENAS, TRACK_LIST, getDeadlineArena, getTrack } from '../shared/tracks.js';
import { createRider, resolveRiderCollisions, stepRider, updateStandings } from '../shared/physics.js';
import { createDeadlineMatch, stepDeadlineMatch } from '../shared/deadline.js';

export const MIN_ROOM_PLAYERS = 2;
export const MAX_ROOM_PLAYERS = 4;
export const COUNTDOWN_SECONDS = 3.0;
export const INPUT_STALE_MS = 450;
export const FINISH_GRACE_MS = 15000;
export const RECONNECT_GRACE_MS = 15000;

const VALID_TRACK_IDS = new Set(TRACK_LIST.map((t) => t.id));
const VALID_ARENA_IDS = new Set(DEADLINE_ARENAS.map((a) => a.id));
const VALID_RIDER_IDS = new Set(RIDER_PRESETS.map((p) => p.id));

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function emptyInput() {
  return { steer: 0, throttle: 0, brake: 0, boost: false, nitro: false, hop: false, zoned: false };
}

export function sanitizeDisplayName(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^\w\s\-]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 16);
  return cleaned || `Rider${crypto.randomInt(100, 999)}`;
}

export function sanitizeInput(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const seq = Number(raw.seq);
  if (!Number.isFinite(seq) || seq < 0 || seq > 1e9) return null;
  const steer = Number(raw.steer);
  const throttle = Number(raw.throttle);
  const brake = Number(raw.brake);
  if (!Number.isFinite(steer) && raw.steer !== undefined) return null;
  return {
    seq: Math.floor(seq),
    steer: clamp(Number.isFinite(steer) ? steer : 0, -1, 1),
    throttle: clamp(Number.isFinite(throttle) ? throttle : 0, 0, 1),
    brake: clamp(Number.isFinite(brake) ? brake : 0, 0, 1),
    boost: Boolean(raw.boost),
    nitro: Boolean(raw.nitro),
    hop: Boolean(raw.hop),
    zoned: Boolean(raw.zoned),
  };
}

export class MotoRoom {
  constructor({ code, hostPlayer, mode = 'sprint', trackId = 'sunset_gp', arenaId = 'iron_foundry', reconnectGraceMs = RECONNECT_GRACE_MS, finishGraceMs = FINISH_GRACE_MS, onBroadcast = null, onSendTo = null } = {}) {
    this.code = code;
    this.status = 'lobby'; // 'lobby' | 'countdown' | 'playing' | 'finished'
    this.mode = mode === 'deadline' ? 'deadline' : 'sprint';
    this.trackId = VALID_TRACK_IDS.has(trackId) ? trackId : 'sunset_gp';
    this.arenaId = VALID_ARENA_IDS.has(arenaId) ? arenaId : 'iron_foundry';
    this.reconnectGraceMs = reconnectGraceMs;
    this.finishGraceMs = finishGraceMs;
    this.onBroadcast = onBroadcast || (() => {});
    this.onSendTo = onSendTo || (() => {});

    this.players = new Map(); // playerId -> playerState
    this.hostId = hostPlayer.playerId;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();

    // Active match state
    this.track = null;
    this.arena = null;
    this.sprintRiders = [];
    this.deadlineMatch = null;
    this.elapsedMs = 0;
    this.countdownTimer = 0;
    this.countdownLastInt = 4;
    this.firstFinishAtMs = null;
    this.results = null;
    this.tickCount = 0;
    this.snapshotDivider = Math.max(1, Math.round(TICK_RATE / SNAPSHOT_RATE));
    this.loopTimer = null;
    this.lastTrailSnapshot = new Map(); // riderId -> { len, headTime, lastPt }
    this.needsFullTrail = true;

    this.addPlayer(hostPlayer);
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  getPlayerCount() {
    return this.players.size;
  }

  getConnectedPlayers() {
    return [...this.players.values()].filter((p) => p.connected);
  }

  getActivePlayers() {
    return [...this.players.values()].filter((p) => !p.forfeited);
  }

  getPlayerByToken(token) {
    if (!token || typeof token !== 'string') return null;
    for (const p of this.players.values()) {
      if (p.token === token) return p;
    }
    return null;
  }

  _pickFreeRiderId(preferred) {
    const used = new Set([...this.players.values()].map((p) => p.riderId));
    if (preferred && VALID_RIDER_IDS.has(preferred) && !used.has(preferred)) {
      return preferred;
    }
    for (const preset of RIDER_PRESETS) {
      if (!used.has(preset.id)) return preset.id;
    }
    return null;
  }

  addPlayer({ playerId, token, name, riderId = null }) {
    if (this.status !== 'lobby') {
      return { ok: false, code: 'MATCH_IN_PROGRESS', error: 'That match is already in progress.' };
    }
    if (this.players.size >= MAX_ROOM_PLAYERS) {
      return { ok: false, code: 'ROOM_FULL', error: 'Room is full (4/4 players).' };
    }
    const chosenRider = this._pickFreeRiderId(riderId);
    if (!chosenRider) {
      return { ok: false, code: 'ROOM_FULL', error: 'No rider slots left in this room.' };
    }
    const player = {
      playerId,
      token: token || crypto.randomBytes(18).toString('hex'),
      name: sanitizeDisplayName(name),
      riderId: chosenRider,
      ready: false,
      connected: true,
      forfeited: false,
      joinedAt: Date.now(),
      disconnectedAt: null,
      lastInput: emptyInput(),
      lastInputSeq: 0,
      lastInputAt: 0,
    };
    this.players.set(playerId, player);
    if (!this.hostId || !this.players.has(this.hostId)) {
      this.hostId = playerId;
    }
    this.touch();
    return { ok: true, player };
  }

  reconnectPlayer(token) {
    const player = this.getPlayerByToken(token);
    if (!player) {
      return { ok: false, code: 'INVALID_TOKEN', error: 'Reconnect session expired or invalid.' };
    }
    if (player.forfeited) {
      return { ok: false, code: 'FORFEITED', error: 'Your slot was already forfeited.' };
    }
    player.connected = true;
    player.disconnectedAt = null;
    player.lastInput = emptyInput();
    player.lastInputAt = 0;
    this.touch();
    if (this.status === 'playing' || this.status === 'countdown') {
      this.onSendTo(player.playerId, this.buildSnapshot(true));
    }
    return { ok: true, player };
  }

  disconnectPlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return null;
    player.connected = false;
    player.disconnectedAt = Date.now();
    player.lastInput = emptyInput();
    this.touch();

    if (this.status === 'lobby' || this.status === 'finished') {
      // Remove disconnected player immediately in lobby/results after brief cleanup handled by server
      return { mode: 'grace' };
    }
    // Mid-race: keep slot alive for reconnectGraceMs; bike coasts safely with released inputs
    return { mode: 'grace', graceMs: this.reconnectGraceMs };
  }

  removePlayer(playerId, { explicit = false } = {}) {
    const player = this.players.get(playerId);
    if (!player) return false;
    const wasHost = this.hostId === playerId;
    this.touch();

    if (this.status === 'countdown' || this.status === 'playing') {
      // Never delete mid-race rider silently — mark forfeited so remaining racers stay consistent!
      player.connected = false;
      player.forfeited = true;
      player.lastInput = emptyInput();
      if (wasHost) this._promoteNextHost();
      this._handleActiveForfeit(player, explicit ? 'left' : 'disconnected');
      return true;
    }

    this.players.delete(playerId);
    if (wasHost) this._promoteNextHost();
    if (this.players.size === 0) {
      this.stopLoop();
    }
    return true;
  }

  _promoteNextHost() {
    const next = [...this.players.values()]
      .filter((p) => p.connected && !p.forfeited)
      .sort((a, b) => a.joinedAt - b.joinedAt)[0]
      || [...this.players.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0];
    this.hostId = next ? next.playerId : null;
  }

  _handleActiveForfeit(player, reason) {
    if (this.mode === 'sprint') {
      const r = this.sprintRiders.find((x) => x.id === player.riderId);
      if (r && !r.finished) {
        r.forfeited = true;
        r.speed = 0;
        r.totalProgress = -100 - r.place;
      }
      updateStandings(this.sprintRiders);
      this.onBroadcast({
        type: 'player_forfeit',
        playerId: player.playerId,
        riderId: player.riderId,
        name: player.name,
        reason,
      });
      // Remaining player(s) keep racing cleanly!
      const activeLeft = this.getActivePlayers();
      if (activeLeft.length === 0) {
        this.finishMatch('aborted');
      } else if (activeLeft.length === 1) {
        // Still produce a valid result immediately when opponent leaves/forfeits 1v1
        const survivor = this.sprintRiders.find((x) => x.id === activeLeft[0].riderId);
        if (survivor && !survivor.finished) {
          survivor.finished = true;
          survivor.finishTimeMs = Math.round(this.elapsedMs);
          survivor.totalProgress = this.track.laps + 100 - survivor.finishTimeMs * 0.0001;
        }
        updateStandings(this.sprintRiders);
        this.finishMatch('forfeit');
      }
    } else if (this.mode === 'deadline' && this.deadlineMatch) {
      const r = this.deadlineMatch.riders.find((x) => x.id === player.riderId);
      if (r) {
        r.alive = false;
        r.forfeited = true;
        r.trail = [];
        r.trailDirty = true;
      }
      this.onBroadcast({
        type: 'player_forfeit',
        playerId: player.playerId,
        riderId: player.riderId,
        name: player.name,
        reason,
      });
      const activeLeft = this.getActivePlayers();
      if (activeLeft.length <= 1) {
        if (activeLeft.length === 1) {
          this.deadlineMatch.matchWinnerId = activeLeft[0].riderId;
        }
        this.deadlineMatch.matchOver = true;
        this.finishMatch(activeLeft.length === 1 ? 'forfeit' : 'aborted');
      }
    }
  }

  setReady(playerId, ready) {
    if (this.status !== 'lobby') {
      return { ok: false, code: 'SETTINGS_LOCKED', error: 'Match already started.' };
    }
    const player = this.players.get(playerId);
    if (!player) return { ok: false, code: 'NOT_IN_ROOM', error: 'Player not found.' };
    player.ready = Boolean(ready);
    this.touch();
    return { ok: true };
  }

  setRider(playerId, riderId) {
    if (this.status !== 'lobby') {
      return { ok: false, code: 'SETTINGS_LOCKED', error: 'Cannot change bike after countdown starts.' };
    }
    const player = this.players.get(playerId);
    if (!player) return { ok: false, code: 'NOT_IN_ROOM', error: 'Player not found.' };
    if (!VALID_RIDER_IDS.has(riderId)) {
      return { ok: false, code: 'INVALID_RIDER', error: 'Unknown rider livery.' };
    }
    for (const other of this.players.values()) {
      if (other.playerId !== playerId && other.riderId === riderId) {
        return { ok: false, code: 'RIDER_TAKEN', error: 'That livery is already picked by another player.' };
      }
    }
    player.riderId = riderId;
    this.touch();
    return { ok: true };
  }

  updateSettings(actorId, { mode, trackId, arenaId } = {}) {
    if (actorId !== this.hostId) {
      return { ok: false, code: 'HOST_ONLY', error: 'Only the host can change race settings.' };
    }
    if (this.status !== 'lobby') {
      return { ok: false, code: 'SETTINGS_LOCKED', error: 'Settings are locked once the countdown starts.' };
    }
    let changed = false;
    if (mode !== undefined) {
      const m = mode === 'deadline' ? 'deadline' : mode === 'sprint' ? 'sprint' : null;
      if (!m) return { ok: false, code: 'INVALID_MODE', error: 'Invalid mode.' };
      if (m !== this.mode) { this.mode = m; changed = true; }
    }
    if (trackId !== undefined) {
      if (!VALID_TRACK_IDS.has(trackId)) return { ok: false, code: 'INVALID_TRACK', error: 'Unknown Sprint circuit.' };
      if (trackId !== this.trackId) { this.trackId = trackId; changed = true; }
    }
    if (arenaId !== undefined) {
      if (!VALID_ARENA_IDS.has(arenaId)) return { ok: false, code: 'INVALID_ARENA', error: 'Unknown Deadline arena.' };
      if (arenaId !== this.arenaId) { this.arenaId = arenaId; changed = true; }
    }
    if (changed) {
      // Always reset every player's ready state when settings change!
      for (const p of this.players.values()) p.ready = false;
    }
    this.touch();
    return { ok: true, changed };
  }

  canStart() {
    const connected = this.getConnectedPlayers();
    return (
      this.status === 'lobby' &&
      this.players.size >= MIN_ROOM_PLAYERS &&
      connected.length >= MIN_ROOM_PLAYERS &&
      connected.length === this.players.size &&
      connected.every((p) => p.ready)
    );
  }

  startMatch(actorId) {
    if (actorId !== this.hostId) {
      return { ok: false, code: 'HOST_ONLY', error: 'Only the host can start the race.' };
    }
    if (this.status !== 'lobby') {
      return { ok: false, code: 'ALREADY_STARTED', error: 'Match already started.' };
    }
    if (this.players.size < MIN_ROOM_PLAYERS) {
      return { ok: false, code: 'NEED_PLAYERS', error: 'Need at least 2 players to start.' };
    }
    if (!this.canStart()) {
      return { ok: false, code: 'NOT_READY', error: 'Everyone must be connected and ready.' };
    }

    this.elapsedMs = 0;
    this.tickCount = 0;
    this.firstFinishAtMs = null;
    this.results = null;
    this.countdownTimer = COUNTDOWN_SECONDS;
    this.countdownLastInt = 4;
    this.status = 'countdown';
    this.lastTrailSnapshot.clear();
    this.needsFullTrail = true;

    const orderedPlayers = [...this.players.values()].sort((a, b) => a.joinedAt - b.joinedAt);
    for (const p of orderedPlayers) {
      p.forfeited = false;
      p.lastInput = emptyInput();
      p.lastInputSeq = 0;
      p.lastInputAt = 0;
    }

    const presets = orderedPlayers.map((p) => {
      const base = RIDER_PRESETS.find((x) => x.id === p.riderId) || RIDER_PRESETS[0];
      return { ...base, name: p.name };
    });

    if (this.mode === 'deadline') {
      this.arena = getDeadlineArena(this.arenaId);
      this.track = null;
      this.sprintRiders = [];
      this.deadlineMatch = createDeadlineMatch(this.arena, presets, {
        difficulty: 3,
        allBots: false,
        playerId: presets[0].id,
      });
      // Replace spawn presets slice to exact human count (2, 3, or 4)
      this.deadlineMatch.riders = this.deadlineMatch.riders.slice(0, presets.length);
      this.deadlineMatch.riders.forEach((r, idx) => {
        r.isBot = false;
        r.forfeited = false;
        r.name = presets[idx].name;
      });
      this.deadlineMatch.scores = Object.fromEntries(presets.map((p) => [p.id, { kills: 0, deaths: 0, streak: 0 }]));
      // Keep countdown paused at 0 roundTime until GO!
      this.deadlineMatch.roundTime = 0;
    } else {
      this.track = getTrack(this.trackId);
      this.arena = null;
      this.deadlineMatch = null;
      this.sprintRiders = presets.map((preset, idx) => {
        const r = createRider(preset, idx, this.track, { isBot: false, difficulty: 3 });
        r.name = preset.name;
        r.forfeited = false;
        r.speed = 0;
        return r;
      });
      updateStandings(this.sprintRiders);
    }

    this.touch();
    this.onBroadcast({ type: 'room_state', room: this.getPublicState() });
    this.onBroadcast(this.buildSnapshot(true));
    this.startLoop();
    return { ok: true };
  }

  requestRematch(actorId) {
    if (this.status !== 'finished') {
      return { ok: false, code: 'NOT_FINISHED', error: 'Rematch is available after the match ends.' };
    }
    if (!this.players.has(actorId)) {
      return { ok: false, code: 'NOT_IN_ROOM', error: 'Player not in room.' };
    }
    // Remove players who left/forfeited and disconnected
    for (const [pid, p] of this.players.entries()) {
      if (!p.connected) this.players.delete(pid);
    }
    if (!this.players.has(this.hostId)) this._promoteNextHost();

    this.stopLoop();
    this.status = 'lobby';
    this.elapsedMs = 0;
    this.countdownTimer = 0;
    this.countdownLastInt = 4;
    this.firstFinishAtMs = null;
    this.results = null;
    this.sprintRiders = [];
    this.deadlineMatch = null;
    this.lastTrailSnapshot.clear();
    this.needsFullTrail = true;

    for (const p of this.players.values()) {
      p.ready = false;
      p.forfeited = false;
      p.lastInput = emptyInput();
      p.lastInputSeq = 0;
      p.lastInputAt = 0;
    }

    this.touch();
    this.onBroadcast({ type: 'rematch_ready', room: this.getPublicState() });
    return { ok: true };
  }

  applyInput(playerId, rawInput, now = Date.now()) {
    if (this.status !== 'playing' && this.status !== 'countdown') return false;
    const player = this.players.get(playerId);
    if (!player || player.forfeited) return false;
    const clean = sanitizeInput(rawInput);
    if (!clean) return false;
    if (clean.seq <= player.lastInputSeq) return false; // drop stale/duplicate packets
    player.lastInputSeq = clean.seq;
    player.lastInput = clean;
    player.lastInputAt = now;
    this.touch();
    return true;
  }

  startLoop() {
    if (this.loopTimer) return;
    this.loopTimer = setInterval(() => this.step(TICK_DT, Date.now()), Math.round(1000 / TICK_RATE));
  }

  stopLoop() {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  step(dt = TICK_DT, now = Date.now()) {
    if (this.status !== 'countdown' && this.status !== 'playing') {
      this.stopLoop();
      return;
    }

    // Expire disconnected players whose grace window ran out
    for (const p of [...this.players.values()]) {
      if (!p.connected && !p.forfeited && p.disconnectedAt && now - p.disconnectedAt >= this.reconnectGraceMs) {
        this.removePlayer(p.playerId, { explicit: false });
        if (this.status === 'finished') return;
      }
    }

    // Release held inputs for stale/backgrounded clients
    for (const p of this.players.values()) {
      if (p.lastInputAt > 0 && now - p.lastInputAt > INPUT_STALE_MS) {
        p.lastInput = emptyInput();
      }
    }

    if (this.status === 'countdown') {
      this.countdownTimer = Math.max(0, this.countdownTimer - dt);
      const curInt = Math.ceil(this.countdownTimer);
      if (curInt < this.countdownLastInt && curInt >= 1) {
        this.countdownLastInt = curInt;
        this.onBroadcast({ type: 'countdown', value: curInt });
      }
      if (this.countdownTimer <= 0) {
        this.status = 'playing';
        this.onBroadcast({ type: 'countdown', value: 0 });
        if (this.mode === 'sprint') {
          for (const p of this.players.values()) {
            const r = this.sprintRiders.find((x) => x.id === p.riderId);
            if (r && !p.forfeited) {
              const holdingGas = p.lastInput.throttle > 0.2;
              r.speed = holdingGas ? 30 : 18;
              if (holdingGas) r.boostCharge = Math.max(r.boostCharge, 0.3);
            }
          }
        }
      }
      this.tickCount += 1;
      if (this.tickCount % this.snapshotDivider === 0) {
        this.onBroadcast(this.buildSnapshot(false));
      }
      return;
    }

    // Authoritative simulation step
    if (this.mode === 'deadline' && this.deadlineMatch) {
      const inputsById = {};
      for (const p of this.players.values()) {
        const r = this.deadlineMatch.riders.find((x) => x.id === p.riderId);
        if (!r || r.forfeited) continue;
        inputsById[p.riderId] = p.connected ? p.lastInput : emptyInput();
      }
      stepDeadlineMatch(this.deadlineMatch, inputsById, dt);
      // Enforce forfeited riders never respawn
      for (const r of this.deadlineMatch.riders) {
        if (r.forfeited) {
          r.alive = false;
          r.trail = [];
        }
      }
      // Clear single-frame edge actions after consuming
      for (const p of this.players.values()) {
        p.lastInput.hop = false;
        p.lastInput.zoned = false;
      }
      if (this.deadlineMatch.matchOver) {
        this.finishMatch('completed');
        return;
      }
    } else if (this.mode === 'sprint' && this.track) {
      this.elapsedMs += dt * 1000;
      for (const p of this.players.values()) {
        const r = this.sprintRiders.find((x) => x.id === p.riderId);
        if (!r || r.forfeited) continue;
        const inp = p.connected ? p.lastInput : emptyInput();
        stepRider(r, inp, this.track, dt, this.sprintRiders, this.elapsedMs);
        r.lastInputSeq = p.lastInputSeq;
      }
      const activeRiders = this.sprintRiders.filter((r) => !r.forfeited);
      resolveRiderCollisions(activeRiders);
      updateStandings(this.sprintRiders);

      const finishedActive = activeRiders.filter((r) => r.finished);
      if (finishedActive.length > 0 && this.firstFinishAtMs === null) {
        this.firstFinishAtMs = this.elapsedMs;
      }
      const allActiveDone = activeRiders.length > 0 && finishedActive.length === activeRiders.length;
      const graceExpired = this.firstFinishAtMs !== null && this.elapsedMs - this.firstFinishAtMs >= this.finishGraceMs;
      if (allActiveDone || graceExpired) {
        this.finishMatch('completed');
        return;
      }
    }

    this.tickCount += 1;
    if (this.tickCount % this.snapshotDivider === 0) {
      this.onBroadcast(this.buildSnapshot(false));
    }
  }

  finishMatch(reason = 'completed') {
    if (this.status === 'finished') return;
    this.status = 'finished';
    this.stopLoop();
    this.touch();

    if (this.mode === 'deadline' && this.deadlineMatch) {
      const sorted = [...this.deadlineMatch.riders].sort((a, b) => {
        if (Boolean(a.forfeited) !== Boolean(b.forfeited)) return a.forfeited ? 1 : -1;
        const sa = this.deadlineMatch.scores[a.id]?.kills || 0;
        const sb = this.deadlineMatch.scores[b.id]?.kills || 0;
        return sb - sa;
      });
      const winnerId = this.deadlineMatch.matchWinnerId || sorted[0]?.id || null;
      this.results = {
        mode: 'deadline',
        arenaId: this.arenaId,
        reason,
        winnerRiderId: winnerId,
        killsToWin: this.deadlineMatch.killsToWin,
        standings: sorted.map((r, idx) => ({
          place: idx + 1,
          riderId: r.id,
          name: r.name,
          color: r.color,
          kills: this.deadlineMatch.scores[r.id]?.kills || 0,
          deaths: this.deadlineMatch.scores[r.id]?.deaths || 0,
          forfeited: Boolean(r.forfeited),
        })),
      };
    } else {
      const sorted = updateStandings(this.sprintRiders);
      this.results = {
        mode: 'sprint',
        trackId: this.trackId,
        reason,
        winnerRiderId: sorted[0]?.id || null,
        elapsedMs: Math.round(this.elapsedMs),
        standings: sorted.map((r, idx) => ({
          place: idx + 1,
          riderId: r.id,
          name: r.name,
          color: r.color,
          finished: Boolean(r.finished),
          finishTimeMs: r.finished ? Math.round(r.finishTimeMs) : null,
          forfeited: Boolean(r.forfeited),
        })),
      };
    }

    this.onBroadcast({ type: 'match_finished', results: this.results, room: this.getPublicState() });
  }

  buildSnapshot(forceFullTrail = false) {
    const full = forceFullTrail || this.needsFullTrail;
    if (this.mode === 'deadline' && this.deadlineMatch) {
      const m = this.deadlineMatch;
      const riders = m.riders.map((r) => {
        const p = [...this.players.values()].find((x) => x.riderId === r.id);
        const prev = this.lastTrailSnapshot.get(r.id);
        const pts = r.trail || [];
        let trailFull = null;
        let trailAdd = null;
        let trimCount = 0;

        if (full || !prev || pts.length === 0) {
          trailFull = pts.map((pt) => [round2(pt.x), round2(pt.z), round2(pt.t)]);
        } else {
          // Incremental update: send only trimmed count + appended tail points!
          const prevHeadT = prev.headTime;
          let matchedIdx = -1;
          for (let i = 0; i < pts.length; i++) {
            if (Math.abs(pts[i].t - prev.lastTime) < 0.002 && Math.abs(pts[i].x - prev.lastX) < 0.05) {
              matchedIdx = i;
              break;
            }
          }
          if (matchedIdx >= 0) {
            while (trimCount < pts.length && pts[trimCount].t < prevHeadT - 0.002) {
              trimCount++;
            }
            // Compute actual trimmed amount from previous head
            const delta = pts.slice(matchedIdx + 1);
            trailAdd = delta.map((pt) => [round2(pt.x), round2(pt.z), round2(pt.t)]);
            trimCount = Math.max(0, prev.len + delta.length - pts.length);
          } else {
            trailFull = pts.map((pt) => [round2(pt.x), round2(pt.z), round2(pt.t)]);
          }
        }

        if (pts.length > 0) {
          const last = pts[pts.length - 1];
          this.lastTrailSnapshot.set(r.id, {
            len: pts.length,
            headTime: pts[0].t,
            lastTime: last.t,
            lastX: last.x,
          });
        } else {
          this.lastTrailSnapshot.delete(r.id);
        }

        const out = {
          id: r.id,
          name: r.name,
          color: r.color,
          x: round2(r.x),
          y: round2(r.y),
          z: round2(r.z),
          yaw: round3(r.yaw),
          lean: round3(r.lean),
          speed: round2(r.speed),
          alive: Boolean(r.alive),
          forfeited: Boolean(r.forfeited),
          connected: p ? p.connected : false,
          respawnTimer: round2(r.respawnTimer),
          invulnTimer: round2(r.invulnTimer),
          hopTimer: round2(r.hopTimer),
          hopCooldown: round2(r.hopCooldown),
          boostTimer: round2(r.boostTimer),
          boostCooldown: round2(r.boostCooldown),
          zonedTimer: round2(r.zonedTimer),
          zonedCooldown: round2(r.zonedCooldown),
          isBoosting: Boolean(r.isBoosting),
          isNitro: Boolean(r.isNitro),
          impactStrength: round2(r.impactStrength),
          seq: p ? p.lastInputSeq : 0,
        };
        if (trailFull !== null) out.trailFull = trailFull;
        else {
          out.trailTrim = trimCount;
          if (trailAdd && trailAdd.length > 0) out.trailAdd = trailAdd;
        }
        return out;
      });
      this.needsFullTrail = false;
      return {
        type: 'snapshot',
        mode: 'deadline',
        status: this.status,
        serverTime: Date.now(),
        countdownTimer: round2(this.countdownTimer),
        roundTime: round2(m.roundTime),
        halfSize: round2(m.halfSize),
        shrinkWarning: Boolean(m.shrinkWarning),
        killsToWin: m.killsToWin,
        lastKillText: m.lastKillText,
        lastKillTimer: round2(m.lastKillTimer),
        scores: m.scores,
        events: m.events || [],
        riders,
      };
    }

    return {
      type: 'snapshot',
      mode: 'sprint',
      status: this.status,
      serverTime: Date.now(),
      countdownTimer: round2(this.countdownTimer),
      elapsedMs: Math.round(this.elapsedMs),
      riders: this.sprintRiders.map((r) => {
        const p = [...this.players.values()].find((x) => x.riderId === r.id);
        return {
          id: r.id,
          name: r.name,
          color: r.color,
          x: round2(r.x),
          y: round2(r.y),
          z: round2(r.z),
          yaw: round3(r.yaw),
          lean: round3(r.lean),
          speed: round2(r.speed),
          wheelSpin: round2(r.wheelSpin),
          lap: r.lap,
          place: r.place,
          boostCharge: round3(r.boostCharge),
          isBoosting: Boolean(r.isBoosting),
          nitro: round2(r.nitro),
          isNitro: Boolean(r.isNitro),
          isDrafting: Boolean(r.isDrafting),
          isSparking: Boolean(r.isSparking),
          onGravel: Boolean(r.onGravel),
          wallScrape: Boolean(r.wallScrape),
          hitHazard: Boolean(r.hitHazard),
          crashed: Boolean(r.crashed),
          forfeited: Boolean(r.forfeited),
          connected: p ? p.connected : false,
          respawnTimer: round2(r.respawnTimer),
          invulnTimer: round2(r.invulnTimer),
          impactStrength: round2(r.impactStrength),
          finished: Boolean(r.finished),
          finishTimeMs: r.finished ? Math.round(r.finishTimeMs) : 0,
          seq: p ? p.lastInputSeq : 0,
        };
      }),
    };
  }

  getPublicState() {
    return {
      code: this.code,
      status: this.status,
      hostId: this.hostId,
      mode: this.mode,
      trackId: this.trackId,
      arenaId: this.arenaId,
      minPlayers: MIN_ROOM_PLAYERS,
      maxPlayers: MAX_ROOM_PLAYERS,
      canStart: this.canStart(),
      players: [...this.players.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => ({
          playerId: p.playerId,
          name: p.name,
          riderId: p.riderId,
          ready: p.ready,
          connected: p.connected,
          forfeited: p.forfeited,
          isHost: p.playerId === this.hostId,
        })),
    };
  }
}
