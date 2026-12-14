# src — frontend
Rot: ../CLAUDE.md

## What this is
The Preact app that the Pi's Chromium shows full-screen at `http://localhost`, plus the admin UI that phones use at `/admin`. Routing is done with preact-router in `App.tsx`: `/` goes to the dashboard and `/admin/:rest*` goes to `components/admin/AdminRouter.tsx`.

## What to load
| Task | Load | Skip |
|---|---|---|
| Change a dashboard section | `components/sections/<Name>/`, its hook and service (table below) | `components/admin/` |
| Change layout or proportions | `components/layout/DashboardLayout.tsx` | services, hooks |
| Admin UI or settings | `components/admin/`, `contexts/ConfigContext.tsx`, `services/auth.ts` | `components/sections/` |
| Config flow (server ↔ dashboard) | `contexts/ConfigContext.tsx`, `hooks/useConfigUpdates.ts`, then `../server/CONTEXT.md` | sections |
| Reload, freeze, offline or wake behaviour | the resilience table below | sections |

## Layout (`DashboardLayout.tsx`)
The sections stack from top to bottom: Header 8%, Photo+Calendar 74%, Electricity 8%, Transport 10%. Inside the 74% block, the photo fills the top 67% and the calendar is an **overlay** on the bottom 40%, so the two overlap. The calendar shows 5 days.

## Data sources: service → hook → source
| Section | Service | Hook | Calls | Refresh |
|---|---|---|---|---|
| Weather | `services/weather.ts` | `useWeather` | Met.no directly from the browser | 30 min |
| Transport | `services/entur.ts` | `useTransport` | Entur GraphQL directly | 60 s |
| Electricity | `services/tibber.ts` | `useElectricity` | Tibber GraphQL directly | 5 min |
| Live power | `services/tibber.ts` (`TibberLiveConnection`) | `useLiveMeasurement` | Tibber WebSocket directly | stream; see Tibber socket under Resilience |
| Calendar | `services/calendar.ts` | `useCalendar` | backend `/api/calendar/events` | 15 min; 60 s retry on error (10 s for the first 6 tries until the first success) |
| Photos | `services/photos.ts` | `usePhotos` | backend `/api/photos` (no static fallback: iCloud URLs expire) | 30 s after the response's `expiresAt`, clamped to 30 s – 10 min; 60 s retry on error (10 s for the first 6 tries until the first list arrives); a broken image forces a refetch, at most once per 30 s |

Transport destination filter (`utils/destinationFilter.ts`): the default is blacklist `Vikhammeråsen`, which applies when `transport.destinationFilter` is missing; `destinationFilter: null` means explicitly off. A blacklist on purpose: AtB renames the inbound destination on detours, and a whitelist then hid every bus to town. Cancellations come from Entur's `cancellation` field (`includeCancelledTrips: true`), so cancelled trips take slots among the 15 departures fetched.

The hooks keep a module-level in-memory cache. Grid fee (nettleie) is not part of Tibber's `total`; it comes from config with separate day and night rates.

## Config and state
- `ConfigContext` starts from localStorage (`kiosk-app:config`) plus defaults. On the dashboard it then loads `/api/config/public`. On admin routes it loads `/api/config`, which requires authentication. Server config is merged over localStorage by `mergeServerConfig` (`utils/configMerge.ts`, which also holds `KioskConfig`, `defaultConfig` and `mergeWithDefaults`): `calendar` and `transport` come only from the server, and if the server has none the default applies, not localStorage. (Before the server answers, or if it is unreachable, the localStorage copy is used as is.)
- Once config comes from the server, the dashboard follows SSE on `/api/config/updates` (`useConfigUpdates`, reconnects with backoff 1 s → 10 s and exposes `connected`). Polling `/api/config/public` every 10 s runs **only while SSE is not connected**; each time SSE (re)connects, one catch-up check runs. The admin UI auto-saves to `PATCH /api/config/auto`, debounced by 1 s.
- `main.tsx` → `utils/versionBootstrap.ts`: if `/api/version` differs from the stored version, it clears localStorage before mounting.

## Resilience (each piece stands alone)
| Piece | File | Behaviour |
|---|---|---|
| Error boundary | `components/ErrorBoundary.tsx` | Red overlay, reloads after 10 s |
| Global handlers | `utils/errorRecovery.ts` | 5 errors within 60 s → reload |
| Visibility | `hooks/usePageVisibility.ts` (used by `App.tsx`) | Hidden > 5 min (measured from the hide event) → reload. Never fires on the Pi: CEC standby only switches the panel off and DPMS is disabled, so the page is never hidden and nothing in the app sees the TV turn on or off |
| Version poll | `hooks/useVersionCheck.ts` | `/api/version` every 30 s; a new version → clear storage and reload. There is no in-page freeze watchdog: it would run in the same event loop it is meant to watch |
| Tibber socket | `services/tibber.ts`, `hooks/useLiveMeasurement.ts` | State machine, `safeSend()`. Every state has a way out: CONNECTING/OPEN 25 s and SUBSCRIBED 40 s timeouts → force reconnect; ERROR 10 s → close; close → retry with backoff 1 s → 30 s (reset only by data); DATA_FLOWING with no `next` message for 20 s → force reconnect (`useLiveMeasurement`) |
| Connectivity indicator | `hooks/useConnectivity.ts`, `components/sections/ConnectivityWarning/` | Every 10 s: online if the Google favicon fetch succeeds, otherwise `navigator.onLine`. Offline → small pill under the date (rendered by `Header`, outside the layout flow) |
| Startup retry | `hooks/usePhotos.ts`, `hooks/useCalendar.ts` | Until the first successful fetch (e.g. right after boot), a failed photo or calendar fetch is retried after 10 s instead of 60 s, for at most 6 consecutive tries (module-level counter, reset on success), so a permanent failure such as a deleted album or a bad key falls back to 60 s. It can't pile up: photo fetches never overlap and the backend shares one iCloud fetch between requests; the calendar only retries after the previous fetch has failed. The backend has its own 5/10/20/30 s retry (`../server/CONTEXT.md`) |
| Photo slideshow | `hooks/usePhotos.ts`, `components/sections/PhotoSlideshow/` | Advances only to photos that have preloaded (looks up to 3 ahead, else stays). Crossfades on photo identity (`id`), so a renewed URL never replaces an image already on screen. The crossfade starts only once the new image has loaded: until then it is `invisible` and the last photo that rendered stays at full opacity underneath. A failed image is `hidden`, its URL is never stepped back onto, and a refetch is triggered. `next()` skips failed photos; when a list hits the failure cap, the next list continues past the photos already tried. A list is trusted until 60 s before `urlsExpireAt`: after that the slideshow stays on the current photo and refetches. At most 6 failed preloads per list. Fetch attempts time out after 15 s, and a fetch still running after 2 min no longer blocks new ones |

## Styling
- Tailwind only. The calendar uses glass effects (`backdrop-blur`, `bg-white/10`), and the blur is kept low. Chromium on the Pi 4 runs with GPU acceleration, but if rendering stutters, reduce the blur first.
- Icons: Met.no SVGs through `components/icons/WeatherIcon.tsx` (a glob import of `assets/weather-icons/*.svg`), and `lucide-react` for UI icons. **No emoji in the dashboard**, since they render inconsistently on the Pi.
- Tailwind preflight is **off** (`corePlugins.preflight: false`), so boxes are `content-box`. A `h-full w-full` container with padding or a border overflows its section, and the overflow is clipped at the bottom of the TV. Add `box-border` to such containers.
- The font is Roboto, self-hosted through `@fontsource-variable/roboto` (imported in `main.tsx`). Nothing is loaded from Google Fonts; without the import the Pi falls back to the wider DejaVu Sans.
- For layout bugs, measure in DevTools (1080x1920 viewport) before changing CSS.

## If it's not here
| The task is really about | Go to |
|---|---|
| What an `/api/*` route returns, auth, storage | `../server/CONTEXT.md` |
| Why the TV shows something different from your browser | `../docs/pi-operations.md` |

Nothing above fits → back to the routing table in `../CLAUDE.md`.

## Don't
- Don't call a third-party API through the backend unless it needs a secret that the browser must not see. Weather, Entur and Tibber are called from the browser on purpose.
- Don't hardcode a backend host or port. Use relative `/api/...`: Vite proxies it to :3003 in dev, and nginx proxies it to :3001 on the Pi.
