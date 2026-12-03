# scripts — dev, deploy and Pi runtime
Rot: ../CLAUDE.md

## What this is
Shell scripts and systemd units. Most of them run **on the Pi**, from `/var/www/kiosk/scripts/`. Every release overwrites that folder, so a change made by hand on the Pi is lost at the next update; change it here instead. Units are copies outside that folder: `auto-update.sh` (`sync_user_units`) copies the user units `kiosk`, `tv-boot-on` and `unclutter` into `~/.config/systemd/user/` on every deploy and runs `daemon-reload` (they take effect at the next restart or boot). The system units in `/etc/systemd/system/` (`tv-on`/`tv-off`) are **not reinstalled by releases**: after changing one, run `setup-units.sh` on the Pi as `pi`. `setup-units.sh` is also the first-install step that enables all units and checks lingering.

## How a change reaches the TV
1. A push to `main` starts `../.github/workflows/release.yml`: typecheck, lint, build, then `kiosk-app.tar.gz`, released as `vYYYY.MM.DD.<commit count>`.
2. On the Pi, `kiosk-updater.timer` runs every 5 min (and 2 min after boot) and calls `auto-update.sh update`. That script:
   - polls the latest GitHub release of `espenr/kiosk-app`
   - unpacks it to `/var/www/kiosk-releases/<ver>/` and carries `.env` over
   - switches the `/var/www/kiosk` symlink
   - restarts `kiosk-photos`, waits for `localhost:3001/api/health`, syncs the user units, then sends Ctrl+F5 to Chromium with `xdotool`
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
| `systemd/tv-on`/`tv-off` `.timer` + `.service` | Pi, system | TV on at 06:00 and off at 23:30 via `tv-control.sh` (HDMI-CEC). Installed by `setup-units.sh` |
| `systemd/tv-boot-on.service` | Pi, user | TV on at boot |
| `wait-for-time-sync.sh` | Pi | Waits up to 90 s for NTP (the Pi has no RTC) |
| `kiosk-admin` | Pi | `reset-pin`, `factory-reset`, `status` (installed by `setup-admin.sh`) |
| `setup-photo-server.sh` | Pi, once | Installs `kiosk-photos.service` and the nginx site from `../docker/pi/nginx-kiosk.conf` (backup to `/etc/nginx/kiosk-backup/`, `nginx -t`, restore on failure) |
| `setup-auto-deploy.sh` | Pi, once | Releases dir, updater units, `/etc/sudoers.d/kiosk-updater` (exactly the `sudo` commands in `auto-update.sh`, checked with `visudo -cf`) and `logrotate/kiosk-updater` → `/etc/logrotate.d/` (weekly, keep 4, `create 0644 pi pi`). **Adding a `sudo` call to `auto-update.sh` means adding it to the sudoers list here too** |
| `setup-units.sh` | Pi, as `pi` | First install: tv-on/tv-off units into `/etc/systemd/system` (sudo) and enables the timers; `kiosk`, `tv-boot-on`, `unclutter` into `~/.config/systemd/user` and enables them; warns if lingering is off. Idempotent; re-run after changing a tv-on/tv-off unit (user units are synced by `auto-update.sh`) |
| `setup-admin.sh`, `setup-unclutter.sh` | Pi, once | Installers for a fresh Pi |
| `sync-photos.sh` | dev/Pi | Writes a static `photos.json` that the frontend falls back to |

The dev scripts (`deploy.sh`, `setup-deploy.sh`, `kiosk-service.sh`, `refresh-tv.sh`, `verify-pi-config.sh`) reach the Pi as `pi@kiosk.local`, falling back to `192.168.50.37`. Override with `PI_MDNS=…` / `PI_IP=…`; `kiosk-service.sh` also takes `PI_HOST=user@host`.

## What to load
| Task | Load | Skip |
|---|---|---|
| Release or updater behaviour | `auto-update.sh`, `../.github/workflows/release.yml` | dev scripts |
| Chromium, rotation, blanking | `systemd/kiosk.service` | updater |
| TV schedule or CEC | `systemd/tv-*`, `tv-control.sh`, `setup-units.sh` | everything else |
| Setting up a new Pi | `../docs/pi-operations.md` first | — |

## Known gaps
- `setup-photo-server.sh` installs `../docker/pi/nginx-kiosk.conf` as `/etc/nginx/sites-enabled/default`, but release tarballs do not ship `docker/`. On a Pi set up from a release, copy the file over and pass `NGINX_CONF_SRC=/path`. That file also lacks the live Pi's `listen [::]:80 default_server`.

## If it's not here
| The task is really about | Go to |
|---|---|
| Diagnosing a live problem on the TV | `../docs/pi-operations.md` |
| Backend code behind `kiosk-photos` | `../server/CONTEXT.md` |

Nothing above fits → back to the routing table in `../CLAUDE.md`.

## Don't
- Don't push to `main` to "try something". Every push is a release on the TV. Use `pi-emulator.sh` or `npm run deploy` instead.
- Don't use `((x++))` under `set -e` in `auto-update.sh`: it returns 1 when x is 0 and aborts the script. That bug once stopped release cleanup.
