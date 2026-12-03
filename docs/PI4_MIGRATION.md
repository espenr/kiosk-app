# Pi 4 Migration

**Started:** 2026-11-14
**Status (2026-12-03):** The Pi 4 runs the dashboard on the TV from the **original card** at **`192.168.50.37`**
(Wi-Fi, DHCP reservation), renamed to **`kiosk` / `kiosk.local`** (§4). All §3 checks pass, including display, rotation
and CEC. Results: [§3a](#3a-first-boot-log-2026-12-03). A boot-time clock problem was found and fixed ([§3b](#3b-boot-clock-fix-2026-12-03)).
Next step: the remaining repo changes (§5).
Backup: `~/kiosk-sd-2026-11-14.img` (+ `.sha256`) on the dev machine, verified 2026-11-14.
Session context and open questions: [`PI4_HANDOFF.md`](PI4_HANDOFF.md).

The kiosk Pi, a **Raspberry Pi 2 Model B** with a USB Wi-Fi dongle, died on **2026-10-11**. It rebooted at
17:28 and 17:56, and its last log line was at 18:59. The replacement is a **Raspberry Pi 4 Model B, 8 GB**.
The old SD card is a Kingston Canvas Select Plus, 16 GB. When the migration is done, move this doc to `docs/archive/`.

New hostname: **`kiosk`** (`kiosk.local`), replacing `pi` (`pi.local`).

---

## 0. What the old card contains (inspected 2026-11-14)

| Item | Value |
|---|---|
| OS | Raspberry Pi OS **Trixie**, image 2025-12-04, **32-bit userland (armhf)** |
| Desktop | LXDE on X11, lightdm autologin (`autologin-session=LXDE`) |
| Kernels | v6/v7 at 6.12.62; **v8 (used by the Pi 4) at 6.12.47** |
| Hostname | `pi`, **set by cloud-init** (`bootfs/user-data`: `hostname: pi`, `manage_etc_hosts: true`) |
| App | `/var/www/kiosk` → `/var/www/kiosk-releases/v2026.04.05.153` (the latest release) |
| Display | Chromium from the user unit `kiosk.service`, `xrandr --output HDMI-1 --rotate left` |
| Network | NetworkManager + netplan (`/etc/netplan/90-NM-*.yaml`, root-only, not yet read) |

### State that is NOT in the repo and must survive
| Path on the Pi | What it is |
|---|---|
| `/var/www/kiosk-data/` | `machine.secret` + `config.enc.json`, `auth.json`, `config.internal.json` (Google service-account key), `config.public.json` |
| `/var/www/kiosk-releases/<ver>/.env` | `ICLOUD_ALBUM_URL`. `auto-update.sh` carries it from release to release |
| `~/.config/systemd/user/kiosk.service`, `tv-boot-on.service` | **Now copied into `scripts/systemd/`** (2026-11-14) |

`machine.secret` is random (`server/src/utils/crypto.ts`) and not tied to the hardware. As long as the whole
`kiosk-data/` folder comes along, `config.enc.json` can be read on any board.

---

## 1. Back up the card (do this first)

The card is the only copy of the state above. Back it up **before** it goes into the Pi 4, because the first boot
writes to it. The commands need sudo.

```bash
sync && udisksctl unmount -b /dev/mmcblk0p1 && udisksctl unmount -b /dev/mmcblk0p2
sudo dd if=/dev/mmcblk0 of=$HOME/kiosk-sd-2026-11-14.img bs=4M status=progress conv=fsync
sudo chown $USER: $HOME/kiosk-sd-2026-11-14.img
sha256sum $HOME/kiosk-sd-2026-11-14.img > $HOME/kiosk-sd-2026-11-14.img.sha256
```

Verify the image read-only:
```bash
LOOP=$(sudo losetup -rPf --show $HOME/kiosk-sd-2026-11-14.img)
sudo e2fsck -fn ${LOOP}p2
sudo mkdir -p /mnt/kiosk-img && sudo mount -o ro,noload ${LOOP}p2 /mnt/kiosk-img
sudo ls -l /mnt/kiosk-img/var/www/kiosk-data/machine.secret
sudo cat /mnt/kiosk-img/etc/netplan/90-NM-*.yaml   # look for a static IP or MAC binding
sudo umount /mnt/kiosk-img && sudo losetup -d $LOOP
```

- The image contains secrets: the Wi-Fi passphrase, the service-account key and the PIN salt. Keep it **outside the repo**, offline or encrypted.
- **Recommended:** write the image to a **new** card and boot that one, so the original stays untouched.
  The Pi died after several reboots in a row, so a failing card or power supply is possible.

---

## 2. Hardware checklist

- [x] **Micro-HDMI** cable to the TV, in **HDMI0** (the port next to USB-C). Connected 2026-12-03, shows up as `HDMI-1` / `HDMI-A-1`.
- [x] **USB-C supply, 5 V / 3 A** (the official 15 W one). `get_throttled=0x0`
- [ ] **Cooling** (heatsink or case), because it runs 24/7
- [x] **Leave the USB Wi-Fi dongle unplugged** and use the onboard Wi-Fi. Otherwise the interface names can swap.
- [x] In the router: reserve an IP for the Pi 4's Wi-Fi MAC address. **`88:a2:9e:b5:99:a2` → `192.168.50.37`** (2026-12-03)

---

## 3. First boot on the Pi 4 (old setup, still `pi.local`)

The card should boot as it is: bootfs has `start4*.elf`, `fixup4*.dat`, `bcm2711-rpi-4-b.dtb` and `kernel8.img`.
The Pi 4 picks a **64-bit kernel with a 32-bit userland**. That is expected; **never set `arm_64bit=0`**.

```bash
ssh pi@pi.local            # or the IP from the router
uname -m                   # expected: aarch64
dpkg --print-architecture  # expected: armhf
free -h                    # ~7.6 GiB
vcgencmd measure_temp
vcgencmd get_throttled     # 0x0 = OK
sudo dmesg | grep -iE "mmc|i/o error|ext4"

systemctl status kiosk-photos kiosk-updater.timer tv-on.timer tv-off.timer
systemctl --user status kiosk tv-boot-on unclutter
curl -s localhost:3001/api/health

DISPLAY=:0 xrandr -q      # output should still be HDMI-1, rotated left
ls /dev/cec*               # the Pi 4 has cec0 and cec1
cec-client -l

apt-mark showhold
apt policy linux-image-rpi-v8   # the v8 kernel is behind v7; check before any full-upgrade
```

### 3a. First boot log (2026-12-03)

Booted the **original card** (not a copy), since the backup image is verified. Ethernet was plugged in for the first boot as a fallback.

| Check | Result |
|---|---|
| Board / arch | Pi 4 Model B Rev 1.5, `aarch64` kernel, `armhf` userland, 7.6 GiB RAM |
| Health | 45 °C, `throttled=0x0`. dmesg: only an ext4 orphan cleanup (power pulled), no MMC/I/O errors |
| Disk | root partition 14 GB, 60 % used (not expanded; the card is 16 GB) |
| Services | all system and user units active, no failed units. Chromium starts (`--disable-gpu` still set) |
| Backend | `/api/health` OK, calendar returns events, photos 113/113 after a cold cache fill (~2 min) |
| Updater | already pulled `v2026.11.14.158`. **21 old releases** in `/var/www/kiosk-releases`, though only 3 should be kept: the cleanup in `auto-update.sh` apparently isn't working (not investigated) |
| CEC | `/dev/cec0` talks to the TV; `/dev/cec1` (unused port) fails with `errno=64`. `cec-client` without a device picks `cec0`, so `tv-control.sh` needs no change. `tv-control.sh off` → `standby`, `on` → `on` (tested 2026-12-03) |
| Display | TV on HDMI0: `HDMI-1 connected primary 1080x1920 left`, 1920x1080@60 mode. Dashboard renders rotated with all sections (tested 2026-12-03) |
| Kernel | `linux-image-rpi-v8` 6.12.47 installed, **6.12.62 available** (the v8 lag is gone). Upgrade after the display is confirmed |

**Network:**
- The onboard Wi-Fi came up on its own. The NetworkManager profile `netplan-wlan0-esole` (SSID `esole`, 5 GHz) is not bound to a MAC or interface.
- Ethernet is unplugged now, and the Pi runs on Wi-Fi only at `.37`.
- **Wi-Fi power save is off.** `nmcli con modify netplan-wlan0-esole 802-11-wireless.powersave 2` was persisted to netplan as `wifi.powersave: "2"`. Before the change, ping peaked at 104 ms. After it, the maximum was 8 ms.
- Fallback: plug in the cable, and the Pi gets `.41` via DHCP.

**SSH access:**
- The card only authorized an **older** dev-machine key (`SHA256:t1MMnl2L…`).
- The current key (`SHA256:wLeGD/ni…`, `~/.ssh/id_ed25519`) was added offline to `/home/pi/.ssh/authorized_keys`, with the card mounted on the dev machine (uid 1000 on both). The old key was kept.
- The `pi` password is unknown. Passwordless sudo works.
- Host key: ED25519 `SHA256:ys/TeRXs9Cso6xnDSgrpk/8kGtWX61HvHNw+ZRZBzWA`, matching the backup. It is in `known_hosts` for `.37`, `.41` and `pi.local`.
- The `pi` password hash was exposed in a chat session. Change the password (`sudo passwd pi`) if it is reused anywhere.

### 3b. Boot clock fix (2026-12-03)

The Pi has no RTC, and `fake-hwclock` is not installed. At boot the clock resumes from systemd-timesyncd's saved
time, which can be hours off. After the first boot with the TV, the clock read 10:48 until NTP synced at 18:55.
Chromium had already started, so the calendar request failed with
`invalid_grant ... Token must be a short-lived token ... Check your iat and exp values`. The dashboard showed
"Kunne ikke hente kalenderdata" and a stale weather forecast until a manual Ctrl+F5.

Fix:
- `scripts/wait-for-time-sync.sh` waits for `NTPSynchronized=yes` (at most 90 s, then starts anyway).
- `scripts/systemd/kiosk.service` runs it as `ExecStartPre=-…` (the `-` means a missing script never blocks the kiosk), with `TimeoutStartSec=180`.
- `src/hooks/useCalendar.ts` retries 60 s after a failed fetch instead of waiting for the 15-minute refresh.

The updated `kiosk.service` was copied to `~/.config/systemd/user/` by hand (releases don't install user units).
After a reboot, the journal showed `Clock synchronized after 1s`, and the calendar loaded with no error. The long-offline case (clock
hours off) has not been reproduced yet.

### Pi 4 adjustments
- [x] **`--disable-gpu`** removed from `kiosk.service` (2026-12-03). Tested 30 min via a drop-in: Chromium CPU ~20 % vs ~50 % with the flag,
  temperature unchanged (61–66 °C), no restarts, no GPU errors in the journal, `throttled=0x0`, rendering (blur, glass, transitions) correct.
- **CEC:** `tv-control.sh` runs `cec-client -s -d 1` without naming a device. If it hits the wrong port, pin
  the device **in the repo** (`scripts/tv-control.sh`). The auto-updater overwrites `/var/www/kiosk/scripts` with each release.
- **TV in standby at boot:** the last Xorg log shows "HDMI-1 disconnected → 1024x768". `hdmi_force_hotplug` is
  ignored under full KMS. If this happens, add `video=HDMI-A-1:1920x1080@60D` to `cmdline.txt`.

---

## 4. Rename to `kiosk`

cloud-init resets the hostname and `/etc/hosts` at boot, so disable it first.
That is safe here, because the network config lives in NetworkManager and netplan, not in cloud-init.

```bash
sudo touch /etc/cloud/cloud-init.disabled
sudo hostnamectl hostname kiosk
sudo sed -i 's/^127\.0\.1\.1.*/127.0.1.1 kiosk/' /etc/hosts
sudo systemctl restart avahi-daemon
sudo reboot
# from the dev machine:
ping kiosk.local && ssh pi@kiosk.local hostname
ssh-keygen -R 192.168.50.37; ssh-keygen -R 192.168.50.214; ssh-keygen -R pi.local
```

What else the rename affects:
- **The app is unaffected.** Calendar uses a service account, so there are no OAuth redirect URIs. The auto-updater only talks to
  `api.github.com`, and nginx uses `server_name _`.
- **Bookmarks** to `http://pi.local/admin` (phones, browsers) must be updated.
- **Chromium's profile lock embeds the hostname.** After the rename, `SingletonLock -> pi-1680` made Chromium exit
  with code 21 ("profile in use by another computer (pi)") in a restart loop. `kiosk.service` now removes the
  `Singleton*` files in `ExecStartPre`.

### 4a. Rename log (2026-12-03)

Done as above. `kiosk.local` resolves to `.37`, and the host key is unchanged (`SHA256:ys/TeRX…`, added to `known_hosts` for
`kiosk.local`). After the reboot, Chromium hit the stale profile lock above. Removing the lock fixed it.

The first auto-update after the rename (`v2026.12.03.160`) switched the symlink and restarted the backend, but then
**exited with status 1** at "Waiting for backend to initialize…". Cause: `((wait_count++))` under `set -e`
returns 1 when the counter is 0, so the script dies whenever the backend isn't up on the first health check.
Everything after that step never ran: the browser refresh, `verify_deployment` and **`cleanup_old_versions`**. That is why
21 releases had piled up. Fixed to `wait_count=$((wait_count + 1))`. The fixed script was also copied into the
live release on the Pi, because the updater runs the *current* release's copy.

### 4b. TV in standby after boot (2026-12-03)

After the 19:11 reboot the TV went to standby: `tv-boot-on` turned it on at 19:11:08–14, then `tv-off.service`
sent OFF at 19:11:18. Cause: both `tv-off.timer` and `tv-on.timer` had `Requires=tv-*.service` in `[Unit]`, so
starting the timer at boot also started the service. Whether the TV ended up on or off depended on which CEC
call won the adapter (`errno=16` = busy). Fixed: `Requires=` removed, and `Persistent=false` (a missed 23:30/06:00
would otherwise also race at boot, and the Pi has no RTC). Installed to `/etc/systemd/system/` by hand (system
units are not synced by the updater). Verified: restarting the timers no longer runs `tv-off.service`.

---

## 5. Repo changes once the rename works

- [x] `scripts/deploy.sh`, `scripts/setup-deploy.sh` and `scripts/kiosk-service.sh` default to `kiosk.local` / `192.168.50.37`,
      overridable via `PI_MDNS`, `PI_IP` and `PI_HOST`
- [x] Fix the release cleanup in `scripts/auto-update.sh`, which should keep only 3 releases. 21 had piled up on the card. Root cause in §4a.
- [x] `pi.local` → `kiosk.local` in `CLAUDE.md`, `README.md`, the helper scripts and the active docs. Historical docs
      (`docs/archive/`, `investigations/`, `implementation-notes/`, `plans/`, `CHANGELOG.md`, `pi2-*.md`) are left as written.
- [x] Hardware, OS and IP in `docs/architecture/raspberry-pi-infrastructure.md` and on the "Target Device" line in `CLAUDE.md`
- [x] User units (`kiosk.service`, `tv-boot-on.service`, `unclutter.service` in `scripts/systemd/`): `auto-update.sh`
      (`sync_user_units`) now copies changed ones into `~/.config/systemd/user/` on every deploy and runs
      `daemon-reload`, without restarting anything. It exports `XDG_RUNTIME_DIR`, without which `systemctl --user` silently
      failed from the updater; the existing unclutter check had never actually run. On a fresh install:
      copy them in once, then `systemctl --user enable kiosk tv-boot-on unclutter`.
- [x] Logrotate rule `scripts/logrotate/kiosk-updater` (weekly, keep 4), installed by `setup-auto-deploy.sh`.
      Installed by hand on the Pi 2026-12-03; `logrotate -d` OK.

Find leftovers: `git grep -nE "pi\.local|192\.168\.50\.(37|214)|Raspberry Pi 2|Pi 2 Model"`

---

## 6. Later (optional): fresh 64-bit OS

When the old card has proven it works, you can reinstall **Raspberry Pi OS (64-bit)** with Raspberry Pi Imager.
In Imager, set the hostname to `kiosk`, the user to `pi`, an SSH key and Wi-Fi.
Then restore `/var/www/kiosk-data/`, `.env`, nginx config, the systemd units (system and user) and the timers from the backup image.
The server dependencies are plain JS, and the updater runs `npm ci` on the Pi, so 64-bit won't break the backend.
Expect new SSH host keys (`ssh-keygen -R`).

---

## Done when
- [ ] The dashboard renders rotated after a cold boot, with no cursor and no blanking
- [ ] `/api/health` OK, calendar/Tibber/photos showing data
- [ ] The TV switches on at 06:00 and off at 23:30
- [ ] `ssh pi@kiosk.local` works after a reboot, and `npm run deploy` reaches the Pi
- [ ] `vcgencmd get_throttled` = `0x0` after a day of uptime
