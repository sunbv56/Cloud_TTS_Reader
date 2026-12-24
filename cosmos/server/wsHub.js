import crypto from 'node:crypto';
import net from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';

const ROOM_RE = /^[a-z0-9_-]{1,24}$/;
const MAX_ROOMS = 20;
const EMPTY_ROOM_TTL_MS = 60_000;
const MAX_PAYLOAD_BYTES = 2048;
const MAX_CONNECTIONS_PER_IP = 5;
const HEARTBEAT_INTERVAL_MS = 30_000;
const BATCH_INTERVAL_MS = 40; // 25 Hz
const RING_BUFFER_CAP = 200;
const INK_REPLAY_MAX_AGE_MS = 15_000;
const CLEAR_COOLDOWN_MS = 5_000;
const MAX_BUFFERED_AMOUNT = 65_536;
const TOKEN_BUCKET_RATE = 30; // msg/sec
const TOKEN_BUCKET_CAPACITY = 30;
const ALLOWED_MODES = new Set(['ink', 'firefly', 'wave']);

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function getClientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length > 0) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      const rightmost = parts[parts.length - 1];
      if (rightmost && net.isIP(rightmost)) return rightmost;
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isOriginAllowed(origin, hostHeader, allowedOrigins) {
  if (allowedOrigins && allowedOrigins.length > 0) {
    if (!origin) return false;
    const normalized = origin.replace(/\/+$/, '');
    return allowedOrigins.some((o) => o.replace(/\/+$/, '') === normalized);
  }
  // If ALLOWED_ORIGINS is unset, allow missing Origin (local dev / CLI tests) or same-host.
  if (!origin) return true;
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}

function sanitizeStroke(msg, cid, ts) {
  if (!isFiniteNum(msg.x) || !isFiniteNum(msg.y)) return null;
  const x = clamp(msg.x, 0, 1);
  const y = clamp(msg.y, 0, 1);
  const vx = isFiniteNum(msg.vx) ? clamp(msg.vx, -2, 2) : 0;
  const vy = isFiniteNum(msg.vy) ? clamp(msg.vy, -2, 2) : 0;
  const hue = isFiniteNum(msg.hue) ? clamp(msg.hue, 0, 360) : 210;
  const radius = isFiniteNum(msg.radius) ? clamp(msg.radius, 0.005, 0.2) : 0.03;
  const mode = typeof msg.mode === 'string' && ALLOWED_MODES.has(msg.mode) ? msg.mode : 'ink';
  return { cid, x, y, vx, vy, hue, radius, mode, ts };
}

function sanitizeCursor(msg, cid, ts) {
  if (!isFiniteNum(msg.x) || !isFiniteNum(msg.y)) return null;
  const x = clamp(msg.x, 0, 1);
  const y = clamp(msg.y, 0, 1);
  const hue = isFiniteNum(msg.hue) ? clamp(msg.hue, 0, 360) : 210;
  return { cid, x, y, hue, ts };
}

function safeSend(ws, payloadStr) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount > MAX_BUFFERED_AMOUNT) return false;
  try {
    ws.send(payloadStr);
    return true;
  } catch {
    return false;
  }
}

export class WsHub {
  constructor({ server, getNovelsUpdatedAt, allowedOrigins = [], trustProxy = false }) {
    this.getNovelsUpdatedAt = getNovelsUpdatedAt;
    this.allowedOrigins = allowedOrigins;
    this.trustProxy = trustProxy;

    this.rooms = new Map(); // roomId -> Room
    this.ipCounts = new Map(); // ip -> count
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_PAYLOAD_BYTES,
    });

    this._onUpgrade = this._handleUpgrade.bind(this);
    server.on('upgrade', this._onUpgrade);

    this._batchTimer = setInterval(() => this._flushBatches(), BATCH_INTERVAL_MS);
    this._batchTimer.unref?.();

    this._heartbeatTimer = setInterval(() => this._heartbeat(), HEARTBEAT_INTERVAL_MS);
    this._heartbeatTimer.unref?.();
  }

  _getOrCreateRoom(roomId) {
    let room = this.rooms.get(roomId);
    if (room) {
      if (room.deleteTimer) {
        clearTimeout(room.deleteTimer);
        room.deleteTimer = null;
      }
      return room;
    }
    if (this.rooms.size >= MAX_ROOMS) {
      return null;
    }
    room = {
      id: roomId,
      clients: new Set(),
      ring: [],
      pendingStrokes: [],
      pendingCursors: new Map(), // cid -> cursor
      lastClearAt: 0,
      deleteTimer: null,
    };
    this.rooms.set(roomId, room);
    return room;
  }

  _scheduleRoomCleanup(room) {
    if (room.clients.size > 0 || room.deleteTimer) return;
    room.deleteTimer = setTimeout(() => {
      if (room.clients.size === 0) {
        room.ring = [];
        room.pendingStrokes = [];
        room.pendingCursors.clear();
        this.rooms.delete(room.id);
      }
    }, EMPTY_ROOM_TTL_MS);
    room.deleteTimer.unref?.();
  }

  _rejectUpgrade(socket, statusCode, message) {
    const body = message;
    socket.write(
      `HTTP/1.1 ${statusCode} ${message}\r\n` +
        `Content-Type: text/plain; charset=utf-8\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        `Connection: close\r\n\r\n${body}`
    );
    socket.destroy();
  }

  _handleUpgrade(req, socket, head) {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      this._rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (parsedUrl.pathname !== '/ws') {
      this._rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, req.headers.host, this.allowedOrigins)) {
      this._rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const rawRoom = parsedUrl.searchParams.get('room');
    const roomId = rawRoom === null || rawRoom === '' ? 'default' : rawRoom;
    if (!ROOM_RE.test(roomId)) {
      this._rejectUpgrade(socket, 400, 'Invalid room');
      return;
    }

    const ip = getClientIp(req, this.trustProxy);
    const currentIpCount = this.ipCounts.get(ip) || 0;
    if (currentIpCount >= MAX_CONNECTIONS_PER_IP) {
      this._rejectUpgrade(socket, 429, 'Too Many Connections');
      return;
    }

    const room = this._getOrCreateRoom(roomId);
    if (!room) {
      this._rejectUpgrade(socket, 503, 'Room Limit Reached');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this._onConnection(ws, room, ip);
    });
  }

  _onConnection(ws, room, ip) {
    const clientId = crypto.randomBytes(6).toString('hex');
    ws.isAlive = true;
    ws.clientId = clientId;
    ws.roomId = room.id;
    ws.clientIp = ip;
    ws.tokens = TOKEN_BUCKET_CAPACITY;
    ws.lastRefill = Date.now();

    this.ipCounts.set(ip, (this.ipCounts.get(ip) || 0) + 1);
    room.clients.add(ws);

    const now = Date.now();
    const inkReplay = room.ring.filter((s) => now - s.ts < INK_REPLAY_MAX_AGE_MS);

    safeSend(
      ws,
      JSON.stringify({
        type: 'welcome',
        clientId,
        room: room.id,
        online: room.clients.size,
        inkReplay,
        novelsUpdatedAt: this.getNovelsUpdatedAt(),
      })
    );

    this._broadcastRoom(room, { type: 'presence', online: room.clients.size });

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      if (!this._consumeToken(ws)) return;

      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      const ts = Date.now();
      if (msg.type === 'ink:stroke') {
        const stroke = sanitizeStroke(msg, clientId, ts);
        if (!stroke) return;
        room.ring.push(stroke);
        if (room.ring.length > RING_BUFFER_CAP) {
          room.ring.splice(0, room.ring.length - RING_BUFFER_CAP);
        }
        room.pendingStrokes.push(stroke);
        if (room.pendingStrokes.length > RING_BUFFER_CAP) {
          room.pendingStrokes.splice(0, room.pendingStrokes.length - RING_BUFFER_CAP);
        }
      } else if (msg.type === 'ink:cursor') {
        const cursor = sanitizeCursor(msg, clientId, ts);
        if (!cursor) return;
        room.pendingCursors.set(clientId, cursor);
      } else if (msg.type === 'ink:clear') {
        const elapsed = ts - room.lastClearAt;
        if (elapsed < CLEAR_COOLDOWN_MS) {
          safeSend(
            ws,
            JSON.stringify({
              type: 'ink:clear:denied',
              retryAfterMs: CLEAR_COOLDOWN_MS - elapsed,
            })
          );
          return;
        }
        room.lastClearAt = ts;
        room.ring = [];
        room.pendingStrokes = [];
        this._broadcastRoom(room, { type: 'ink:clear', cid: clientId, ts });
      }
    });

    ws.on('close', () => {
      room.clients.delete(ws);
      room.pendingCursors.delete(clientId);
      const nextCount = (this.ipCounts.get(ip) || 1) - 1;
      if (nextCount <= 0) {
        this.ipCounts.delete(ip);
      } else {
        this.ipCounts.set(ip, nextCount);
      }
      if (room.clients.size > 0) {
        this._broadcastRoom(room, { type: 'ink:cursor:leave', cid: clientId });
        this._broadcastRoom(room, { type: 'presence', online: room.clients.size });
      } else {
        this._scheduleRoomCleanup(room);
      }
    });

    ws.on('error', () => {
      // Handled by close event
    });
  }

  _consumeToken(ws) {
    const now = Date.now();
    const elapsedSec = Math.max(0, (now - ws.lastRefill) / 1000);
    ws.lastRefill = now;
    ws.tokens = Math.min(TOKEN_BUCKET_CAPACITY, ws.tokens + elapsedSec * TOKEN_BUCKET_RATE);
    if (ws.tokens < 1) return false;
    ws.tokens -= 1;
    return true;
  }

  _broadcastRoom(room, obj) {
    if (room.clients.size === 0) return;
    const payload = JSON.stringify(obj);
    for (const ws of room.clients) {
      safeSend(ws, payload);
    }
  }

  broadcastAll(obj) {
    const payload = JSON.stringify(obj);
    for (const room of this.rooms.values()) {
      for (const ws of room.clients) {
        safeSend(ws, payload);
      }
    }
  }

  _flushBatches() {
    for (const room of this.rooms.values()) {
      if (room.clients.size === 0) {
        room.pendingStrokes = [];
        room.pendingCursors.clear();
        continue;
      }
      if (room.pendingStrokes.length > 0) {
        const strokes = room.pendingStrokes;
        room.pendingStrokes = [];
        this._broadcastRoom(room, { type: 'ink:batch', strokes });
      }
      if (room.pendingCursors.size > 0) {
        const cursors = Array.from(room.pendingCursors.values());
        room.pendingCursors.clear();
        this._broadcastRoom(room, { type: 'ink:cursors', cursors });
      }
    }
  }

  _heartbeat() {
    for (const room of this.rooms.values()) {
      for (const ws of room.clients) {
        if (!ws.isAlive) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }
    }
  }

  getStats() {
    let clients = 0;
    for (const room of this.rooms.values()) {
      clients += room.clients.size;
    }
    return { rooms: this.rooms.size, clients };
  }

  close() {
    clearInterval(this._batchTimer);
    clearInterval(this._heartbeatTimer);
    for (const room of this.rooms.values()) {
      if (room.deleteTimer) {
        clearTimeout(room.deleteTimer);
        room.deleteTimer = null;
      }
      for (const ws of room.clients) {
        try {
          ws.close(1001, 'Server shutting down');
        } catch {
          ws.terminate();
        }
      }
    }
    this.wss.close();
  }
}
