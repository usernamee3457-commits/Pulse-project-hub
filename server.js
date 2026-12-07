import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('./dist/', import.meta.url)));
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

const configScript = `<script>window.__PULSE_ENV__=${JSON.stringify(runtimeConfig).replace(
  /</g,
  '\\u003c',
)};</script>`;

/* -------------------------------------------------------------------------- */
/* Shared safety store                                                        */
/*                                                                            */
/* The guardian settings live here so every device that opens the hub sees the */
/* same age profile, strike count and review log. PULSE_DATA_DIR points at a   */
/* mounted disk when one exists; otherwise the data sits in the container's    */
/* temporary layer, which survives restarts of the app but not a redeploy.     */
/* -------------------------------------------------------------------------- */

const DATA_DIR = (process.env.PULSE_DATA_DIR || join(tmpdir(), 'pulse-hub')).trim();
const DATA_FILE = join(DATA_DIR, 'safety.json');
const EVENT_LIMIT = 25;
const DEFAULT_STATE = { ageBand: 'teen', strikes: 0, blockedUntil: null, removed: false };

let store = null;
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
    const raw = await readFile(DATA_FILE, 'utf8');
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

/** Writes the whole snapshot through a temp file so a crash cannot tear it. */
function persist() {
  const snapshot = JSON.stringify(store);
  writeChain = writeChain
    .then(async () => {
      await mkdir(DATA_DIR, { recursive: true });
      const temp = `${DATA_FILE}.${process.pid}.tmp`;
      await writeFile(temp, snapshot, 'utf8');
      await rename(temp, DATA_FILE);
    })
    .catch((error) => {
      console.error('safety store write failed:', error instanceof Error ? error.message : error);
    });
  return writeChain;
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
      sendJson(res, 200, current);
      return true;
    }
    if (req.method === 'PUT') {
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

async function serveIndex(res) {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  res.writeHead(200, {
    'content-type': MIME['.html'],
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  res.end(html.replace('</head>', `${configScript}</head>`));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('ok');
      return;
    }

    if (await handleSafetyApi(req, res, url)) return;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }

    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';

    const filePath = normalize(join(root, pathname));
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (pathname === '/index.html') {
      await serveIndex(res);
      return;
    }

    try {
      const body = await readFile(filePath);
      const ext = extname(filePath).toLowerCase();
      const immutable = pathname.startsWith('/assets/');
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
    } catch {
      // SPA fallback for unknown paths
      await serveIndex(res);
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
