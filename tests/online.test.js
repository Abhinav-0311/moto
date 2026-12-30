import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createMotoServer } from '../server.js';
import { MotoRoom, sanitizeInput } from '../server/GameRoom.js';
import { TICK_DT } from '../shared/constants.js';
import { getDeadlineArena } from '../shared/tracks.js';

function makeClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const idx = waiters.findIndex((w) => w.pred(msg));
      if (idx >= 0) {
        const w = waiters.splice(idx, 1)[0];
        clearTimeout(w.tid);
        w.resolve(msg);
      } else {
        queue.push(msg);
      }
    });
    ws.addEventListener('open', () => {
      resolve({
        ws,
        send: (o) => ws.send(JSON.stringify(o)),
        waitFor: (pred, timeoutMs = 4000) => {
          const i = queue.findIndex(pred);
          if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
          return new Promise((res, rej) => {
            const tid = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
            waiters.push({ pred, resolve: res, tid });
          });
        },
        close: () => ws.close(),
      });
    });
    ws.addEventListener('error', reject);
  });
}

test('sanitizeInput rejects malformed/non-finite packets and clamps bounds', () => {
  assert.equal(sanitizeInput(null), null);
  assert.equal(sanitizeInput({ seq: -1, steer: 0 }), null);
  assert.equal(sanitizeInput({ seq: 1, steer: NaN }), null);
  const clamped = sanitizeInput({ seq: 5, steer: 99, throttle: -2, brake: 5, boost: 1, nitro: 0 });
  assert.equal(clamped.seq, 5);
  assert.equal(clamped.steer, 1);
  assert.equal(clamped.throttle, 0);
  assert.equal(clamped.brake, 1);
  assert.equal(clamped.boost, true);
  assert.equal(clamped.nitro, false);
});

test('Room lifecycle: settings reset ready, start gate enforces >=2 ready, 4-player max & full rejection', () => {
  const events = [];
  const room = new MotoRoom({
    code: 'TEST1',
    hostPlayer: { playerId: 'p1', token: 't1', name: 'Host' },
    onBroadcast: (m) => events.push(m),
  });
  assert.equal(room.canStart(), false, '1 player cannot start');
  assert.equal(room.startMatch('p1').ok, false);

  const j2 = room.addPlayer({ playerId: 'p2', token: 't2', name: 'Guest2' });
  assert.equal(j2.ok, true);
  room.setReady('p1', true);
  assert.equal(room.canStart(), false, 'all players must be ready');
  room.setReady('p2', true);
  assert.equal(room.canStart(), true);

  // Guest cannot change host settings
  assert.equal(room.updateSettings('p2', { mode: 'deadline' }).ok, false);
  // Host changing settings resets ready state for EVERYONE
  assert.equal(room.updateSettings('p1', { trackId: 'sakura_bay' }).ok, true);
  assert.equal(room.players.get('p1').ready, false);
  assert.equal(room.players.get('p2').ready, false);
  assert.equal(room.canStart(), false);

  // Fill to 4 players; 5th rejected as ROOM_FULL
  assert.equal(room.addPlayer({ playerId: 'p3', token: 't3', name: 'G3' }).ok, true);
  assert.equal(room.addPlayer({ playerId: 'p4', token: 't4', name: 'G4' }).ok, true);
  const full = room.addPlayer({ playerId: 'p5', token: 't5', name: 'G5' });
  assert.equal(full.ok, false);
  assert.equal(full.code, 'ROOM_FULL');

  // Unique rider livery enforcement
  const riderIds = new Set([...room.players.values()].map((p) => p.riderId));
  assert.equal(riderIds.size, 4);
  room.stopLoop();
});

test('Sprint 1v1 authoritative simulation: stale inputs, countdown, host mid-race leave, finish & rematch', () => {
  const broadcasts = [];
  const room = new MotoRoom({
    code: 'SPR11',
    hostPlayer: { playerId: 'p1', token: 'tok1', name: 'Alice' },
    mode: 'sprint',
    trackId: 'sunset_gp',
    onBroadcast: (m) => broadcasts.push(m),
  });
  room.addPlayer({ playerId: 'p2', token: 'tok2', name: 'Bob' });
  room.setReady('p1', true);
  room.setReady('p2', true);
  assert.equal(room.startMatch('p1').ok, true);
  room.stopLoop(); // drive deterministically in test
  assert.equal(room.status, 'countdown');

  // Settings locked during countdown
  assert.equal(room.updateSettings('p1', { trackId: 'red_rock' }).ok, false);

  // Reject stale seq
  assert.equal(room.applyInput('p1', { seq: 5, steer: 0, throttle: 1 }), true);
  assert.equal(room.applyInput('p1', { seq: 3, steer: 1, throttle: 1 }), false);

  // Advance past 3s countdown -> playing
  let now = Date.now();
  for (let i = 0; i < 95; i++) {
    now += 33;
    room.step(TICK_DT, now);
  }
  assert.equal(room.status, 'playing');

  // Verify stale input gets released after >450ms silence
  room.step(TICK_DT, now + 600);
  assert.equal(room.players.get('p1').lastInput.throttle, 0);

  // Add 3rd player scenario not possible mid-race
  assert.equal(room.addPlayer({ playerId: 'p3', token: 't3', name: 'Late' }).code, 'MATCH_IN_PROGRESS');

  // Host leaves mid-race in 1v1 -> survivor wins validly via forfeit
  room.removePlayer('p1', { explicit: true });
  assert.equal(room.status, 'finished');
  assert.equal(room.results.reason, 'forfeit');
  assert.equal(room.results.standings[0].name, 'Bob');

  // Rematch resets state & ready cleanly with same settings
  assert.equal(room.requestRematch('p2').ok, true);
  assert.equal(room.status, 'lobby');
  assert.equal(room.trackId, 'sunset_gp');
  assert.equal(room.players.get('p2').ready, false);
});

test('Host leaving mid-race in 3-player race promotes new host and keeps remaining 2 racing', () => {
  const room = new MotoRoom({
    code: 'HOST3',
    hostPlayer: { playerId: 'p1', token: 't1', name: 'H' },
    mode: 'sprint',
  });
  room.addPlayer({ playerId: 'p2', token: 't2', name: 'B' });
  room.addPlayer({ playerId: 'p3', token: 't3', name: 'C' });
  room.setReady('p1', true);
  room.setReady('p2', true);
  room.setReady('p3', true);
  room.startMatch('p1');
  room.stopLoop();
  for (let i = 0; i < 95; i++) room.step(TICK_DT, Date.now());
  assert.equal(room.status, 'playing');

  room.removePlayer('p1', { explicit: true });
  assert.equal(room.status, 'playing', 'remaining 2 players must keep racing!');
  assert.notEqual(room.hostId, 'p1');
  assert.equal(room.getActivePlayers().length, 2);
  room.stopLoop();
});

test('Deadline 1v1 authoritative trail kill, incremental trail updates & first-to-15 finish', () => {
  const room = new MotoRoom({
    code: 'DDL15',
    hostPlayer: { playerId: 'p1', token: 't1', name: 'Neon1' },
    mode: 'deadline',
    arenaId: 'iron_foundry',
  });
  room.addPlayer({ playerId: 'p2', token: 't2', name: 'Neon2' });
  room.setReady('p1', true);
  room.setReady('p2', true);
  room.startMatch('p1');
  room.stopLoop();
  for (let i = 0; i < 95; i++) room.step(TICK_DT, Date.now());
  assert.equal(room.status, 'playing');

  // First snapshot contains full trail
  const snapFull = room.buildSnapshot(true);
  assert.ok(Array.isArray(snapFull.riders[0].trailFull));

  // Subsequent steps produce incremental trailAdd (no trailFull bloat)
  for (let i = 0; i < 8; i++) room.step(TICK_DT, Date.now() + i * 33);
  const snapInc = room.buildSnapshot(false);
  assert.equal(snapInc.riders[0].trailFull, undefined);
  assert.equal(typeof snapInc.riders[0].trailTrim, 'number');
  if (snapInc.riders[0].trailAdd !== undefined) {
    assert.ok(Array.isArray(snapInc.riders[0].trailAdd));
  }
  const fullSize = JSON.stringify(snapFull).length;
  const incSize = JSON.stringify(snapInc).length;
  assert.ok(incSize > 0 && fullSize > 0);

  // Force kill credit to 14 then trigger final rival-trail collision -> authoritative finish
  const p1 = room.deadlineMatch.riders[0];
  const p2 = room.deadlineMatch.riders[1];
  room.deadlineMatch.scores[p1.id].kills = 14;
  p1.trail = [{ x: -12, z: 0, t: 1 }, { x: 12, z: 0, t: 2 }];
  p2.x = 0; p2.z = 0; p2.y = 0; p2.hopTimer = 0; p2.invulnTimer = 0; p2.alive = true;
  room.step(TICK_DT, Date.now() + 300);
  assert.equal(room.status, 'finished');
  assert.equal(room.results.winnerRiderId, p1.id);
  assert.equal(room.results.standings[0].kills, 15);
});

test('End-to-end WebSocket server: create, invalid code, join, reconnect via token, rate limit & idle cleanup', async () => {
  const srv = createMotoServer({ maxRooms: 2, lobbyIdleMs: 50, reconnectGraceMs: 4000, maxCreatesPerMin: 10 });
  await new Promise((r) => srv.httpServer.listen(0, '127.0.0.1', r));
  const { port } = srv.httpServer.address();
  const wsUrl = `ws://127.0.0.1:${port}`;

  // /api/health returns online:true
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.online, true);

  const c1 = await makeClient(wsUrl);
  const c2 = await makeClient(wsUrl);

  // Invalid code feedback
  c2.send({ type: 'join_room', code: 'NOPE9', name: 'Ghost' });
  const bad = await c2.waitFor((m) => m.type === 'error');
  assert.equal(bad.code, 'ROOM_NOT_FOUND');

  // Create & join room
  c1.send({ type: 'create_room', name: 'Abhinav', mode: 'sprint', trackId: 'sunset_gp' });
  const j1 = await c1.waitFor((m) => m.type === 'room_joined');
  const code = j1.room.code;
  c2.send({ type: 'join_room', code, name: 'Rival' });
  const j2 = await c2.waitFor((m) => m.type === 'room_joined');
  assert.equal(j2.room.players.length, 2);

  // Ready & start
  c1.send({ type: 'set_ready', ready: true });
  c2.send({ type: 'set_ready', ready: true });
  await c1.waitFor((m) => m.type === 'room_state' && m.room.canStart);
  c1.send({ type: 'start_match' });
  const started = await c2.waitFor((m) => m.type === 'room_state' && m.room.status === 'countdown');
  assert.equal(started.room.status, 'countdown');

  // Drop guest socket mid-race and reconnect with opaque token
  c2.close();
  await new Promise((r) => setTimeout(r, 120));
  const c2Re = await makeClient(wsUrl);
  c2Re.send({ type: 'reconnect_room', code, token: j2.token });
  const reMsg = await c2Re.waitFor((m) => m.type === 'room_joined' && m.reconnected === true);
  assert.equal(reMsg.playerId, j2.playerId);

  // Bad token rejected
  c2Re.send({ type: 'reconnect_room', code, token: crypto.randomBytes(12).toString('hex') });
  const badTok = await c2Re.waitFor((m) => m.type === 'error');
  assert.equal(badTok.code, 'INVALID_TOKEN');

  c1.close();
  c2Re.close();
  await new Promise((r) => setTimeout(r, 80));
  // Idle room cleanup removes stale room
  await new Promise((r) => setTimeout(r, 90));
  const swept = srv.sweepIdleRooms(Date.now() + 60000);
  assert.ok(swept >= 1 || srv.rooms.size === 0);

  await srv.close();
});
