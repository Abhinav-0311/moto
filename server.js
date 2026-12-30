import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROOM_CODE_ALPHABET } from './shared/constants.js';
import { attachWebSocketServer } from './server/wsServer.js';
import { MotoRoom, sanitizeDisplayName } from './server/GameRoom.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_DIR = path.join(__dirname, 'public');
const SHARED_DIR = path.join(__dirname, 'shared');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.glb', '.gltf']);
const gzipCache = new Map();

function generateRoomCode(rooms) {
  for (let i = 0; i < 64; i++) {
    let code = '';
    for (let j = 0; j < 5; j++) {
      code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return `M${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

function safeResolve(baseDir, relPath) {
  const clean = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.join(baseDir, clean);
  if (!full.startsWith(baseDir)) return null;
  return full;
}

export function createMotoServer(options = {}) {
  const maxRooms = Number.isFinite(options.maxRooms) ? options.maxRooms : Number(process.env.MAX_ROOMS || 40);
  const maxConnPerIp = Number.isFinite(options.maxConnPerIp) ? options.maxConnPerIp : Number(process.env.MAX_CONN_PER_IP || 12);
  const lobbyIdleMs = Number.isFinite(options.lobbyIdleMs) ? options.lobbyIdleMs : Number(process.env.LOBBY_IDLE_MS || 15 * 60 * 1000);
  const sweepMs = Number.isFinite(options.sweepMs) ? options.sweepMs : 30000;
  const maxWsMsgPerSec = Number.isFinite(options.maxWsMsgPerSec) ? options.maxWsMsgPerSec : Number(process.env.MAX_WS_MSG_PER_SEC || 60);
  const maxCreatesPerMin = Number.isFinite(options.maxCreatesPerMin) ? options.maxCreatesPerMin : Number(process.env.MAX_CREATES_PER_MIN || 10);
  const reconnectGraceMs = Number.isFinite(options.reconnectGraceMs) ? options.reconnectGraceMs : 15000;
  const finishGraceMs = Number.isFinite(options.finishGraceMs) ? options.finishGraceMs : 15000;
  const allowedOrigins = String(options.allowedOrigins ?? process.env.ALLOWED_ORIGINS ?? '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const startedAt = Date.now();
  const rooms = new Map(); // code -> MotoRoom
  const sessions = new Map(); // client -> { playerId, roomCode, ip, rateStart, rateCount }
  const playerClients = new Map(); // playerId -> client
  const ipCounts = new Map(); // ip -> count
  const ipCreates = new Map(); // ip -> [timestamps]

  function setCorsHeaders(req, res) {
    const reqOrigin = req.headers.origin;
    if (allowedOrigins.includes('*')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (reqOrigin && allowedOrigins.includes(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  function broadcastToRoom(code, msg) {
    const room = rooms.get(code);
    if (!room) return;
    const text = JSON.stringify(msg);
    for (const p of room.players.values()) {
      if (!p.connected) continue;
      const ws = playerClients.get(p.playerId);
      if (ws && !ws.closed) ws.sendText(text);
    }
  }

  function sendToPlayer(playerId, msg) {
    const ws = playerClients.get(playerId);
    if (ws && !ws.closed) ws.sendJSON(msg);
  }

  function cleanupRoomIfEmpty(code) {
    const room = rooms.get(code);
    if (!room) return;
    const anyConnected = room.getConnectedPlayers().length > 0;
    const activeGrace = (room.status === 'countdown' || room.status === 'playing') &&
      room.getActivePlayers().some((p) => p.disconnectedAt && Date.now() - p.disconnectedAt < reconnectGraceMs);
    if (room.players.size === 0 || (!anyConnected && !activeGrace)) {
      room.stopLoop();
      rooms.delete(code);
    }
  }

  function sweepIdleRooms(now = Date.now()) {
    let removed = 0;
    for (const [code, room] of rooms.entries()) {
      const noHumans = room.players.size === 0;
      const noConnIdle = room.getConnectedPlayers().length === 0 && (now - room.lastActivityAt > reconnectGraceMs + 5000);
      const stale = now - room.lastActivityAt > lobbyIdleMs;
      if (noHumans || noConnIdle || stale) {
        room.stopLoop();
        rooms.delete(code);
        removed++;
      }
    }
    return removed;
  }

  function allowRoomCreate(ip) {
    const now = Date.now();
    const recent = (ipCreates.get(ip) || []).filter((t) => now - t < 60000);
    if (recent.length >= maxCreatesPerMin) {
      ipCreates.set(ip, recent);
      return false;
    }
    recent.push(now);
    ipCreates.set(ip, recent);
    return true;
  }

  const sweepTimer = setInterval(() => sweepIdleRooms(), sweepMs);
  sweepTimer.unref?.();

  const pingTimer = setInterval(() => {
    for (const ws of sessions.keys()) {
      if (!ws.isAlive) {
        ws.close(1001, 'Ping timeout');
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);
  pingTimer.unref?.();

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      setCorsHeaders(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === '/api/health') {
      setCorsHeaders(req, res);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: true,
        game: 'moto',
        online: true,
        rooms: rooms.size,
        maxRooms,
        connections: sessions.size,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      }));
      return;
    }

    if (url.pathname === '/net-config.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('window.MOTO_NET = { apiBase: "", wsUrl: "" };\n');
      return;
    }

    let decoded;
    try { decoded = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end('Bad Request'); return; }

    let filePath = null;
    if (decoded === '/' || decoded === '/index.html') {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    } else if (decoded.startsWith('/shared/')) {
      filePath = safeResolve(SHARED_DIR, decoded.slice('/shared/'.length));
    } else {
      filePath = safeResolve(PUBLIC_DIR, decoded.replace(/^\/+/, ''));
    }

    if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    const isMedia = ext === '.glb' || ext === '.mp3' || ext === '.png' || ext === '.jpg' || ext === '.webp';
    const cacheControl = isMedia ? 'public, max-age=86400' : 'no-cache';

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      res.end();
      return;
    }

    const acceptGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    if (acceptGzip && COMPRESSIBLE.has(ext) && stat.size > 1024) {
      const cacheKey = `${filePath}|${stat.mtimeMs}|${stat.size}`;
      let gz = gzipCache.get(cacheKey);
      if (!gz) {
        gz = zlib.gzipSync(fs.readFileSync(filePath), { level: 6 });
        if (gzipCache.size > 64) gzipCache.clear();
        gzipCache.set(cacheKey, gz);
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Encoding': 'gzip',
        'Content-Length': gz.length,
        ETag: etag,
        Vary: 'Accept-Encoding',
        'Cache-Control': cacheControl,
      });
      res.end(gz);
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      ETag: etag,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(filePath).pipe(res);
  });

  function detachSessionFromRoom(session, { explicit = false } = {}) {
    if (!session.roomCode) return;
    const code = session.roomCode;
    const room = rooms.get(code);
    session.roomCode = null;
    if (!room) return;
    if (session.playerId) {
      playerClients.delete(session.playerId);
      if (explicit) {
        room.removePlayer(session.playerId, { explicit: true });
      } else {
        room.disconnectPlayer(session.playerId);
        // Remove immediately in lobby/finished so vacant seats reopen right away
        if (room.status === 'lobby' || room.status === 'finished') {
          room.removePlayer(session.playerId, { explicit: false });
        }
      }
    }
    if (rooms.has(code)) {
      broadcastToRoom(code, { type: 'room_state', room: room.getPublicState() });
      cleanupRoomIfEmpty(code);
    }
  }

  attachWebSocketServer(httpServer, (ws, req) => {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ip = forwarded || req.socket.remoteAddress || 'unknown';
    const curIpCount = ipCounts.get(ip) || 0;
    if (curIpCount >= maxConnPerIp) {
      ws.sendJSON({ type: 'error', code: 'RATE_LIMITED', error: 'Too many connections from this network.' });
      ws.close(1013, 'Too many connections');
      return;
    }
    ipCounts.set(ip, curIpCount + 1);

    const session = {
      playerId: null,
      roomCode: null,
      ip,
      rateStart: Date.now(),
      rateCount: 0,
    };
    sessions.set(ws, session);
    ws.sendJSON({ type: 'welcome', online: true });

    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - session.rateStart >= 1000) {
        session.rateStart = now;
        session.rateCount = 0;
      }
      session.rateCount += 1;
      if (session.rateCount > maxWsMsgPerSec) {
        ws.sendJSON({ type: 'error', code: 'RATE_LIMITED', error: 'Sending messages too fast.' });
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        ws.sendJSON({ type: 'error', code: 'BAD_JSON', error: 'Invalid message format.' });
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'ping': {
          ws.sendJSON({ type: 'pong', t: Number(msg.t) || now, s: now });
          break;
        }

        case 'create_room': {
          if (!allowRoomCreate(ip)) {
            ws.sendJSON({ type: 'error', code: 'RATE_LIMITED', error: 'Too many rooms created. Wait a moment.' });
            break;
          }
          if (rooms.size >= maxRooms) {
            sweepIdleRooms(now);
            if (rooms.size >= maxRooms) {
              ws.sendJSON({ type: 'error', code: 'SERVER_FULL', error: 'Online servers are full right now. Try Solo or wait a minute.' });
              break;
            }
          }
          if (session.roomCode) detachSessionFromRoom(session, { explicit: true });

          const playerId = `p_${crypto.randomBytes(6).toString('hex')}`;
          const token = crypto.randomBytes(18).toString('hex');
          const code = generateRoomCode(rooms);
          const room = new MotoRoom({
            code,
            hostPlayer: {
              playerId,
              token,
              name: sanitizeDisplayName(msg.name),
              riderId: msg.riderId,
            },
            mode: msg.mode,
            trackId: msg.trackId,
            arenaId: msg.arenaId,
            reconnectGraceMs,
            finishGraceMs,
            onBroadcast: (payload) => broadcastToRoom(code, payload),
            onSendTo: (targetId, payload) => sendToPlayer(targetId, payload),
          });
          rooms.set(code, room);
          session.playerId = playerId;
          session.roomCode = code;
          playerClients.set(playerId, ws);

          const self = room.players.get(playerId);
          ws.sendJSON({
            type: 'room_joined',
            playerId,
            token: self.token,
            room: room.getPublicState(),
          });
          break;
        }

        case 'join_room': {
          const code = String(msg.code || '').trim().toUpperCase();
          if (!/^[A-Z0-9]{4,6}$/.test(code)) {
            ws.sendJSON({ type: 'error', code: 'INVALID_CODE', error: 'Enter a valid 5-character room code.' });
            break;
          }
          const room = rooms.get(code);
          if (!room) {
            ws.sendJSON({ type: 'error', code: 'ROOM_NOT_FOUND', error: `Room ${code} was not found or expired.` });
            break;
          }
          if (session.roomCode) detachSessionFromRoom(session, { explicit: true });

          const playerId = `p_${crypto.randomBytes(6).toString('hex')}`;
          const res = room.addPlayer({
            playerId,
            name: sanitizeDisplayName(msg.name),
            riderId: msg.riderId,
          });
          if (!res.ok) {
            ws.sendJSON({ type: 'error', code: res.code, error: res.error });
            break;
          }

          session.playerId = playerId;
          session.roomCode = code;
          playerClients.set(playerId, ws);

          ws.sendJSON({
            type: 'room_joined',
            playerId,
            token: res.player.token,
            room: room.getPublicState(),
          });
          broadcastToRoom(code, { type: 'room_state', room: room.getPublicState() });
          break;
        }

        case 'reconnect_room': {
          const code = String(msg.code || '').trim().toUpperCase();
          const room = rooms.get(code);
          if (!room) {
            ws.sendJSON({ type: 'error', code: 'ROOM_NOT_FOUND', error: 'Room has expired.' });
            break;
          }
          const res = room.reconnectPlayer(msg.token);
          if (!res.ok) {
            ws.sendJSON({ type: 'error', code: res.code, error: res.error });
            break;
          }
          const oldWs = playerClients.get(res.player.playerId);
          if (oldWs && oldWs !== ws) oldWs.close(1000, 'Replaced');
          session.playerId = res.player.playerId;
          session.roomCode = code;
          playerClients.set(res.player.playerId, ws);

          ws.sendJSON({
            type: 'room_joined',
            reconnected: true,
            playerId: res.player.playerId,
            token: res.player.token,
            room: room.getPublicState(),
          });
          if (room.status === 'finished' && room.results) {
            ws.sendJSON({ type: 'match_finished', results: room.results, room: room.getPublicState() });
          } else if (room.status === 'playing' || room.status === 'countdown') {
            ws.sendJSON(room.buildSnapshot(true));
          }
          broadcastToRoom(code, { type: 'room_state', room: room.getPublicState() });
          break;
        }

        case 'leave_room':
        case 'forfeit': {
          detachSessionFromRoom(session, { explicit: true });
          ws.sendJSON({ type: 'left_room' });
          break;
        }

        case 'set_ready': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          const res = room.setReady(session.playerId, msg.ready);
          if (!res.ok) ws.sendJSON({ type: 'error', code: res.code, error: res.error });
          else broadcastToRoom(room.code, { type: 'room_state', room: room.getPublicState() });
          break;
        }

        case 'set_rider': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          const res = room.setRider(session.playerId, msg.riderId);
          if (!res.ok) ws.sendJSON({ type: 'error', code: res.code, error: res.error });
          else broadcastToRoom(room.code, { type: 'room_state', room: room.getPublicState() });
          break;
        }

        case 'update_settings': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          const res = room.updateSettings(session.playerId, msg);
          if (!res.ok) ws.sendJSON({ type: 'error', code: res.code, error: res.error });
          else broadcastToRoom(room.code, { type: 'room_state', room: room.getPublicState() });
          break;
        }

        case 'start_match': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          const res = room.startMatch(session.playerId);
          if (!res.ok) ws.sendJSON({ type: 'error', code: res.code, error: res.error });
          break;
        }

        case 'request_rematch': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          const res = room.requestRematch(session.playerId);
          if (!res.ok) ws.sendJSON({ type: 'error', code: res.code, error: res.error });
          break;
        }

        case 'request_resync': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          ws.sendJSON({ type: 'room_state', room: room.getPublicState() });
          if (room.status === 'playing' || room.status === 'countdown') {
            ws.sendJSON(room.buildSnapshot(true));
          }
          break;
        }

        case 'input': {
          const room = rooms.get(session.roomCode);
          if (!room) break;
          room.applyInput(session.playerId, msg, now);
          break;
        }

        default:
          ws.sendJSON({ type: 'error', code: 'UNKNOWN_TYPE', error: 'Unknown message type.' });
      }
    });

    ws.on('close', () => {
      sessions.delete(ws);
      const nextCount = Math.max(0, (ipCounts.get(ip) || 1) - 1);
      if (nextCount === 0) ipCounts.delete(ip);
      else ipCounts.set(ip, nextCount);
      detachSessionFromRoom(session, { explicit: false });
    });
  });

  function close() {
    clearInterval(sweepTimer);
    clearInterval(pingTimer);
    for (const room of rooms.values()) room.stopLoop();
    for (const ws of [...sessions.keys()]) ws.close(1001, 'Server shutting down');
    return new Promise((resolve) => httpServer.close(() => resolve()));
  }

  return { httpServer, rooms, sweepIdleRooms, close };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const PORT = Number(process.env.PORT || 3010);
  const HOST = process.env.HOST || '0.0.0.0';
  const app = createMotoServer();
  app.httpServer.listen(PORT, HOST, () => {
    console.log(`Moto server listening at http://${HOST}:${PORT}`);
  });
}
