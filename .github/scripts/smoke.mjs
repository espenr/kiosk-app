#!/usr/bin/env node
/**
 * Release smoke test. CI runs it before creating a release; run it locally the same way:
 *
 *   npm run build && (cd server && npm run build) && node .github/scripts/smoke.mjs
 *
 * It starts the built backend (server/dist) on PORT=3001 against an empty temporary data dir,
 * serves dist/ with /api proxied to that backend, and drives headless Chrome at 1080x1920:
 *   1. GET /api/health returns { status: "ok" }
 *   2. "/" renders the dashboard layout with no uncaught page errors
 *   3. "/admin" redirects to /admin/setup (fresh data dir)
 *
 * External APIs (Met.no, Entur, Tibber, Google Fonts) may be unreachable, so only structure and
 * the absence of uncaught exceptions are checked. SMOKE_OFFLINE=1 blocks them outright to prove that.
 * Exits non-zero on any failure, on an unexpected backend exit, or on timeout.
 */

import { spawn } from 'node:child_process';
import { cpSync, createReadStream, existsSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(ROOT, 'dist');
const SERVER_DIST = join(ROOT, 'server', 'dist');
const BACKEND_PORT = Number(process.env.SMOKE_BACKEND_PORT || 3001);
const WEB_PORT = Number(process.env.SMOKE_WEB_PORT || 4173);
const TOTAL_TIMEOUT_MS = 120_000;
// SMOKE_OFFLINE=1 aborts every request that leaves 127.0.0.1, to check the app survives with
// Met.no, Entur, Tibber and Google Fonts unreachable.
const OFFLINE = process.env.SMOKE_OFFLINE === '1';
const SETTLE_MS = 5_000; // let refresh timers and failing external fetches surface errors

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const cleanups = [];
let failed = false;

function log(msg) {
  console.log(`[smoke] ${msg}`);
}

function pass(msg) {
  console.log(`[smoke] PASS ${msg}`);
}

function fail(msg) {
  failed = true;
  console.error(`[smoke] FAIL ${msg}`);
}

async function cleanup() {
  while (cleanups.length) {
    try {
      await cleanups.pop()();
    } catch {
      // best effort
    }
  }
}

const watchdog = setTimeout(async () => {
  console.error(`[smoke] FAIL timed out after ${TOTAL_TIMEOUT_MS / 1000}s`);
  await cleanup();
  process.exit(1);
}, TOTAL_TIMEOUT_MS);

/**
 * Copy server/dist into a temp dir so storage.ts (data dir = <dist>/../data) starts empty,
 * regardless of any server/data/ in the checkout.
 */
function startBackend() {
  if (!existsSync(join(SERVER_DIST, 'index.js'))) {
    throw new Error('server/dist/index.js missing; run "cd server && npm run build" first');
  }
  const tmp = mkdtempSync(join(tmpdir(), 'kiosk-smoke-'));
  cleanups.push(() => rmSync(tmp, { recursive: true, force: true }));
  cpSync(SERVER_DIST, join(tmp, 'server', 'dist'), { recursive: true });
  symlinkSync(join(ROOT, 'server', 'node_modules'), join(tmp, 'server', 'node_modules'), 'dir');
  log(`backend data dir: ${join(tmp, 'server', 'data')} (empty)`);

  const child = spawn(process.execPath, [join(tmp, 'server', 'dist', 'index.js')], {
    env: { ...process.env, PORT: String(BACKEND_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = (chunk) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
      .forEach((line) => console.log(`[backend] ${line}`));
  child.stdout.on('data', prefix);
  child.stderr.on('data', prefix);
  child.on('exit', (code, signal) => {
    if (!child.killedBySmoke) fail(`backend exited unexpectedly (code ${code}, signal ${signal})`);
  });
  cleanups.push(() => {
    child.killedBySmoke = true;
    child.kill('SIGTERM');
  });
  return child;
}

/** Static server for dist/ with SPA fallback and /api proxied to the backend (like nginx on the Pi). */
function startWeb() {
  if (!existsSync(join(DIST, 'index.html'))) {
    throw new Error('dist/index.html missing; run "npm run build" first');
  }
  const server = createServer((req, res) => {
    if (req.url.startsWith('/api/')) {
      const upstream = httpRequest(
        { host: '127.0.0.1', port: BACKEND_PORT, path: req.url, method: req.method, headers: req.headers },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', () => {
        res.writeHead(502, { 'Content-Type': 'text/html' });
        res.end('<html><body>502 Bad Gateway</body></html>');
      });
      req.pipe(upstream);
      return;
    }
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = normalize(join(DIST, pathname));
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(DIST, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolveListen, reject) => {
    server.on('error', reject);
    server.listen(WEB_PORT, '127.0.0.1', () => {
      cleanups.push(() => {
        server.closeAllConnections();
        server.close();
      });
      resolveListen();
    });
  });
}

async function waitForHealth(base) {
  const deadline = Date.now() + 15_000;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      const type = res.headers.get('content-type') || '';
      if (res.ok && type.includes('application/json')) {
        const body = await res.json();
        if (body.status === 'ok') return body;
        last = `status=${body.status}`;
      } else {
        last = `HTTP ${res.status} ${type}`;
      }
    } catch (err) {
      last = err.message;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`/api/health never returned ok (last: ${last})`);
}

/** Record uncaught errors, including those the app's own handlers swallow with preventDefault(). */
async function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  if (OFFLINE) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const { hostname } = new URL(req.url());
      if (hostname === '127.0.0.1' || req.url().startsWith('data:')) req.continue();
      else req.abort();
    });
  }
  await page.evaluateOnNewDocument(() => {
    window.__smokeErrors = [];
    window.addEventListener(
      'error',
      (e) => {
        // Resource load failures (img/script/link) bubble here without e.error; they come from
        // external services that may be down in CI and are not code errors.
        if (e.error || e.message) window.__smokeErrors.push(`error: ${e.message}`);
      },
      true,
    );
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      window.__smokeErrors.push(`unhandledrejection: ${r && r.message ? r.message : String(r)}`);
    });
  });
  return async () => {
    const inPage = await page.evaluate(() => window.__smokeErrors || []).catch(() => []);
    return [...new Set([...errors, ...inPage])];
  };
}

async function checkDashboard(browser, base) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 1920 });
  const collect = await trackErrors(page);
  let navigations = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations += 1;
  });

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForSelector('div.h-screen > header', { timeout: 20_000 });
  await new Promise((r) => setTimeout(r, SETTLE_MS));

  const layout = await page.evaluate(() => {
    // The layout root is the element whose direct children are <header> + the <section>s.
    const root = document.querySelector('div.h-screen > header')?.parentElement;
    const kids = root ? [...root.children] : [];
    const header = kids.find((el) => el.tagName === 'HEADER');
    const sections = kids.filter((el) => el.tagName === 'SECTION');
    const rect = (el) => (el ? Math.round(el.getBoundingClientRect().height) : 0);
    return {
      header: Boolean(header),
      headerText: header ? header.textContent.trim() : '',
      headerHeight: rect(header),
      sections: sections.map((s) => ({ height: rect(s), children: s.children.length })),
      errorOverlay: Boolean(document.querySelector('.fixed.inset-0.bg-red-600')),
    };
  });

  if (layout.header && layout.headerHeight > 0) pass(`header rendered (${layout.headerHeight}px)`);
  else fail('header missing or zero height');

  if (/\d{1,2}[:.]\d{2}/.test(layout.headerText)) pass('header shows a clock');
  else fail(`header has no clock text: "${layout.headerText.slice(0, 80)}"`);

  const [photoCal, electricity, transport] = layout.sections;
  if (layout.sections.length === 3) pass('three layout sections present (photo/calendar, electricity, transport)');
  else fail(`expected 3 layout sections, found ${layout.sections.length}`);
  if (photoCal && photoCal.height > 0 && photoCal.children === 2) pass(`photo + calendar section (${photoCal.height}px, 2 layers)`);
  else fail(`photo/calendar section wrong: ${JSON.stringify(photoCal)}`);
  if (electricity && electricity.height > 0 && electricity.children > 0) pass(`electricity section (${electricity.height}px)`);
  else fail(`electricity section wrong: ${JSON.stringify(electricity)}`);
  if (transport && transport.height > 0 && transport.children > 0) pass(`transport section (${transport.height}px)`);
  else fail(`transport section wrong: ${JSON.stringify(transport)}`);

  if (!layout.errorOverlay) pass('no error boundary overlay');
  else fail('error boundary overlay is showing');

  if (navigations <= 1) pass('no automatic reloads');
  else fail(`page reloaded/navigated ${navigations - 1} time(s) on its own`);

  const errors = await collect();
  if (errors.length === 0) pass('no uncaught page errors on /');
  else errors.forEach((e) => fail(`uncaught on /: ${e}`));

  await page.close();
}

async function checkAdminRedirect(browser, base) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1080, height: 1920 });
  const collect = await trackErrors(page);
  await page.goto(`${base}/admin`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  try {
    await page.waitForFunction(() => window.location.pathname === '/admin/setup', { timeout: 15_000 });
    await page.waitForFunction(() => /First-Time Setup|Setup Code/.test(document.body.innerText), {
      timeout: 10_000,
    });
    pass('/admin redirects to /admin/setup and shows the setup page');
  } catch {
    const path = await page.evaluate(() => window.location.pathname).catch(() => '?');
    fail(`/admin did not reach the setup page (at ${path})`);
  }
  const errors = await collect();
  if (errors.length === 0) pass('no uncaught page errors on /admin');
  else errors.forEach((e) => fail(`uncaught on /admin: ${e}`));
  await page.close();
}

async function main() {
  const base = `http://127.0.0.1:${WEB_PORT}`;
  startBackend();
  await startWeb();
  log(`serving dist/ on ${base}, /api -> :${BACKEND_PORT}`);

  const health = await waitForHealth(base);
  pass(`GET /api/health -> ${JSON.stringify(health)}`);

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  cleanups.push(() => browser.close());

  await checkDashboard(browser, base);
  await checkAdminRedirect(browser, base);
}

main()
  .catch((err) => fail(err.message))
  .finally(async () => {
    clearTimeout(watchdog);
    await cleanup();
    console.log(failed ? '[smoke] RESULT: FAIL' : '[smoke] RESULT: PASS');
    process.exit(failed ? 1 : 0);
  });
