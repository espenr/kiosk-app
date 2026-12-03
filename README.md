# Kiosk App

A family dashboard for a 32" TV in portrait (1080x1920), running on a Raspberry Pi 4. It shows:
- clock and weather (Met.no)
- a photo slideshow from an iCloud shared album
- a 5-day family calendar (Google Calendar)
- electricity prices and live consumption (Tibber)
- the next bus departures (Entur)

It is configured from a phone through a PIN-protected admin page at `http://kiosk.local/admin`.

## Installation

Requires Node.js 20 or newer (CI builds with 20) and npm.

```bash
npm install
(cd server && npm install)
echo '{"version":"dev"}' > src/version.json   # written by CI in real builds
```

## Usage

```bash
./scripts/start-dev.sh          # frontend http://localhost:3002, backend :3003
./scripts/start-dev.sh status   # or: stop, restart
```

The first visit to `/admin` starts the setup wizard. The backend stores its config in `server/data/`, which is gitignored.

**Deploying:** every push to `main` builds a GitHub release, and the Pi installs it within about 5 minutes (`scripts/auto-update.sh`). `npm run deploy` does a manual rsync deploy instead. To try a release locally the way the Pi runs it, use the Docker emulator in [`docker/pi/`](docker/pi/README.md).

**Operating the Pi:** see [`docs/pi-operations.md`](docs/pi-operations.md).

## Contributing

```bash
npm run typecheck && npm run lint   # must pass before every commit; CI runs the same
npm run build
```

CI runs a smoke test before it creates a release, and a failure stops the release. `.github/scripts/smoke.mjs` starts the built backend on port 3001 with an empty data dir, serves `dist/` with `/api` proxied to it, and checks in headless Chrome at 1080x1920 that:

- `GET /api/health` returns `ok`
- `/` renders the header, the photo/calendar section, electricity and transport, with no uncaught errors
- `/admin` redirects to the setup page

It does not check data from Met.no, Entur, Tibber or iCloud. Run it locally after a build (ports 3001 and 4173 must be free):

```bash
npm run build && (cd server && npm run build)
node .github/scripts/smoke.mjs                  # SMOKE_OFFLINE=1 blocks all external requests
```

That is the only automated test, so check changes in the dev server or the emulator before pushing, because `main` goes straight to the TV.

## License

There is no license file. `package.json` declares ISC.
