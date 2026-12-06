# scripts — dev, deploy and Pi runtime
Rot: ../CLAUDE.md

## What this is
Shell scripts and systemd units. Most of them run **on the Pi**, from `/var/www/kiosk/scripts/`. Every release overwrites that folder, so a change made by hand on the Pi is lost at the next update; change it here instead. Units are copies outside that folder: `auto-update.sh` (`sync_user_units`) copies the user units `kiosk`, `tv-boot-on` and `unclutter` into `~/.config/systemd/user/` on every deploy and runs `daemon-reload` (they take effect at the next restart or boot). The system units in `/etc/systemd/system/` (`tv-on`/`tv-off`/`net-watchdog`) and the files in `system/` are **not reinstalled by releases**: after changing one, run `setup-units.sh` on the Pi as `pi`. Scripts the units run (`tv-control.sh`, `net-watchdog.sh`) are called through the `/var/www/kiosk` symlink, so they do follow releases. `setup-units.sh` is also the first-install step that enables all units and checks lingering.

## How a change reaches the TV
1. A push to `main` starts `../.github/workflows/release.yml`: typecheck, lint, build frontend and server, then the smoke test (`.github/scripts/smoke.mjs`; a failure stops the release), then `kiosk-app.tar.gz` (`dist/`, `server/`, `scripts/`, `docker/pi/nginx-kiosk.conf`), released as `vYYYY.MM.DD.<commit count>`.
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
| `net-watchdog.sh` | Pi, root | Pings the default gateway every minute. While it fails: reconnect Wi-Fi (2 min), restart NetworkManager (6 min), rebind the Wi-Fi chip's SDIO host (10 min), reboot (20 min; only at uptime ≥ 60 min, and after 4 unhelpful reboots in a row only at uptime ≥ 6 h; while blocked, steps 1–3 every 15 min). Logs a snapshot before each step: `journalctl -t net-watchdog`. Dry run and test overrides in its header. No `set -e`; every command runs through `run_bounded`, which never waits on a child stuck in D state |
| `systemd/net-watchdog.service` + `.timer` | Pi, system | Runs `net-watchdog.sh` every minute, from 3 min after boot. Installed by `setup-units.sh`. A broken release also breaks the watchdog; `auto-update.sh rollback` restores both |
| `system/90-kiosk-journal-size.conf` | Pi | journald drop-in (`SystemMaxUse=200M`, `MaxRetentionSec=1month`), installed by `setup-units.sh` into `/etc/systemd/journald.conf.d/` |
| `wait-for-time-sync.sh` | Pi | Waits up to 90 s for NTP (the Pi has no RTC) |
| `kiosk-admin` | Pi | `reset-pin`, `factory-reset`, `status` (installed by `setup-admin.sh`) |
| `setup-photo-server.sh` | Pi, once | Installs `kiosk-photos.service` and the nginx site from `../docker/pi/nginx-kiosk.conf` (backup to `/etc/nginx/kiosk-backup/`, `nginx -t`, restore on failure) |
| `setup-auto-deploy.sh` | Pi, once | Releases dir, updater units, `/etc/sudoers.d/kiosk-updater` (exactly the `sudo` commands in `auto-update.sh`, checked with `visudo -cf`) and `logrotate/kiosk-updater` → `/etc/logrotate.d/` (weekly, keep 4, `create 0644 pi pi`). **Adding a `sudo` call to `auto-update.sh` means adding it to the sudoers list here too** |
| `setup-units.sh` | Pi, as `pi` | First install: tv-on/tv-off/net-watchdog units into `/etc/systemd/system` (sudo) and enables the timers; persistent journal (`raspi-config nonint do_journald_storage 3` if not already) plus the size drop-in; `autoconnect-retries 0` on every Wi-Fi connection; `kiosk`, `tv-boot-on`, `unclutter` into `~/.config/systemd/user` and enables them; warns if lingering is off. Idempotent; re-run after changing a system unit or a file in `system/` (user units are synced by `auto-update.sh`) |
| `setup-admin.sh`, `setup-unclutter.sh` | Pi, once | Installers for a fresh Pi |
| `sync-photos.sh` | dev/Pi | Legacy: writes a static `photos.json`. The frontend no longer reads it (iCloud URLs expire after 20 min); photos come only from `/api/photos` |

The dev scripts (`deploy.sh`, `setup-deploy.sh`, `kiosk-service.sh`, `refresh-tv.sh`, `verify-pi-config.sh`) reach the Pi as `pi@kiosk.local`, falling back to `192.168.50.37`. Override with `PI_MDNS=…` / `PI_IP=…`; `kiosk-service.sh` also takes `PI_HOST=user@host`.

## What to load
| Task | Load | Skip |
|---|---|---|
| Release or updater behaviour | `auto-update.sh`, `../.github/workflows/release.yml` | dev scripts |
| Chromium, rotation, blanking | `systemd/kiosk.service` | updater |
| TV schedule or CEC | `systemd/tv-*`, `tv-control.sh`, `setup-units.sh` | everything else |
| Pi offline, Wi-Fi recovery, journald | `net-watchdog.sh`, `systemd/net-watchdog.*`, `setup-units.sh` | everything else |
| Setting up a new Pi | `../docs/pi-operations.md` first | — |

## If it's not here
| The task is really about | Go to |
|---|---|
| Diagnosing a live problem on the TV | `../docs/pi-operations.md` |
| Backend code behind `kiosk-photos` | `../server/CONTEXT.md` |

Nothing above fits → back to the routing table in `../CLAUDE.md`.

## Don't
- Don't push to `main` to "try something". Every push is a release on the TV. Use `pi-emulator.sh` or `npm run deploy` instead.
- Don't add `set -e` to `net-watchdog.sh`, or run a command there in the foreground or through `$(…)`/a pipe: use `run_bounded`. A failing or hanging step (a wedged Wi-Fi driver leaves processes in D state, which `timeout` waits for forever) must never stop the watchdog.
- Don't use `((x++))` under `set -e` in `auto-update.sh`: it returns 1 when x is 0 and aborts the script. That bug once stopped release cleanup.
