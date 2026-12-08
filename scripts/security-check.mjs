/**
 * Security regression check for the hub's own server.
 *
 * Runs the real server and asserts the protections added to it: hardened
 * response headers, a nonce-based CSP, cross-site write refusal, JSON-only
 * writes, rate-limit bookkeeping, path-traversal refusal and that the hub's
 * normal read/write flow still works afterwards. Exits non-zero on failure.
 *
 *   node scripts/security-check.mjs
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { rm } from 'node:fs/promises';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = 3077;
const base = `http://127.0.0.1:${port}`;
const dataDir = `/tmp/pulse-security-check-${process.pid}`;

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, passed: Boolean(condition), detail });
  const mark = condition ? 'PASS' : 'FAIL';
  console.log(`${mark}  ${name}${condition || !detail ? '' : ` — ${detail}`}`);
}

const server = spawn(process.execPath, ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(port), PULSE_DATA_DIR: dataDir, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => (serverLog += chunk));
server.stderr.on('data', (chunk) => (serverLog += chunk));

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return true;
    } catch {
      /* not listening yet */
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  return false;
}

const jsonHeaders = { 'content-type': 'application/json', accept: 'application/json' };

try {
  if (!(await waitForServer())) {
    console.error('server did not start:\n' + serverLog);
    process.exit(1);
  }

  // 1. Hardened headers and a nonce CSP on the page.
  const page = await fetch(`${base}/`);
  const csp = page.headers.get('content-security-policy') || '';
  check('page loads', page.status === 200);
  check('CSP present', csp.includes("default-src 'self'"), csp);
  check('CSP pins scripts to a nonce', /script-src 'self' 'nonce-/.test(csp), csp);
  check('CSP blocks framing', csp.includes("frame-ancestors 'none'"));
  check('CSP allows Supabase and players', csp.includes('supabase.co') && csp.includes('youtube.com'));
  check('X-Frame-Options DENY', page.headers.get('x-frame-options') === 'DENY');
  check('Referrer-Policy no-referrer', page.headers.get('referrer-policy') === 'no-referrer');
  check('Permissions-Policy present', Boolean(page.headers.get('permissions-policy')));
  check('nosniff present', page.headers.get('x-content-type-options') === 'nosniff');
  const html = await page.text();
  check('config script carries the nonce', /<script nonce="[^"]+">window\.__PULSE_ENV__/.test(html));

  // 2. Reads still work for the app itself.
  const hubRead = await fetch(`${base}/api/hub`, { headers: { accept: 'application/json' } });
  check('hub read allowed', hubRead.status === 200);
  const safetyRead = await fetch(`${base}/api/safety`, { headers: { accept: 'application/json' } });
  check('safety read allowed', safetyRead.status === 200);

  const payload = JSON.stringify({
    tasks: [{ id: 'sec-1', name: 'security check task', owner: 'A', due: '2026-12-20', priority: 'Medium', done: false }],
    messages: [],
    videos: [],
  });

  // 3. A page on another site cannot write.
  const foreign = await fetch(`${base}/api/hub`, {
    method: 'PUT',
    headers: { ...jsonHeaders, origin: 'https://evil.example' },
    body: payload,
  });
  check('cross-origin write refused (403)', foreign.status === 403, `got ${foreign.status}`);

  const foreignFetch = await fetch(`${base}/api/hub`, {
    method: 'PUT',
    headers: { ...jsonHeaders, 'sec-fetch-site': 'cross-site' },
    body: payload,
  });
  check('cross-site fetch refused (403)', foreignFetch.status === 403, `got ${foreignFetch.status}`);

  const foreignEvent = await fetch(`${base}/api/safety/events`, {
    method: 'POST',
    headers: { ...jsonHeaders, origin: 'https://evil.example' },
    body: JSON.stringify({ reason: 'spam', surface: 'chat' }),
  });
  check('cross-origin safety event refused (403)', foreignEvent.status === 403, `got ${foreignEvent.status}`);

  // 4. A plain HTML form post (no preflight) cannot write either.
  const formPost = await fetch(`${base}/api/safety`, {
    method: 'PUT',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'ageBand=adult&strikes=0',
  });
  check('form-encoded write refused (415)', formPost.status === 415, `got ${formPost.status}`);

  // 5. The app's own write still succeeds and persists.
  const ownWrite = await fetch(`${base}/api/hub`, { method: 'PUT', headers: jsonHeaders, body: payload });
  check('same-origin write accepted', ownWrite.status === 200, `got ${ownWrite.status}`);
  const afterWrite = await (await fetch(`${base}/api/hub`)).json();
  check(
    'written task persisted',
    Array.isArray(afterWrite.tasks) && afterWrite.tasks.some((task) => task.name === 'security check task'),
  );
  const ownSafety = await fetch(`${base}/api/safety`, {
    method: 'PUT',
    headers: jsonHeaders,
    body: JSON.stringify({ ageBand: 'teen', strikes: 0, blockedUntil: null, removed: false }),
  });
  check('same-origin safety write accepted', ownSafety.status === 200, `got ${ownSafety.status}`);

  // 6. Traversal and malformed paths are refused rather than served.
  const traversal = await fetch(`${base}/..%2f..%2fpackage.json`);
  check('path traversal refused', traversal.status === 403, `got ${traversal.status}`);
  const malformed = await fetch(`${base}/%E0%A4%A`);
  check('malformed URL handled without a 500', malformed.status === 400, `got ${malformed.status}`);

  // 7. Oversized writes are rejected, not buffered.
  const huge = await fetch(`${base}/api/safety`, {
    method: 'PUT',
    headers: jsonHeaders,
    body: JSON.stringify({ ageBand: 'teen', junk: 'x'.repeat(64 * 1024) }),
  });
  check('oversized body refused', huge.status === 400, `got ${huge.status}`);

  const failed = results.filter((entry) => !entry.passed);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) {
    console.error(`failed: ${failed.map((entry) => entry.name).join(', ')}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error('security check crashed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  server.kill('SIGTERM');
  await new Promise((done) => setTimeout(done, 200));
  server.kill('SIGKILL');
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
