import { normalizeAngle, lerp, clamp } from '../shared/constants.js';

const TOKEN_STORAGE_KEY = 'moto_online_session_v1';

export function resolveBackendConfig() {
  const cfg = (typeof window !== 'undefined' && window.MOTO_NET) || {};
  const isLocalHost =
    typeof location !== 'undefined' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1');

  const rawApi = String(cfg.apiBase || '').trim().replace(/\/+$/, '');
  const rawWs = String(cfg.wsUrl || '').trim().replace(/\/+$/, '');

  if (rawWs) {
    const api = rawApi || rawWs.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    return { configured: true, apiBase: api, wsUrl: rawWs };
  }
  if (rawApi) {
    const ws = rawApi.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return { configured: true, apiBase: rawApi, wsUrl: ws };
  }
  if (isLocalHost) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return {
      configured: true,
      apiBase: location.origin,
      wsUrl: `${proto}//${location.host}`,
    };
  }
  return { configured: false, apiBase: '', wsUrl: '' };
}

export function saveOnlineSession(code, token, playerId) {
  try {
    sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify({ code, token, playerId, savedAt: Date.now() }));
  } catch {}
}

export function loadOnlineSession() {
  try {
    const raw = sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data?.code || !data?.token) return null;
    if (Date.now() - (data.savedAt || 0) > 15 * 60 * 1000) return null;
    return data;
  } catch {
    return null;
  }
}

export function clearOnlineSession() {
  try { sessionStorage.removeItem(TOKEN_STORAGE_KEY); } catch {}
}

export class MotoOnlineClient {
  constructor() {
    this.config = resolveBackendConfig();
    this.ws = null;
    this.status = 'idle'; // 'idle' | 'waking' | 'connecting' | 'online' | 'reconnecting' | 'offline' | 'unavailable'
    this.rttMs = null;
    this.playerId = null;
    this.token = null;
    this.room = null;
    this.results = null;
    this.manualClose = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.inputSeq = 0;

    // Interpolation buffers
    this.snapshots = []; // [{ recvAt, data }]
    this.trailMap = new Map(); // riderId -> [{ x, z, t }]
    this.latestEvents = [];
    this.lastCountdown = null;

    this.listeners = {
      status: [],
      room: [],
      countdown: [],
      snapshot: [],
      finished: [],
      rematch: [],
      forfeit: [],
      error: [],
      ping: [],
    };
  }

  on(event, fn) {
    if (this.listeners[event]) this.listeners[event].push(fn);
  }

  _emit(event, payload) {
    for (const fn of this.listeners[event] || []) fn(payload);
  }

  _setStatus(status, detail = '') {
    this.status = status;
    this._emit('status', { status, detail });
  }

  isConnected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  async wakeAndConnect({ maxAttempts = 10, retryDelayMs = 2500 } = {}) {
    this.config = resolveBackendConfig();
    if (!this.config.configured) {
      this._setStatus('unavailable', 'Online server URL is not configured for this build.');
      return false;
    }
    if (this.isConnected()) {
      this._setStatus('online', '');
      return true;
    }

    this.manualClose = false;
    // Ping /api/health first so sleeping Render free instances wake gracefully
    let awake = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.manualClose) return false;
      this._setStatus(attempt === 1 ? 'connecting' : 'waking', attempt === 1 ? 'Connecting to server...' : `Waking server (${attempt}/${maxAttempts})...`);
      try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(`${this.config.apiBase}/api/health`, {
          cache: 'no-store',
          signal: ctrl.signal,
        });
        clearTimeout(tid);
        if (res.ok) {
          awake = true;
          break;
        }
      } catch {
        // server may still be waking from sleep
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
      }
    }

    if (!awake) {
      this._setStatus('offline', 'Could not reach the online server. Solo mode is still ready.');
      return false;
    }
    return this._openSocket();
  }

  _openSocket() {
    return new Promise((resolve) => {
      if (this.ws) {
        try { this.ws.close(); } catch {}
        this.ws = null;
      }
      this._setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting', this.reconnectAttempts > 0 ? 'Reconnecting...' : 'Opening live socket...');

      let settled = false;
      const finish = (ok) => {
        if (!settled) { settled = true; resolve(ok); }
      };

      let ws;
      try {
        ws = new WebSocket(this.config.wsUrl);
      } catch {
        this._setStatus('offline', 'Unable to open WebSocket connection.');
        finish(false);
        return;
      }
      this.ws = ws;

      const openTimeout = setTimeout(() => {
        if (!settled) {
          try { ws.close(); } catch {}
          this._setStatus('offline', 'Connection timed out.');
          finish(false);
        }
      }, 9000);

      ws.addEventListener('open', () => {
        clearTimeout(openTimeout);
        if (this.manualClose) { ws.close(); finish(false); return; }
        this.reconnectAttempts = 0;
        this._setStatus('online', '');
        this._startPingLoop();
        // Auto-reconnect if we were mid-room with a stored opaque token
        if (this.room?.code && this.token) {
          this.send({ type: 'reconnect_room', code: this.room.code, token: this.token });
        }
        finish(true);
      });

      ws.addEventListener('message', (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        this._handleMessage(msg);
      });

      ws.addEventListener('close', () => {
        clearTimeout(openTimeout);
        this._stopPingLoop();
        if (this.ws === ws) this.ws = null;
        if (this.manualClose) {
          this._setStatus('idle', '');
          finish(false);
          return;
        }
        if (this.room?.code && this.token && this.reconnectAttempts < 6) {
          this.reconnectAttempts += 1;
          this._setStatus('reconnecting', `Reconnecting (${this.reconnectAttempts}/6)...`);
          this.reconnectTimer = setTimeout(() => {
            if (!this.manualClose && !this.isConnected()) this._openSocket();
          }, 1500);
        } else {
          this._setStatus('offline', 'Disconnected from server.');
        }
        finish(false);
      });

      ws.addEventListener('error', () => {
        clearTimeout(openTimeout);
        if (!settled) finish(false);
      });
    });
  }

  _startPingLoop() {
    this._stopPingLoop();
    const sendPing = () => {
      if (this.isConnected()) this.send({ type: 'ping', t: performance.now() });
    };
    sendPing();
    this.pingTimer = setInterval(sendPing, 3000);
  }

  _stopPingLoop() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'welcome':
        break;
      case 'pong':
        this.rttMs = Math.max(1, Math.round(performance.now() - Number(msg.t || 0)));
        this._emit('ping', this.rttMs);
        break;
      case 'room_joined':
        this.playerId = msg.playerId;
        this.token = msg.token;
        this.room = msg.room;
        this.results = null;
        this.trailMap.clear();
        this.snapshots = [];
        saveOnlineSession(this.room.code, this.token, this.playerId);
        this._emit('room', { room: this.room, joined: true, reconnected: Boolean(msg.reconnected) });
        break;
      case 'room_state':
        this.room = msg.room;
        this._emit('room', { room: this.room, joined: false });
        break;
      case 'left_room':
        this.room = null;
        this.token = null;
        this.results = null;
        this.snapshots = [];
        this.trailMap.clear();
        clearOnlineSession();
        this._emit('room', { room: null, left: true });
        break;
      case 'countdown':
        this.lastCountdown = msg.value;
        this._emit('countdown', msg.value);
        break;
      case 'snapshot':
        this._applySnapshot(msg);
        this._emit('snapshot', msg);
        break;
      case 'player_forfeit':
        this._emit('forfeit', msg);
        break;
      case 'match_finished':
        this.results = msg.results;
        if (msg.room) this.room = msg.room;
        this._emit('finished', { results: msg.results, room: this.room });
        break;
      case 'rematch_ready':
        this.room = msg.room;
        this.results = null;
        this.snapshots = [];
        this.trailMap.clear();
        this._emit('rematch', msg.room);
        break;
      case 'error':
        this._emit('error', { code: msg.code || 'ERROR', error: msg.error || 'Online error.' });
        break;
      default:
        break;
    }
  }

  _applySnapshot(snap) {
    const recvAt = performance.now();
    if (snap.mode === 'deadline') {
      for (const r of snap.riders || []) {
        if (Array.isArray(r.trailFull)) {
          this.trailMap.set(r.id, r.trailFull.map(([x, z, t]) => ({ x, z, t })));
        } else {
          let cur = this.trailMap.get(r.id);
          if (!cur) {
            cur = [];
            this.trailMap.set(r.id, cur);
          }
          if (r.trailTrim > 0) cur.splice(0, r.trailTrim);
          if (Array.isArray(r.trailAdd)) {
            for (const [x, z, t] of r.trailAdd) cur.push({ x, z, t });
          }
        }
        r.trail = this.trailMap.get(r.id) || [];
        r.trailDirty = true;
      }
      if (Array.isArray(snap.events) && snap.events.length > 0) {
        this.latestEvents.push(...snap.events);
      }
    }

    this.snapshots.push({ recvAt, data: snap });
    if (this.snapshots.length > 18) {
      this.snapshots.splice(0, this.snapshots.length - 18);
    }
  }

  getInterpolatedState(renderDelayMs = 90) {
    if (this.snapshots.length === 0) return null;
    const latest = this.snapshots[this.snapshots.length - 1];
    if (this.snapshots.length === 1) return latest.data;

    const targetTime = performance.now() - renderDelayMs;
    let a = this.snapshots[0];
    let b = latest;
    for (let i = 0; i < this.snapshots.length - 1; i++) {
      if (this.snapshots[i].recvAt <= targetTime && this.snapshots[i + 1].recvAt >= targetTime) {
        a = this.snapshots[i];
        b = this.snapshots[i + 1];
        break;
      }
    }
    if (targetTime >= latest.recvAt) {
      return latest.data;
    }

    const span = Math.max(1, b.recvAt - a.recvAt);
    const t = clamp((targetTime - a.recvAt) / span, 0, 1);
    const byIdA = new Map((a.data.riders || []).map((r) => [r.id, r]));

    const riders = (b.data.riders || []).map((rb) => {
      const ra = byIdA.get(rb.id);
      if (!ra || ra.crashed !== rb.crashed || ra.alive !== rb.alive) {
        return { ...rb, trail: this.trailMap.get(rb.id) || rb.trail || [] };
      }
      // Guard teleport/respawn jumps from interpolating across the track
      if (Math.hypot(rb.x - ra.x, rb.z - ra.z) > 18) {
        return { ...rb, trail: this.trailMap.get(rb.id) || rb.trail || [] };
      }
      return {
        ...rb,
        x: lerp(ra.x, rb.x, t),
        y: lerp(ra.y, rb.y, t),
        z: lerp(ra.z, rb.z, t),
        yaw: normalizeAngle(ra.yaw + normalizeAngle(rb.yaw - ra.yaw) * t),
        lean: lerp(ra.lean || 0, rb.lean || 0, t),
        speed: lerp(ra.speed || 0, rb.speed || 0, t),
        trail: this.trailMap.get(rb.id) || rb.trail || [],
      };
    });

    return {
      ...b.data,
      riders,
    };
  }

  consumeEvents() {
    if (this.latestEvents.length === 0) return [];
    const out = this.latestEvents;
    this.latestEvents = [];
    return out;
  }

  send(obj) {
    if (!this.isConnected()) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  createRoom({ name, riderId, mode, trackId, arenaId }) {
    this.inputSeq = 0;
    return this.send({ type: 'create_room', name, riderId, mode, trackId, arenaId });
  }

  joinRoom({ code, name, riderId }) {
    this.inputSeq = 0;
    return this.send({ type: 'join_room', code: String(code || '').trim().toUpperCase(), name, riderId });
  }

  reconnectWithStored() {
    const saved = loadOnlineSession();
    if (!saved) return false;
    this.room = { code: saved.code };
    this.token = saved.token;
    this.playerId = saved.playerId;
    return this.send({ type: 'reconnect_room', code: saved.code, token: saved.token });
  }

  setReady(ready) { return this.send({ type: 'set_ready', ready: Boolean(ready) }); }
  setRider(riderId) { return this.send({ type: 'set_rider', riderId }); }
  updateSettings(settings) { return this.send({ type: 'update_settings', ...settings }); }
  startMatch() { return this.send({ type: 'start_match' }); }
  requestRematch() { return this.send({ type: 'request_rematch' }); }
  leaveRoom() {
    clearOnlineSession();
    this.send({ type: 'leave_room' });
    this.room = null;
    this.token = null;
    this.results = null;
    this.snapshots = [];
    this.trailMap.clear();
  }
  forfeitMatch() {
    clearOnlineSession();
    this.send({ type: 'forfeit' });
  }

  sendInput(inp) {
    this.inputSeq += 1;
    return this.send({
      type: 'input',
      seq: this.inputSeq,
      steer: inp.steer || 0,
      throttle: inp.throttle || 0,
      brake: inp.brake || 0,
      boost: Boolean(inp.boost),
      nitro: Boolean(inp.nitro),
      hop: Boolean(inp.hop),
      zoned: Boolean(inp.zoned),
    });
  }

  disconnect() {
    this.manualClose = true;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this._stopPingLoop();
    if (this.ws) { try { this.ws.close(); } catch {} this.ws = null; }
    this._setStatus('idle', '');
  }
}
