import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CosmosStore } from './store.js';
import { StvPoller } from './stvPoller.js';
import { WsHub } from './wsHub.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const VENDOR_ROOTS = {
  three: path.join(ROOT_DIR, 'node_modules', 'three'),
  gsap: path.join(ROOT_DIR, 'node_modules', 'gsap'),
};

function loadDotEnv(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadDotEnv(path.join(ROOT_DIR, '.env'));

const IS_DEV = process.argv.includes('--dev') || process.env.DEV_MODE === 'true';
const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const MAX_WEBHOOK_BODY_BYTES = 16 * 1024;
const CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; font-src 'self' data:; base-uri 'self'; object-src 'none'; frame-ancestors 'none'";

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const SPA_ROUTES = new Set(['/', '/galaxy', '/ink']);

function setSecurityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

function safeJoin(baseDir, reqRelPath) {
  if (typeof reqRelPath !== 'string' || reqRelPath.includes('\0')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(reqRelPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, `.${path.sep}${decoded}`);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function serveFile(req, res, filePath, cacheControl = 'public, max-age=300') {
  fs.stat(filePath, (statErr, stat) => {
    if (statErr || !stat.isFile()) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Cache-Control', cacheControl);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Read error' });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  });
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readBodyWithLimit(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;

    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        reject(Object.assign(new Error('Payload Too Large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateWebhookPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Body must be a JSON object' };
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 200) {
    return { error: 'Invalid or missing title' };
  }

  const host = typeof body.host === 'string' ? body.host.trim().toLowerCase() : '';
  if (!/^[a-z0-9_-]{1,32}$/.test(host)) {
    return { error: 'Invalid or missing host' };
  }

  if (!isValidHttpUrl(body.url)) {
    return { error: 'url must be a valid http(s) URL' };
  }

  const bookId =
    body.bookId !== undefined
      ? String(body.bookId).trim()
      : crypto.createHash('sha1').update(body.url).digest('hex').slice(0, 12);
  if (!bookId || bookId.length > 64) {
    return { error: 'Invalid bookId' };
  }

  let chapters;
  if (body.chapters !== undefined) {
    if (typeof body.chapters !== 'number' || !Number.isFinite(body.chapters) || body.chapters < 0 || body.chapters > 1_000_000) {
      return { error: 'Invalid chapters count' };
    }
    chapters = Math.floor(body.chapters);
  }

  let newChapters = 1;
  if (body.newChapters !== undefined) {
    if (typeof body.newChapters !== 'number' || !Number.isFinite(body.newChapters) || body.newChapters < 0 || body.newChapters > 100_000) {
      return { error: 'Invalid newChapters count' };
    }
    newChapters = Math.floor(body.newChapters);
  }

  let tags = [];
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 10) {
      return { error: 'Invalid tags' };
    }
    tags = body.tags
      .filter((t) => typeof t === 'string')
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.length <= 40);
  }

  const lastUpdatedAt =
    typeof body.lastUpdatedAt === 'string' && !Number.isNaN(Date.parse(body.lastUpdatedAt))
      ? new Date(body.lastUpdatedAt).toISOString()
      : new Date().toISOString();

  const dedupKey =
    typeof body.eventId === 'string' && body.eventId.length > 0 && body.eventId.length <= 128
      ? `wh:${host}|${body.eventId}`
      : `wh:${host}|${bookId}|${lastUpdatedAt}`;

  return {
    dedupKey,
    data: {
      id: `${host}:${bookId}`,
      bookId,
      title,
      host,
      chapters,
      newChapters,
      tags,
      url: body.url,
      lastUpdatedAt,
    },
  };
}

const store = new CosmosStore({
  seedPath: path.join(DATA_DIR, 'novels.seed.json'),
  seenPath: path.join(DATA_DIR, 'seen.json'),
});
store.init();

const startedAtMs = Date.now();
let wsHub;

const stvPoller = new StvPoller({
  baseUrl: process.env.STV_BASE_URL,
  accessCookie: process.env.STV_ACCESS,
  intervalMs: process.env.STV_POLL_INTERVAL_MS,
  store,
  onUpdate: (novel) => {
    wsHub?.broadcastAll({ type: 'novel:updated', novel });
  },
});

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { error: 'Bad Request' });
    return;
  }

  const { pathname } = parsedUrl;

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/healthz') {
      const wsStats = wsHub ? wsHub.getStats() : { rooms: 0, clients: 0 };
      const memMB = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
      sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
        memMB,
        rooms: wsStats.rooms,
        clients: wsStats.clients,
        stvPoller: stvPoller.getStatus(),
      });
      return;
    }

    if (pathname === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (pathname === '/api/novels') {
      sendJson(res, 200, store.getNovels());
      return;
    }

    if (pathname.startsWith('/vendor/')) {
      const parts = pathname.slice('/vendor/'.length);
      const slashIdx = parts.indexOf('/');
      if (slashIdx <= 0) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      const pkg = parts.slice(0, slashIdx);
      const rel = parts.slice(slashIdx + 1);
      const vendorRoot = VENDOR_ROOTS[pkg];
      if (!vendorRoot) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      const isAllowedThree =
        pkg === 'three' &&
        (rel.startsWith('build/') || rel.startsWith('examples/jsm/')) &&
        /\.(?:js|mjs)$/.test(rel);
      const isAllowedGsap =
        pkg === 'gsap' && (rel === 'index.js' || /^[A-Za-z0-9._-]+\.js$/.test(rel));
      if (!isAllowedThree && !isAllowedGsap) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      const target = safeJoin(vendorRoot, rel);
      if (!target) {
        sendJson(res, 400, { error: 'Bad Path' });
        return;
      }
      if (pkg === 'three' && rel.startsWith('examples/jsm/') && rel.endsWith('.js')) {
        fs.readFile(target, 'utf8', (readErr, code) => {
          if (readErr) {
            sendJson(res, 404, { error: 'Not Found' });
            return;
          }
          const rewritten = code.replace(
            /\bfrom\s+['"]three['"]/g,
            "from '/vendor/three/build/three.module.js'"
          );
          const buf = Buffer.from(rewritten, 'utf8');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Content-Length', buf.length);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          res.end(buf);
        });
        return;
      }
      serveFile(req, res, target, 'public, max-age=86400');
      return;
    }

    if (SPA_ROUTES.has(pathname)) {
      serveFile(req, res, path.join(PUBLIC_DIR, 'index.html'), 'no-cache');
      return;
    }

    const staticTarget = safeJoin(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
    if (!staticTarget) {
      sendJson(res, 400, { error: 'Bad Path' });
      return;
    }
    serveFile(req, res, staticTarget, IS_DEV ? 'no-cache' : 'public, max-age=300');
    return;
  }

  if (req.method === 'POST' && pathname === '/api/webhook/novel-update') {
    if (!WEBHOOK_SECRET) {
      sendJson(res, 503, { error: 'Webhook secret not configured' });
      return;
    }
    const providedSecret = req.headers['x-webhook-secret'];
    if (typeof providedSecret !== 'string' || !timingSafeEqualStr(providedSecret, WEBHOOK_SECRET)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }

    let rawBody;
    try {
      rawBody = await readBodyWithLimit(req, MAX_WEBHOOK_BODY_BYTES);
    } catch (err) {
      const isTooLarge = err?.statusCode === 413;
      sendJson(res, isTooLarge ? 413 : 400, { error: err?.message || 'Read error' });
      if (isTooLarge) {
        req.destroy();
      }
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON' });
      return;
    }

    const validated = validateWebhookPayload(parsed);
    if (validated.error) {
      sendJson(res, 400, { error: validated.error });
      return;
    }

    if (store.hasSeen(validated.dedupKey)) {
      sendJson(res, 200, { ok: true, duplicate: true });
      return;
    }
    store.markSeen(validated.dedupKey);
    const { novel } = store.upsertNovelUpdate(validated.data);
    wsHub?.broadcastAll({ type: 'novel:updated', novel });
    sendJson(res, 200, { ok: true, duplicate: false, novel });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/dev/mock-update') {
    if (!IS_DEV) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    const { novels } = store.getNovels();
    if (novels.length === 0) {
      sendJson(res, 400, { error: 'No novels available' });
      return;
    }
    const pick = novels[Math.floor(Math.random() * novels.length)];
    const added = 1 + Math.floor(Math.random() * 5);
    const { novel } = store.upsertNovelUpdate({
      id: pick.id,
      bookId: pick.bookId,
      title: pick.title,
      host: pick.host,
      chapters: (pick.chapters || 0) + added,
      newChapters: added,
      tags: pick.tags,
      url: pick.url,
      lastUpdatedAt: new Date().toISOString(),
    });
    wsHub?.broadcastAll({ type: 'novel:updated', novel });
    sendJson(res, 200, { ok: true, novel });
    return;
  }

  sendJson(res, 404, { error: 'Not Found' });
});

wsHub = new WsHub({
  server,
  getNovelsUpdatedAt: () => store.getNovels().updatedAt,
  allowedOrigins: ALLOWED_ORIGINS,
  trustProxy: TRUST_PROXY,
});

server.listen(PORT, HOST, () => {
  console.log(
    `[altare-cosmos] listening on http://${HOST}:${PORT} (dev=${IS_DEV}, stvPoller=${stvPoller.enabled})`
  );
  stvPoller.start();
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[altare-cosmos] shutting down (${signal})...`);
  stvPoller.stop();
  wsHub.close();
  store.flush();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
