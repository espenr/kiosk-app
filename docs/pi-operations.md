# Pi operations

A runbook for the kiosk Pi. It was checked against the live Pi on 2026-12-03: Raspberry Pi 4, hostname `kiosk`. SSH access: `ssh pi@kiosk.local`, or `ssh pi@192.168.50.37`. `sudo` needs no password.

## What runs where
| Thing | Location / unit |
|---|---|
| Live release | `/var/www/kiosk` → symlink to `/var/www/kiosk-releases/<ver>/` |
| Frontend | `/var/www/kiosk/dist/`, served by nginx on :80. The site is `/etc/nginx/sites-enabled/default`, a plain file whose server block matches `docker/pi/nginx-kiosk.conf` |
| Backend | `kiosk-photos.service` (system), `node /var/www/kiosk/server/dist/index.js`, `PORT=3001` |
| Persistent data | `/var/www/kiosk-data/`, linked as `/var/www/kiosk/server/data`. **Not in the repo or the releases; back it up** |
| `.env` (`ICLOUD_ALBUM_URL`) | in the release dir; `auto-update.sh` copies it forward |
| Updater | `kiosk-updater.timer` (system), every 5 min; log `/var/log/kiosk-updater.log`, rotated weekly by `/etc/logrotate.d/kiosk-updater` (from `setup-auto-deploy.sh`) |
| Browser | `kiosk.service` (user unit), Chromium `--kiosk http://localhost` |
| Cursor | `unclutter.service` (user unit) |
| TV power | `tv-on.timer` 06:00, `tv-off.timer` 23:30 (system); `tv-boot-on.service` (user) |

## Units
On a fresh Pi, as `pi`, run `bash /var/www/kiosk/scripts/setup-units.sh`. It installs the tv-on/tv-off units into `/etc/systemd/system` and enables the timers, installs `kiosk`, `tv-boot-on` and `unclutter` into `~/.config/systemd/user` and enables them, and warns if lingering is off. Unchanged files are skipped.

After that, each deploy keeps the user units in step: `auto-update.sh` (`sync_user_units`) copies changed `kiosk`, `tv-boot-on` and `unclutter` units into `~/.config/systemd/user` and runs `systemctl --user daemon-reload`; they take effect at the next restart or boot. The system units are not reinstalled by releases, so re-run `setup-units.sh` after changing `tv-on`/`tv-off`.

## OS configuration the repo does not manage
To rebuild a Pi, reproduce these by hand:
- **LightDM** (`/etc/lightdm/`): `autologin-user=pi`, `autologin-session=LXDE`, `xserver-command=X -s 0 -dpms` (no blanking).
- **Lingering** for `pi` (`loginctl enable-linger pi`), so the user units start at boot.
- **GNOME Keyring**: hidden in `~/.config/autostart/` (`gnome-keyring-{pkcs11,secrets,ssh}.desktop` with `Hidden=true`). Chromium also gets `--password-store=basic`. Together they keep the keyring unlock dialog away.
- **Wi-Fi power save off** (`nmcli … 802-11-wireless.powersave 2`). See `PI4_MIGRATION.md` §3a.
- Packages: `nginx`, `nodejs`, `chromium`, `unclutter`, `xdotool`, `cec-utils`, `scrot`, `unattended-upgrades`.
- **Automatic OS updates** (`unattended-upgrades`). Raspbian has no separate security suite, so `/etc/apt/apt.conf.d/52kiosk-unattended` allows the whole `Raspbian` and `Raspberry Pi Foundation` archives. It holds back kernel, firmware, `rpi-eeprom`, Mesa/libdrm and `xserver-*`, and never reboots. `20auto-upgrades` turns it on, and a drop-in in `/etc/systemd/system/apt-daily-upgrade.timer.d/kiosk.conf` moves the run to 03:00 (+30 min), before `tv-on`. Log: `/var/log/unattended-upgrades/`. The held-back packages are upgraded by hand: `sudo apt full-upgrade && sudo rpi-eeprom-update -a && sudo reboot`, then check the TV with a screenshot.

## Everyday commands
```bash
ssh pi@kiosk.local 'DISPLAY=:0 xdotool key --clearmodifiers ctrl+F5'   # hard-refresh the TV
ssh pi@kiosk.local 'DISPLAY=:0 scrot /tmp/s.png' && scp pi@kiosk.local:/tmp/s.png /tmp/kiosk.png

/var/www/kiosk/scripts/auto-update.sh status|update|rollback
journalctl -u kiosk-photos -n 50          # backend
journalctl -u kiosk-updater -f            # updater (also /var/log/kiosk-updater.log)
systemctl --user status kiosk unclutter   # browser, cursor
/var/www/kiosk/scripts/tv-control.sh on|off|status
curl -s localhost:3001/api/health
```

## Symptoms
| Symptom | Likely cause | Fix |
|---|---|---|
| Photo section shows "Invalid response type: text/html" | Backend was down while nginx answered with a 502/504 page | `systemctl status kiosk-photos`; the frontend retries every 60 s; Ctrl+F5 if impatient |
| Photos empty | No album URL, or iCloud failing for more than 90 min | Check `photos.sharedAlbumUrl` in admin, or `.env`; `journalctl -u kiosk-photos` |
| "Kunne ikke hente kalenderdata", `invalid_grant … iat/exp` in the log | System clock was wrong at boot (no RTC) | `timedatectl`; `kiosk.service` waits up to 90 s for NTP, and the calendar retries every 60 s |
| One person's events missing | That calendar is not shared with the service account's `client_email` | In Google Calendar → Settings and sharing → share with the `client_email` from the key, "See all event details" |
| Chromium restarts in a loop (exit code 21) | Stale `SingletonLock` from another hostname | `kiosk.service` deletes it before start; if it still happens, `rm ~/.config/chromium/Singleton*` |
| TV doesn't react to on/off | CEC | Check the TV's CEC setting (Philips: EasyLink), `echo scan \| cec-client -s -d 1`, replug HDMI with both devices powered |
| Cursor visible | unclutter not running | `systemctl --user restart unclutter` |
| Admin PIN forgotten | — | `sudo kiosk-admin reset-pin` (keeps settings) or `sudo kiosk-admin factory-reset` |
| Old releases piling up | Updater aborted before cleanup | `/var/log/kiosk-updater.log`; see `scripts/CONTEXT.md` "Don't" |
