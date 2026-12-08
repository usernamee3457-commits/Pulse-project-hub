import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const root = resolve(fileURLToPath(new URL('./dist/', import.meta.url)));
const schemaPath = resolve(fileURLToPath(new URL('./supabase/schema.sql', import.meta.url)));
const port = Number(process.env.PORT || 3000);
const host = '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Supabase keys are read when a page is served, so they can be added in
 * Settings without rebuilding the image. Only the public anon/publishable key
 * is ever exposed here.
 */
const runtimeConfig = {
  supabaseUrl: (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim(),
  supabaseKey: (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim(),
};

const configScriptFor = (nonce) =>
  `<script nonce="${nonce}">window.__PULSE_ENV__=${JSON.stringify(runtimeConfig).replace(
    /</g,
    '\\u003c',
  )};</script>`;

/* -------------------------------------------------------------------------- */
/* Request hardening                                                          */
/*                                                                            */
/* The hub has no accounts, so the hosting password is the only front door.    */
/* These checks keep that door meaningful: a page on another site cannot act   */
/* on an open tab, a flood cannot overwrite the shared store, and the browser  */
/* is told not to frame, sniff or leak where the hub was opened from.          */
/* -------------------------------------------------------------------------- */

const SECURITY_HEADERS = {
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'strict-transport-security': 'max-age=31536000',
  'cross-origin-opener-policy': 'same-origin',
};

/* Only what the hub actually uses: its own assets, Supabase for the database
   mode, YouTube/Vimeo players for a video someone tapped, and blob URLs for a
   locally chosen clip. Everything else is refused by the browser. */
const CSP = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
  'frame-src https://youtube.com https://*.youtube.com https://youtube-nocookie.com https://*.youtube-nocookie.com https://player.vimeo.com',
];

function contentSecurityPolicy(nonce) {
  return [...CSP, `script-src 'self' 'nonce-${nonce}'`].join('; ');
}

/* Counters per client. These ceilings sit far above normal use — the app polls
   twice every five seconds — but far below anything that could rewrite or fill
   the shared store. */
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = { read: 900, write: 120 };
const rateBuckets = new Map();

function rateLimit(req, kind) {
  const ip = req.socket.remoteAddress || 'unknown';
  const key = `${kind}:${ip}`;
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.reset) {
    if (rateBuckets.size > 5000) rateBuckets.clear();
    rateBuckets.set(key, { count: 1, reset: now + RATE_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_MAX[kind];
}

/* A write is accepted only from the hub's own page: browsers attach Origin and
   Sec-Fetch-Site, so a form or fetch from another site is refused. The JSON
   content type is required too, which a cross-origin page cannot send without
   a preflight this server never grants. */
function crossSite(req) {
  const site = String(req.headers['sec-fetch-site'] || '');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

function guardWrite(req, res) {
  if (crossSite(req)) {
    sendJson(res, 403, { error: 'cross-site write refused' });
    return false;
  }
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
    sendJson(res, 415, { error: 'expected application/json' });
    return false;
  }
  if (rateLimit(req, 'write')) {
    sendJson(res, 429, { error: 'too many writes, try again shortly' });
    return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Shared safety store                                                        */
/*                                                                            */
/* The guardian settings live here so every device that opens the hub sees the */
/* same age profile, strike count and review log. PULSE_DATA_DIR points at a   */
/* mounted disk when one exists; otherwise the data sits in the container's    */
/* temporary layer, which survives restarts of the app but not a redeploy.     */
/* -------------------------------------------------------------------------- */

const DATA_DIR = (process.env.PULSE_DATA_DIR || join(tmpdir(), 'pulse-hub')).trim();
const SAFETY_FILE = join(DATA_DIR, 'safety.json');
const HUB_FILE = join(DATA_DIR, 'hub.json');
const EVENT_LIMIT = 25;
const HUB_LIMITS = { tasks: 500, messages: 300, videos: 100 };
const MAX_MESSAGE = 1200;
const DEFAULT_STATE = { ageBand: 'teen', strikes: 0, blockedUntil: null, removed: false };

let store = null;
let hubStore = null;
let writeChain = Promise.resolve();

function asBand(value) {
  return value === 'kid' || value === 'adult' ? value : 'teen';
}

function asCount(value, max) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.min(Math.floor(number), max) : 0;
}

function asText(value, max) {
  return String(value ?? '').slice(0, max);
}

function asIso(value, fallback) {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function sanitizeState(input) {
  const source = input && typeof input === 'object' ? input : {};
  const blocked = Number(source.blockedUntil);
  return {
    ageBand: asBand(source.ageBand),
    strikes: asCount(source.strikes, 99),
    blockedUntil: Number.isFinite(blocked) && blocked > 0 ? Math.floor(blocked) : null,
    removed: Boolean(source.removed),
  };
}

function sanitizeEvents(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, EVENT_LIMIT).map((event) => {
    const item = event && typeof event === 'object' ? event : {};
    return {
      id: asText(item.id, 64) || randomUUID(),
      reason: asText(item.reason, 120) || 'inappropriate content',
      surface: asText(item.surface, 32) || 'chat',
      createdAt: asIso(item.createdAt, new Date().toISOString()),
    };
  });
}

async function loadStore() {
  if (store) return store;
  try {
    const raw = await readFile(SAFETY_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    store = {
      state: sanitizeState(parsed.state),
      events: sanitizeEvents(parsed.events),
      revision: asCount(parsed.revision, Number.MAX_SAFE_INTEGER) || 1,
    };
  } catch {
    store = { state: { ...DEFAULT_STATE }, events: [], revision: 1 };
  }
  return store;
}

/** Writes a whole snapshot through a temp file so a crash cannot tear it. */
function writeSnapshot(file, snapshot) {
  writeChain = writeChain
    .then(async () => {
      await mkdir(DATA_DIR, { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, snapshot, 'utf8');
      await rename(temp, file);
    })
    .catch((error) => {
      console.error('store write failed:', error instanceof Error ? error.message : error);
    });
  return writeChain;
}

function persist() {
  return writeSnapshot(SAFETY_FILE, JSON.stringify(store));
}

function persistHub() {
  return writeSnapshot(HUB_FILE, JSON.stringify(hubStore));
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': MIME['.json'],
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req, limit = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('payload too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleSafetyApi(req, res, url) {
  const current = await loadStore();

  if (url.pathname === '/api/safety') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (rateLimit(req, 'read')) {
        sendJson(res, 429, { error: 'too many requests' });
        return true;
      }
      sendJson(res, 200, current);
      return true;
    }
    if (req.method === 'PUT') {
      if (!guardWrite(req, res)) return true;
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'invalid body' });
        return true;
      }
      current.state = sanitizeState(body);
      current.revision += 1;
      await persist();
      sendJson(res, 200, current);
      return true;
    }
    res.writeHead(405, { allow: 'GET, PUT' });
    res.end('Method Not Allowed');
    return true;
  }

  if (url.pathname === '/api/safety/events') {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' });
      res.end('Method Not Allowed');
      return true;
    }
    if (!guardWrite(req, res)) return true;
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: 'invalid body' });
      return true;
    }
    current.events = [
      {
        id: randomUUID(),
        reason: asText(body.reason, 120) || 'inappropriate content',
        surface: asText(body.surface, 32) || 'chat',
        createdAt: new Date().toISOString(),
      },
      ...current.events,
    ].slice(0, EVENT_LIMIT);
    current.revision += 1;
    await persist();
    sendJson(res, 200, current);
    return true;
  }

  return false;
}

/* -------------------------------------------------------------------------- */
/* Shared hub store: tasks, chat messages and video links                     */
/*                                                                            */
/* Same idea as the safety store: one snapshot for the whole hub so a task or  */
/* message written on one device shows up on the others. Writes carry the      */
/* revision they started from, so two devices saving at once cannot silently   */
/* overwrite each other.                                                       */
/* -------------------------------------------------------------------------- */

function asId(value) {
  return asText(value, 64) || randomUUID();
}

function asDateOnly(value) {
  const text = asText(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function asPriority(value) {
  return value === 'High' || value === 'Low' ? value : 'Medium';
}

function asUrl(value) {
  const text = asText(value, 2000).trim();
  return /^https?:\/\//i.test(text) ? text : '';
}

function sanitizeTasks(input) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, HUB_LIMITS.tasks)
    .map((task) => {
      const item = task && typeof task === 'object' ? task : {};
      return {
        id: asId(item.id),
        name: asText(item.name, 160).trim(),
        owner: asText(item.owner, 80).trim() || 'Unassigned',
        due: asDateOnly(item.due),
        priority: asPriority(item.priority),
        done: Boolean(item.done),
        createdAt: asIso(item.createdAt, new Date().toISOString()),
      };
    })
    .filter((task) => task.name.length > 0);
}

function sanitizeMessages(input) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, HUB_LIMITS.messages)
    .map((message) => {
      const item = message && typeof message === 'object' ? message : {};
      return {
        id: asId(item.id),
        author: asText(item.author, 80).trim() || 'Guest',
        body: asText(item.body, MAX_MESSAGE),
        createdAt: asIso(item.createdAt, new Date().toISOString()),
      };
    })
    .filter((message) => message.body.trim().length > 0);
}

function sanitizeVideos(input) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, HUB_LIMITS.videos)
    .map((video) => {
      const item = video && typeof video === 'object' ? video : {};
      return {
        id: asId(item.id),
        url: asUrl(item.url),
        createdAt: asIso(item.createdAt, new Date().toISOString()),
      };
    })
    .filter((video) => video.url.length > 0);
}

async function loadHub() {
  if (hubStore) return hubStore;
  try {
    const parsed = JSON.parse(await readFile(HUB_FILE, 'utf8'));
    hubStore = {
      tasks: sanitizeTasks(parsed.tasks),
      messages: sanitizeMessages(parsed.messages),
      videos: sanitizeVideos(parsed.videos),
      revision: asCount(parsed.revision, Number.MAX_SAFE_INTEGER) || 1,
    };
  } catch {
    hubStore = { tasks: [], messages: [], videos: [], revision: 1 };
  }
  return hubStore;
}

async function handleHubApi(req, res, url) {
  if (url.pathname !== '/api/hub') return false;
  const current = await loadHub();

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (rateLimit(req, 'read')) {
      sendJson(res, 429, { error: 'too many requests' });
      return true;
    }
    sendJson(res, 200, current);
    return true;
  }

  if (req.method !== 'PUT') {
    res.writeHead(405, { allow: 'GET, PUT' });
    res.end('Method Not Allowed');
    return true;
  }

  if (!guardWrite(req, res)) return true;

  let body;
  try {
    body = await readJsonBody(req, 512 * 1024);
  } catch {
    sendJson(res, 400, { error: 'invalid body' });
    return true;
  }

  // A stale write means another device saved first: hand back the fresh copy
  // so the client re-applies its change instead of overwriting someone.
  const base = Number(body.baseRevision);
  if (Number.isFinite(base) && base !== current.revision) {
    sendJson(res, 409, { error: 'revision conflict', ...current });
    return true;
  }

  current.tasks = sanitizeTasks(body.tasks);
  current.messages = sanitizeMessages(body.messages);
  current.videos = sanitizeVideos(body.videos);
  current.revision += 1;
  await persistHub();
  sendJson(res, 200, current);
  return true;
}

/* Responses are compressed on the way out: a slow link then downloads roughly a
   third of the bytes. Assets are hashed and cached, so this costs little. */
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map']);
const MIN_COMPRESS_BYTES = 1024;

function compress(req, body, ext) {
  if (!Buffer.isBuffer(body) || body.length < MIN_COMPRESS_BYTES) return { body, encoding: null };
  if (!COMPRESSIBLE.has(ext)) return { body, encoding: null };
  const accept = String(req.headers['accept-encoding'] || '');
  try {
    if (/\bbr\b/.test(accept)) return { body: brotliCompressSync(body), encoding: 'br' };
    if (/\bgzip\b/.test(accept)) return { body: gzipSync(body), encoding: 'gzip' };
  } catch {
    /* compression must never break a response */
  }
  return { body, encoding: null };
}

/**
 * Builds one self-contained HTML file: the same app with its script and styles
 * inlined, so it keeps working with no server at all — upload it to any free
 * static host, or open it straight from the disk. Without an API to talk to it
 * falls back to storing everything in that browser.
 */
async function standaloneHtml() {
  let html = await readFile(join(root, 'index.html'), 'utf8');

  const scriptTag = html.match(/<script[^>]*src="(\/assets\/[^"]+\.js)"[^>]*><\/script>/);
  if (scriptTag) {
    const js = await readFile(join(root, scriptTag[1].replace(/^\//, '')), 'utf8');
    // A replacer function, so `$&`-style sequences inside the bundle stay literal.
    html = html.replace(
      scriptTag[0],
      () => `<script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>`,
    );
  }

  const cssTag = html.match(/<link[^>]*href="(\/assets\/[^"]+\.css)"[^>]*>/);
  if (cssTag) {
    const css = await readFile(join(root, cssTag[1].replace(/^\//, '')), 'utf8');
    html = html.replace(cssTag[0], () => `<style>${css}</style>`);
  }

  // Nothing may point back at /assets, or the copy would be missing files.
  html = html.replace(/<link[^>]*rel="modulepreload"[^>]*>/g, '');

  return html;
}

async function serveIndex(req, res) {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const nonce = randomBytes(16).toString('base64');
  const packed = compress(
    req,
    Buffer.from(html.replace('</head>', `${configScriptFor(nonce)}</head>`), 'utf8'),
    '.html',
  );
  const headers = {
    'content-type': MIME['.html'],
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'content-security-policy': contentSecurityPolicy(nonce),
    vary: 'accept-encoding',
  };
  if (packed.encoding) headers['content-encoding'] = packed.encoding;
  res.writeHead(200, headers);
  res.end(packed.body);
}

const server = createServer(async (req, res) => {
  try {
    // Baseline hardening for every response, including errors and API replies.
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('ok');
      return;
    }

    if (await handleSafetyApi(req, res, url)) return;
    if (await handleHubApi(req, res, url)) return;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    if (pathname.endsWith('/')) pathname += 'index.html';

    const filePath = normalize(join(root, pathname));
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    /* The hub carries its own database setup SQL, so the app can hand the owner
       the exact script any time — no expiring link, no copy-paste from chat. */
    if (pathname === '/api/schema-sql') {
      try {
        const sql = await readFile(schemaPath, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        });
        res.end(sql);
      } catch {
        sendJson(res, 404, { error: 'schema unavailable' });
      }
      return;
    }

    if (pathname === '/api/standalone') {
      try {
        const html = await standaloneHtml();
        res.writeHead(200, {
          'content-type': MIME['.html'],
          'content-disposition': 'attachment; filename="pulse-project-hub.html"',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        });
        res.end(html);
      } catch {
        sendJson(res, 500, { error: 'the single-file copy is not built yet' });
      }
      return;
    }

    if (pathname === '/index.html') {
      await serveIndex(req, res);
      return;
    }

    try {
      const raw = await readFile(filePath);
      const ext = extname(filePath).toLowerCase();
      const immutable = pathname.startsWith('/assets/');
      const packed = compress(req, raw, ext);
      const headers = {
        'content-type': MIME[ext] || 'application/octet-stream',
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
        vary: 'accept-encoding',
      };
      if (packed.encoding) headers['content-encoding'] = packed.encoding;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(packed.body);
    } catch {
      // SPA fallback for unknown paths
      await serveIndex(req, res);
    }
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`Server error: ${error instanceof Error ? error.message : 'unknown'}`);
  }
});

server.listen(port, host, () => {
  console.log(`Pulse Project Hub listening on http://${host}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
