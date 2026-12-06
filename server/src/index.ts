/**
 * Photo proxy server
 *
 * Lightweight Node.js server that keeps fresh iCloud photo URLs cached (refreshed
 * on a timer before they expire) and serves the kiosk API.
 * Uses native HTTP module to minimize memory footprint on Raspberry Pi.
 */

import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchPhotosFromICloud } from './photos.js';
import { getCachedPhotos, setCachedPhotos, getCacheInfo, HARD_EXPIRY_MARGIN_MS } from './cache.js';
import type { Photo, PhotosResponse, HealthResponse } from './types.js';
import {
  handleAuthStatus,
  handleInitSetup,
  handleCompleteSetup,
  handleLogin,
  handleLogout,
} from './handlers/auth.js';
import {
  handleGetConfig,
  handleGetPublicConfig,
  handleUpdateConfig,
  handleAutoSaveConfig,
  handleFactoryReset,
} from './handlers/config.js';
import { loadPublicConfig, isSetupComplete } from './utils/storage.js';
import { handleGetCalendarEvents } from './handlers/calendar.js';
import { addSSEClient } from './utils/sse.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3003', 10);
const startTime = Date.now();

/**
 * Load environment variables from .env file
 */
function loadEnv(): void {
  // Check multiple locations for .env file
  const envPaths = [
    join(__dirname, '..', '..', '.env'), // kiosk-app/.env (dev)
    join(__dirname, '..', '.env'), // server/.env
    '/var/www/kiosk/.env', // Pi deployment
  ];

  for (const envPath of envPaths) {
    if (existsSync(envPath)) {
      const content = readFileSync(envPath, 'utf-8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const [key, ...valueParts] = trimmed.split('=');
          const value = valueParts.join('=');
          if (key && value && !process.env[key]) {
            process.env[key] = value;
          }
        }
      }
      console.log(`Loaded env from: ${envPath}`);
      return;
    }
  }

  console.log('No .env file found');
}

/**
 * Send JSON response (legacy - for photos endpoint)
 */
function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  });
  res.end(JSON.stringify(data));
}

/**
 * Get request origin for CORS
 */
function getAllowOrigin(req: IncomingMessage): string {
  const origin = req.headers.origin;
  // In development, allow localhost origins
  if (origin && (origin.includes('localhost') || origin.includes('127.0.0.1'))) {
    return origin;
  }
  // In production, allow same-origin only
  return origin || '*';
}

/**
 * Album URL from the public config, with ICLOUD_ALBUM_URL from .env as a fallback
 */
function getAlbumUrl(): string | undefined {
  const publicConfig = loadPublicConfig();
  return publicConfig?.photos?.sharedAlbumUrl || process.env.ICLOUD_ALBUM_URL || undefined;
}

function toIso(ms: number | null): string {
  return new Date(ms ?? Date.now()).toISOString();
}

function buildPhotosResponse(photos: Photo[], cached: boolean): PhotosResponse {
  const cacheInfo = getCacheInfo();
  return {
    photos,
    cached,
    expiresAt: toIso(cacheInfo.refreshAt),
    urlsExpireAt: toIso(cacheInfo.urlsExpireAt),
  };
}

/**
 * Handle GET /api/photos
 */
async function handlePhotos(res: ServerResponse): Promise<void> {
  const albumUrl = getAlbumUrl();

  if (!albumUrl) {
    sendJson(res, 500, { error: 'ICLOUD_ALBUM_URL not configured' });
    return;
  }

  const cached = getCachedPhotos(albumUrl);

  // Fresh or stale cache: answer immediately. Stale data triggers a background
  // refresh, because a full iCloud fetch can outlast Nginx's 60s proxy timeout.
  // The cache never returns URLs that are about to expire, or another album's.
  if (cached) {
    if (cached.isStale) {
      refreshPhotos(albumUrl).catch((err) => {
        console.error('Background photo refresh failed:', err);
      });
    }
    sendJson(res, 200, buildPhotosResponse(cached.photos, true));
    return;
  }

  // Empty, expired or other-album cache (e.g. right after a restart): wait for the fetch
  try {
    const photos = await refreshPhotos(albumUrl);
    sendJson(res, 200, buildPhotosResponse(photos, false));
  } catch (err) {
    console.error('Failed to fetch photos:', err);
    sendJson(res, 500, { error: 'Failed to fetch photos from iCloud' });
  }
}

const REFRESH_RETRY_MS = 60 * 1000;
// Until the first successful fetch (e.g. right after boot, before DNS and Wi-Fi
// have settled), retry sooner: 5, 10, 20, 30 s, then every REFRESH_RETRY_MS
const STARTUP_RETRY_MS = [5 * 1000, 10 * 1000, 20 * 1000, 30 * 1000];

let photoRefresh: { albumUrl: string; promise: Promise<Photo[]> } | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
let hasFetchedPhotos = false;
let startupFailures = 0;

/** Delay before retrying a failed fetch: backs off until the first success, then 60 s */
function nextRetryDelay(): number {
  if (hasFetchedPhotos) return REFRESH_RETRY_MS;
  const delay = STARTUP_RETRY_MS[startupFailures] ?? REFRESH_RETRY_MS;
  startupFailures = Math.min(startupFailures + 1, STARTUP_RETRY_MS.length);
  return delay;
}

/**
 * (Re)arm the single photo refresh timer. The callback re-reads the album URL,
 * so a changed or removed album takes effect; with no album the loop stops and
 * the next /api/photos request restarts it.
 */
function scheduleRefresh(delayMs: number): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    try {
      const albumUrl = getAlbumUrl();
      if (!albumUrl) return;
      refreshPhotos(albumUrl).catch((err) => {
        console.error('Scheduled photo refresh failed:', err);
      });
    } catch (err) {
      console.error('Scheduled photo refresh failed:', err);
    }
  }, Math.max(0, delayMs));
  refreshTimer.unref();
}

/**
 * Fetch photos from iCloud and update the cache. Concurrent callers for the
 * same album share one in-flight fetch; a caller for another album waits for
 * it to settle and then starts its own. Every refresh, whoever started it,
 * schedules the next one: before the URLs expire on success, or a retry on
 * failure (5/10/20/30 s until the first success, then 60 s). URLs that are
 * already (nearly) expired when the fetch finishes count as a failure and are
 * never cached or returned.
 */
function refreshPhotos(albumUrl: string): Promise<Photo[]> {
  if (photoRefresh && photoRefresh.albumUrl !== albumUrl) {
    return photoRefresh.promise.then(
      () => refreshPhotos(albumUrl),
      () => refreshPhotos(albumUrl),
    );
  }
  if (!photoRefresh) {
    console.log('Fetching fresh photos from iCloud...');
    const promise = fetchPhotosFromICloud(albumUrl)
      .then(({ photos, urlsExpireAt }) => {
        if (urlsExpireAt - HARD_EXPIRY_MARGIN_MS <= Date.now()) {
          throw new Error(`iCloud URLs already expired or about to (${toIso(urlsExpireAt)})`);
        }
        setCachedPhotos(photos, urlsExpireAt, albumUrl);
        hasFetchedPhotos = true;
        const { refreshAt } = getCacheInfo();
        scheduleRefresh((refreshAt ?? Date.now() + REFRESH_RETRY_MS) - Date.now());
        console.log(
          `Fetched ${photos.length} photos; next refresh ${toIso(refreshAt)}, URLs expire ${toIso(urlsExpireAt)}`,
        );
        return photos;
      })
      .catch((err: unknown) => {
        const retryMs = nextRetryDelay();
        scheduleRefresh(retryMs);
        console.warn(`Photo fetch failed; retrying in ${retryMs / 1000} s`);
        throw err;
      })
      .finally(() => {
        if (photoRefresh?.promise === promise) photoRefresh = null;
      });
    photoRefresh = { albumUrl, promise };
  }
  return photoRefresh.promise;
}

/**
 * Handle GET /api/health
 */
function handleHealth(res: ServerResponse): void {
  const cacheInfo = getCacheInfo();
  const response: HealthResponse = {
    status: 'ok',
    uptime: Math.floor((Date.now() - startTime) / 1000),
    cacheAge: cacheInfo.age,
    photoCount: cacheInfo.photoCount,
    photosExpireAt: cacheInfo.urlsExpireAt === null ? null : toIso(cacheInfo.urlsExpireAt),
  };
  sendJson(res, 200, response);
}

/**
 * Handle GET /api/version
 */
function handleVersion(res: ServerResponse): void {
  // Try to read VERSION file from deployment directory
  const versionPaths = [
    join(__dirname, '..', '..', 'VERSION'), // /var/www/kiosk/VERSION (production)
    join(__dirname, '..', 'VERSION'), // server/VERSION (dev)
    '/var/www/kiosk/VERSION', // Absolute path (production fallback)
  ];

  let version = 'dev';
  for (const versionPath of versionPaths) {
    if (existsSync(versionPath)) {
      try {
        version = readFileSync(versionPath, 'utf-8').trim();
        break;
      } catch {
        // Continue to next path
      }
    }
  }

  sendJson(res, 200, { version });
}

/**
 * Request handler
 */
async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Route on the pathname only, so a query string (e.g. a cache-buster) still matches
  let url: string;
  try {
    url = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    sendJson(res, 400, { error: 'Bad request' });
    return;
  }

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': getAllowOrigin(req),
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Credentials': 'true',
    });
    res.end();
    return;
  }

  // Auth routes
  if (url === '/api/auth/status' && req.method === 'GET') {
    handleAuthStatus(req, res);
    return;
  }

  if (url === '/api/auth/init-setup' && req.method === 'POST') {
    await handleInitSetup(req, res);
    return;
  }

  if (url === '/api/auth/complete-setup' && req.method === 'POST') {
    await handleCompleteSetup(req, res);
    return;
  }

  if (url === '/api/auth/login' && req.method === 'POST') {
    await handleLogin(req, res);
    return;
  }

  if (url === '/api/auth/logout' && req.method === 'POST') {
    handleLogout(req, res);
    return;
  }

  // Config routes
  if (url === '/api/config/public' && req.method === 'GET') {
    handleGetPublicConfig(req, res);
    return;
  }

  if (url === '/api/config' && req.method === 'GET') {
    handleGetConfig(req, res);
    return;
  }

  if (url === '/api/config' && req.method === 'PUT') {
    await handleUpdateConfig(req, res);
    return;
  }

  if (url === '/api/config/auto' && req.method === 'PATCH') {
    await handleAutoSaveConfig(req, res);
    return;
  }

  if (url === '/api/config/factory-reset' && req.method === 'POST') {
    await handleFactoryReset(req, res);
    return;
  }

  // Calendar routes
  if (url === '/api/calendar/events' && req.method === 'GET') {
    await handleGetCalendarEvents(req, res);
    return;
  }

  // SSE route for real-time config updates
  if (url === '/api/config/updates' && req.method === 'GET') {
    addSSEClient(res);
    return; // Keep connection open, don't call res.end()
  }

  // Photos routes
  if (req.method === 'GET') {
    if (url === '/api/photos' || url === '/photos') {
      await handlePhotos(res);
      return;
    }

    if (url === '/api/health' || url === '/health') {
      handleHealth(res);
      return;
    }

    if (url === '/api/version') {
      handleVersion(res);
      return;
    }
  }

  // 404 for unknown routes
  sendJson(res, 404, { error: 'Not found' });
}

/**
 * Check encryption consistency on startup
 * Warns if config.enc.json encryption might be mismatched
 */
function checkEncryptionConsistency(): void {
  // Only check if setup is complete
  if (!isSetupComplete()) {
    return;
  }

  console.log('\n=== Config Encryption Health Check ===');
  console.log('Checking if config.enc.json is encrypted with user PIN...');
  console.log('NOTE: This check requires knowing the user PIN.');
  console.log('If you encounter login issues, the config may have been');
  console.log('encrypted with the machine secret by auto-save.');
  console.log('Use the fix scripts in the project root to repair.\n');

  // Note: We can't actually validate without the user's PIN
  // This is just a warning that the admin should be aware of
}

// Load environment and start server
loadEnv();

// Node tries a host's addresses in turn (IPv6 and IPv4 interleaved, autoSelectFamily)
// and gives each attempt only 250 ms by default. Right after boot the Pi has no
// IPv6 route, and its first IPv4 connect after Wi-Fi comes up probably takes
// longer than that: every attempt timed out (ETIMEDOUT) although the network was
// up. Global fetch uses this default (verified on Node 20.19.2).
setDefaultAutoSelectFamilyAttemptTimeout(2500);

const server = createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('Request error:', err);
    sendJson(res, 500, { error: 'Internal server error' });
  });
});

server.listen(PORT, () => {
  console.log(`Photo proxy server running on port ${PORT}`);
  console.log(`iCloud album configured: ${process.env.ICLOUD_ALBUM_URL ? 'yes' : 'no'}`);

  // Check encryption consistency on startup
  checkEncryptionConsistency();

  // Warm the photo cache and start the refresh loop (skipped when no album is set)
  try {
    const albumUrl = getAlbumUrl();
    if (albumUrl) {
      refreshPhotos(albumUrl).catch((err) => {
        console.error('Startup photo refresh failed:', err);
      });
    }
  } catch (err) {
    console.error('Startup photo refresh failed:', err);
  }
});
