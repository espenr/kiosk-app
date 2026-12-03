# scripts — dev, deploy and Pi runtime
Rot: ../CLAUDE.md

## What this is
Shell scripts and systemd units. Most of them run **on the Pi**, from `/var/www/kiosk/scripts/`. Every release overwrites that folder, so a change made by hand on the Pi is lost at the next update; change it here instead. Two exceptions: the user units under `~/.config/systemd/user/` and the system units in `/etc/systemd/system/` are copies that **releases do not reinstall**. After changing one of them, copy it to the Pi by hand.

## How a change reaches the TV
1. A push to `main` starts `../.github/workflows/release.yml`: typecheck, lint, build, then `kiosk-app.tar.gz`, released as `vYYYY.MM.DD.<commit count>`.
2. On the Pi, `kiosk-updater.timer` runs every 5 min (and 2 min after boot) and calls `auto-update.sh update`. That script:
   - polls the latest GitHub release of `espenr/kiosk-app`
   - unpacks it to `/var/www/kiosk-releases/<ver>/` and carries `.env` over
   - switches the `/var/www/kiosk` symlink
   - restarts `kiosk-photos`, waits for `localhost:3001/api/health`, then sends Ctrl+F5 to Chromium with `xdotool`
   - keeps 3 releases
3. Manual alternative: `npm run deploy` (`deploy.sh`) rsyncs a local build into the live release.

## Files
| File | Runs where | Purpose |
|---|---|---|
| `start-dev.sh` | dev | Vite :3002 + backend :3003; `status`, `stop`, `restart` |
| `deploy.sh`, `setup-deploy.sh` | dev | Manual deploy; SSH key setup |
| `kiosk-service.sh` | dev | Remote control over SSH: `status`, `logs`, `restart`, `verify`, `backend-*`, cursor commands |
| `refresh-tv.sh`, `verify-pi-config.sh` | dev | Hard-refresh the TV; quick Pi checks |
| `pi-emulator.sh` | dev | Docker Pi emulator, see `../docker/pi/README.md` |
| `auto-update.sh` | Pi | `update`, `rollback`, `status`; log `/var/log/kiosk-updater.log` |
| `kiosk-updater.service` + `.timer` | Pi, system | Runs the updater |
| `kiosk-photos.service` | Pi, system | Backend: `node server/dist/index.js`, `PORT=3001` |
| `systemd/kiosk.service` | Pi, user | Chromium `--kiosk http://localhost`. Before start: waits for NTP, clears Chromium Singleton locks, rotates HDMI-1 left, disables DPMS |
| `systemd/unclutter.service` | Pi, user | Hides the cursor |
| `systemd/tv-on`/`tv-off` `.timer` + `.service` | Pi, system | TV on at 06:00 and off at 23:30 via `tv-control.sh` (HDMI-CEC). **No installer**: copy them to `/etc/systemd/system/`, then `daemon-reload` and `enable --now` the timers |
| `systemd/tv-boot-on.service` | Pi, user | TV on at boot |
| `wait-for-time-sync.sh` | Pi | Waits up to 90 s for NTP (the Pi has no RTC) |
| `kiosk-admin` | Pi | `reset-pin`, `factory-reset`, `status` (installed by `setup-admin.sh`) |
| `setup-photo-server.sh`, `setup-auto-deploy.sh`, `setup-admin.sh`, `setup-unclutter.sh` | Pi, once | Installers for a fresh Pi |
| `sync-photos.sh` | dev/Pi | Writes a static `photos.json` that the frontend falls back to |

## What to load
| Task | Load | Skip |
|---|---|---|
| Release or updater behaviour | `auto-update.sh`, `../.github/workflows/release.yml` | dev scripts |
| Chromium, rotation, blanking | `systemd/kiosk.service` | updater |
| TV schedule or CEC | `systemd/tv-*`, `tv-control.sh` | everything else |
| Setting up a new Pi | `../docs/pi-operations.md` first | — |

## Known inconsistencies (left for PI4_MIGRATION §5)
- `deploy.sh` targets host `pi`, with fallback `192.168.50.214`. `kiosk-service.sh` targets `pi@pi`. `setup-deploy.sh`, `refresh-tv.sh` and `verify-pi-config.sh` use `pi.local`. The Pi is now `kiosk.local` / `192.168.50.37`, so these fail until they are updated.
- `setup-photo-server.sh` inserts an nginx `proxy_pass` **with** a trailing slash, which breaks `/api/*`. The correct server block is `../docker/pi/nginx-kiosk.conf`; on the Pi it lives in `/etc/nginx/sites-enabled/default`.

## If it's not here
| The task is really about | Go to |
|---|---|
| Diagnosing a live problem on the TV | `../docs/pi-operations.md` |
| Backend code behind `kiosk-photos` | `../server/CONTEXT.md` |

Nothing above fits → back to the routing table in `../CLAUDE.md`.

## Don't
- Don't push to `main` to "try something". Every push is a release on the TV. Use `pi-emulator.sh` or `npm run deploy` instead.
- Don't use `((x++))` under `set -e` in `auto-update.sh`: it returns 1 when x is 0 and aborts the script. That bug once stopped release cleanup.
