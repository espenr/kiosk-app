# server — Node backend
Rot: ../CLAUDE.md

## What this is
A small Node server built on the native `http` module, with no Express. It serves everything under `/api/*`:
- an iCloud photo proxy
- Google Calendar through a service account
- encrypted config storage
- PIN auth for the admin UI
- SSE config pushes

Its own build is `npm run build` here, which emits `dist/index.js`.

| Where | Port | How |
|---|---|---|
| Dev | 3003 | `npm run dev` here, or `../scripts/start-dev.sh`; Vite proxies `/api` to it |
| Pi | 3001 | `kiosk-photos.service` sets `PORT=3001`; nginx proxies `/api/` to it |

## What to load
| Task | Load | Skip |
|---|---|---|
| Add or change a route | `src/index.ts` (the router), then the handler in `src/handlers/` | `src/photos.ts`, `src/cache.ts` |
| Photos | `src/photos.ts`, `src/cache.ts`, the `/api/photos` block in `src/index.ts` | `src/handlers/`, `src/utils/crypto.ts` |
| Calendar | `src/handlers/calendar.ts` | photos, crypto |
| Admin auth, PIN, setup code, sessions | `src/handlers/auth.ts`, `src/utils/sessions.ts`, `src/utils/crypto.ts` | photos, calendar |
| Config read/write, SSE | `src/handlers/config.ts`, `src/utils/storage.ts`, `src/utils/sse.ts` | photos |

## Routes (`src/index.ts`)
Routing matches the pathname of `req.url` exactly; the query string is ignored, so `/api/photos?x=1` hits `/api/photos`.
- **Public:**
  - `GET /api/health`, `/api/version`, `/api/photos`, `/api/config/public`, `/api/calendar/events`
  - `GET /api/config/updates` (SSE; heartbeat comment every 30 s, sends `X-Accel-Buffering: no` so nginx streams it)
  - `GET /api/auth/status`, `POST /api/auth/{init-setup,complete-setup,login,logout}`
- **Session cookie required:** `GET /api/config`, `PATCH /api/config/auto`
- **Session + PIN required:** `PUT /api/config`, `POST /api/config/factory-reset`

## Storage (`server/data/`, a symlink to `/var/www/kiosk-data/` on the Pi)
| File | Content |
|---|---|
| `machine.secret` | 32 random bytes. Not tied to the hardware, so the data folder moves between boards |
| `auth.json` | scrypt PIN hash, salt, pending 6-char setup code (15 min) |
| `config.enc.json` | full config, AES-256-GCM, key = scrypt(PIN + machine secret) |
| `config.public.json` | non-secret config that the dashboard reads without a PIN |
| `config.internal.json` | **plaintext** secrets the server needs without a PIN, e.g. the calendar service-account key |

This data lives outside the repo and outside the releases. Losing it means running the setup wizard again.

**In dev**, `server/data/` starts out empty. Open `http://localhost:3002/admin`: the setup page shows the 6-char code, and the wizard then sets the PIN and config. The calendar and photos stay empty until a real service-account key and album URL are entered there. To work with real data, copy `kiosk-data` from the SD backup the way `../docker/pi/README.md` describes, and never commit it.

## Behaviour worth knowing
- **Photos:** album token → iCloud `sharedstreams` webstream → `webasseturls`. One photo per `photoGuid`, in webstream order; the derivative is the largest by the webstream's width × height (videos use `PosterFrame`), and JPEG probing is only a fallback for photos without usable metadata. Assets the webstream doesn't reference (e.g. a Live Photo's `.MOV`) are ignored. **Asset URLs live 20 min.** Their expiry (`url_expiry`) is converted to the local clock with iCloud's `Date` header; an issued lifetime over 30 min (or under 2 min without a `Date` header) is distrusted and replaced by 15 min. A timer refreshes 5 min before expiry; it starts at boot when an album is configured. A failed fetch, whether the timer or a request started it, is retried after 5, 10, 20 and 30 s until the first success since the server started, then every 60 s. `index.ts` raises Node's per-address connect attempt timeout (`autoSelectFamily`, default 250 ms) to 2.5 s for all outgoing `fetch` calls: right after boot every attempt timed out with `ETIMEDOUT` while the network was already up, probably because the Pi has no IPv6 route and its first IPv4 connect after Wi-Fi comes up takes longer than 250 ms (the setter itself is verified on Node 20.19.2). Between the planned refresh and 60 s before expiry, a request gets the cached list at once and triggers a background refresh. **Expired URLs are never served**: then the request waits for the shared fetch, and a fetch whose URLs are already (nearly) expired on arrival counts as failed. A non-2xx answer from iCloud (other than the 330 partition redirect) fails the fetch and keeps the old cache; as does a 200 without a `photos` array, or a listed album where no photo gets a usable URL; only `photos: []` empties the album. The cache is tied to the album URL, so changing the album in the admin UI takes effect on the backend's next request (the dashboard picks it up at its next refetch, within 10 min). `/api/photos` returns `expiresAt` (next refresh) and `urlsExpireAt`; `/api/health` returns `photosExpireAt`. The album URL comes from `config.public.json` (`photos.sharedAlbumUrl`), with `ICLOUD_ALBUM_URL` from `.env` as a fallback.
- **Calendar:** base64 service-account key → RS256 JWT → access token (1 h, renewed 5 min early), scope `calendar.readonly`, covering the next 7 days. **Each calendar must be shared with the service account's `client_email`** ("See all event details"); otherwise that calendar is silently empty: the error is logged as `Calendar API error for <name>` and the other calendars still load. A wrong system clock gives `invalid_grant` (see `../docs/pi-operations.md`).
- **Sessions** are in memory, so a restart logs out the admin. After 5 failed PIN attempts from one IP, that IP is locked out for 5 min.
- `.env` is parsed by hand, and existing env vars win. The first match wins: `../../.env` relative to `dist/`, then `server/.env`, then `/var/www/kiosk/.env`.

## Deliberate choices
These look like gaps but are accepted for a single-family home LAN; don't "fix" them without a reason.
- `GET /api/calendar/events` and `GET /api/config/updates` (SSE) need no session. The TV's Chromium has no login, and the data is only visible on the local network.
- `config.internal.json` is plaintext. The server must read the calendar service-account key at boot without a PIN; encrypting it with the machine secret stored next to it would add no real protection.

## If it's not here
| The task is really about | Go to |
|---|---|
| How the frontend uses a route | `../src/CONTEXT.md` |
| systemd unit, nginx, deploy | `../scripts/CONTEXT.md` |
| Resetting the PIN on the Pi | `../docs/pi-operations.md` (`kiosk-admin`) |

Nothing above fits → back to the routing table in `../CLAUDE.md`.

## Don't
- Don't change the port default (3003) to "fix" production; production sets `PORT=3001` in the unit.
- Don't add a trailing slash to nginx `proxy_pass`; it strips `/api` and breaks every route except `/photos` and `/health`.
