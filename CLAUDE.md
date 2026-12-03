# kiosk-app — map

## What this is
A family dashboard for a 32" portrait TV (1080x1920). It shows a clock, weather, an iCloud photo slideshow with a calendar overlay, electricity prices and bus departures. A PIN-protected admin UI lives at `/admin`. The frontend is Preact + TypeScript + Vite, backed by a small Node backend, and it runs on a Raspberry Pi 4 (`kiosk.local`, `192.168.50.37`). The code is the primary documentation; these files only route you to it.

## Structure
```
kiosk-app/
├── src/        frontend (dashboard + admin)          → src/CONTEXT.md
├── server/     Node backend behind /api/*            → server/CONTEXT.md
├── scripts/    Pi deploy, auto-update, systemd units → scripts/CONTEXT.md
├── docker/     local Pi emulator                     → docker/CONTEXT.md
└── docs/       Pi runbook + active migration notes   → docs/CONTEXT.md
```

## Routing
| Task | Go to | Read |
|---|---|---|
| Dashboard section, admin UI, styling, client-side resilience | `src/` | `src/CONTEXT.md` |
| API route, photo proxy, calendar auth, config storage/encryption | `server/` | `server/CONTEXT.md` |
| Deploy, release, auto-update, systemd, TV on/off, cursor | `scripts/` | `scripts/CONTEXT.md` |
| Something is wrong on the TV or the Pi | `docs/` | `docs/pi-operations.md` |
| Pi 4 migration (in progress) | `docs/` | `docs/PI4_MIGRATION.md` |
| Test a release locally the way the Pi runs it | `docker/` | `docker/CONTEXT.md` |
| **No row fits** | — | **Ask. Don't guess a folder.** |

## Commands
| Command | What |
|---|---|
| `./scripts/start-dev.sh [status\|stop\|restart]` | Vite on :3002 + backend on :3003 (log `/tmp/kiosk-dev-backend.log`) |
| `npm run typecheck && npm run lint` | **Run before every commit.** Both must pass with zero warnings |
| `npm run build` | `tsc && vite build` |
| `npm run build && (cd server && npm run build) && node .github/scripts/smoke.mjs` | Smoke test CI runs before every release (`SMOKE_OFFLINE=1` blocks external APIs) |
| `npm run deploy` | Manual rsync deploy to the Pi (`scripts/deploy.sh`) |

- Typecheck needs `src/version.json`, which is gitignored and written by CI. Locally: `echo '{"version":"dev"}' > src/version.json`.
- **Every push to `main` becomes a release, and the Pi installs it within ~5 minutes.** The only automated test is the CI smoke test (`.github/scripts/smoke.mjs`: `/api/health`, dashboard layout, `/admin` → setup, no uncaught errors), so check behaviour locally first.
- Screenshot of the real TV: `ssh pi@kiosk.local 'DISPLAY=:0 scrot /tmp/s.png' && scp pi@kiosk.local:/tmp/s.png /tmp/kiosk.png`

## Conventions
- TypeScript, no new `any`. Functional components with hooks. Tailwind classes; inline styles only for dynamic values.
- camelCase for values, PascalCase for components and types. Imports: external → internal → styles.
- Repo docs are in English. Answer the user in Norwegian.

## What not to load
- `docs/PI4_*.md`, unless the task is about the migration or Pi hardware.
- `src/assets/weather-icons/`: 62 Met.no SVGs named by symbol code. Never read them.
- `package-lock.json`, `server/package-lock.json`, `dist/`, `logs/`.
