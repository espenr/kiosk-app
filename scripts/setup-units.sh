#!/bin/bash
#
# Install the kiosk's systemd units on the Pi. Run once on a fresh Pi (it
# enables the units and checks lingering), and again after changing a system
# unit (tv-on/tv-off/net-watchdog) or a file in scripts/system/. The user units
# are also kept in step by auto-update.sh (sync_user_units) on every deploy, so
# a user-unit change needs no re-run.
# Safe to re-run: unchanged files and settings are left alone.
#
#   System units (sudo):  tv-on/tv-off/net-watchdog .service + .timer
#                         -> /etc/systemd/system, daemon-reload,
#                         enable --now the three timers
#   System config (sudo): journald: Storage=persistent (raspi-config) and
#                         90-kiosk-journal-size.conf -> /etc/systemd/journald.conf.d,
#                         restart journald + flush if either changed;
#                         NetworkManager: autoconnect-retries 0 (retry forever)
#                         on every Wi-Fi connection
#   User units:           kiosk, tv-boot-on, unclutter -> ~/.config/systemd/user,
#                         systemctl --user daemon-reload, enable (not started)
#
# Usage, as user pi (not with sudo):
#   bash /var/www/kiosk/scripts/setup-units.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_SRC="$SCRIPT_DIR/systemd"
CONFIG_SRC="$SCRIPT_DIR/system"
JOURNALD_DIR="/etc/systemd/journald.conf.d"
JOURNALD_CONF="90-kiosk-journal-size.conf"
SYSTEM_DIR="/etc/systemd/system"
USER_DIR="$HOME/.config/systemd/user"

SYSTEM_UNITS=(tv-on.service tv-off.service tv-on.timer tv-off.timer net-watchdog.service net-watchdog.timer)
SYSTEM_ENABLE=(tv-on.timer tv-off.timer net-watchdog.timer)   # only the timers; the services are oneshots they trigger
USER_UNITS=(kiosk.service tv-boot-on.service unclutter.service)

if [[ $EUID -eq 0 ]]; then
    echo "Run this as user pi, not as root: the user units belong in pi's ~/.config/systemd/user."
    echo "The script calls sudo itself for the system units."
    exit 1
fi

# An ssh session normally has this; set it so systemctl --user reaches the user manager anyway.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

for unit in "${SYSTEM_UNITS[@]}" "${USER_UNITS[@]}"; do
    if [[ ! -f "$UNIT_SRC/$unit" ]]; then
        echo "ERROR: $UNIT_SRC/$unit not found"
        exit 1
    fi
done
if [[ ! -f "$CONFIG_SRC/$JOURNALD_CONF" ]]; then
    echo "ERROR: $CONFIG_SRC/$JOURNALD_CONF not found"
    exit 1
fi

# A timer with Requires=<its service> starts that service as soon as the timer
# starts, so "enable --now" would fire tv-off right away (fixed in 007ced23).
# Refuse to install timers that still have it.
for timer in "${SYSTEM_ENABLE[@]}"; do
    if grep -q '^Requires=' "$UNIT_SRC/$timer"; then
        echo "ERROR: $UNIT_SRC/$timer has Requires=; enabling it would start its service now."
        echo "       Remove the Requires= line first."
        exit 1
    fi
done

# copy_unit SRC DEST_DIR [sudo]: install SRC into DEST_DIR if missing or different.
# Prints what it did; returns 0 if it copied, 1 if the file was already current.
copy_unit() {
    local src="$1" dest run=()
    dest="$2/$(basename "$1")"
    [[ "${3:-}" == sudo ]] && run=(sudo)
    if cmp -s "$src" "$dest"; then
        echo "  unchanged  $dest"
        return 1
    fi
    "${run[@]}" install -m 0644 "$src" "$dest"
    echo "  installed  $dest"
    return 0
}

echo "=== System units ($SYSTEM_DIR, via sudo) ==="
changed=0
for unit in "${SYSTEM_UNITS[@]}"; do
    if copy_unit "$UNIT_SRC/$unit" "$SYSTEM_DIR" sudo; then
        changed=$((changed + 1))
    fi
done
if [[ $changed -gt 0 ]]; then
    sudo systemctl daemon-reload
    echo "  ran        systemctl daemon-reload ($changed changed)"
else
    echo "  skipped    systemctl daemon-reload (nothing changed)"
fi
sudo systemctl enable --now "${SYSTEM_ENABLE[@]}"
echo "  ran        systemctl enable --now ${SYSTEM_ENABLE[*]}"

echo ""
echo "=== System config (via sudo) ==="
# Persistent journal, so the logs of an outage survive the reboot that ends it.
# raspi-config writes $JOURNALD_DIR/80-raspi-config-journal-storage.conf, which
# overrides Raspberry Pi OS's volatile default. Our file only caps the size.
journald_changed=0
sudo mkdir -p "$JOURNALD_DIR"
if copy_unit "$CONFIG_SRC/$JOURNALD_CONF" "$JOURNALD_DIR" sudo; then
    journald_changed=1
fi
# The last Storage= in the merged config is the one in effect
storage="$(systemd-analyze cat-config systemd/journald.conf 2>/dev/null \
    | sed -n 's/^[[:space:]]*Storage=[[:space:]]*\([^[:space:]]*\).*/\1/p' | tail -n 1 || true)"
if [[ "$storage" == persistent ]]; then
    echo "  unchanged  journald Storage=persistent"
elif command -v raspi-config >/dev/null 2>&1; then
    sudo raspi-config nonint do_journald_storage 3
    echo "  ran        raspi-config nonint do_journald_storage 3 (Storage was ${storage:-unset})"
    journald_changed=1
else
    echo "  WARNING    raspi-config not found; journald Storage=${storage:-unset}, logs are lost at reboot"
fi
if [[ $journald_changed -eq 1 ]]; then
    sudo systemctl restart systemd-journald
    sudo journalctl --flush
    echo "  ran        systemctl restart systemd-journald, journalctl --flush"
fi

# NetworkManager pauses autoconnect after autoconnect-retries failures
# (-1 = the global default: 4 tries, then 5 min blocked). 0 = retry forever. net-watchdog.sh is the main fix; this
# is belt and braces. NM writes the change back to /etc/netplan/90-NM-<uuid>.yaml.
if command -v nmcli >/dev/null 2>&1; then
    # Failures here only warn: the user units below must still be installed.
    wifi_found=0
    while IFS=: read -r uuid type; do
        [[ "$type" == 802-11-wireless ]] || continue
        wifi_found=1
        name="$(nmcli -g connection.id connection show "$uuid" 2>/dev/null || true)"
        name="${name:-$uuid}"
        if ! retries="$(nmcli -g connection.autoconnect-retries connection show "$uuid" 2>/dev/null)"; then
            echo "  WARNING    $name: could not read autoconnect-retries; left alone"
        elif [[ "$retries" == 0 ]]; then
            echo "  unchanged  $name: autoconnect-retries 0"
        elif sudo nmcli connection modify "$uuid" connection.autoconnect-retries 0; then
            echo "  set        $name: autoconnect-retries $retries -> 0"
        else
            echo "  WARNING    $name: could not set autoconnect-retries 0"
        fi
    done < <(nmcli -t -f UUID,TYPE connection show 2>/dev/null || echo "  WARNING    nmcli connection show failed" >&2)
    if [[ $wifi_found -eq 0 ]]; then
        echo "  skipped    autoconnect-retries (no Wi-Fi connection)"
    fi
else
    echo "  WARNING    nmcli not found; autoconnect-retries not set"
fi

echo ""
echo "=== User units ($USER_DIR) ==="
mkdir -p "$USER_DIR"
changed=0
for unit in "${USER_UNITS[@]}"; do
    if copy_unit "$UNIT_SRC/$unit" "$USER_DIR"; then
        changed=$((changed + 1))
    fi
done
systemctl --user daemon-reload
echo "  ran        systemctl --user daemon-reload ($changed changed)"
systemctl --user enable "${USER_UNITS[@]}"
echo "  ran        systemctl --user enable ${USER_UNITS[*]}"
if [[ $changed -gt 0 ]]; then
    echo "  note       changed user units take effect at the next restart or boot,"
    echo "             e.g. systemctl --user restart kiosk.service"
fi

# User units only start at boot if pi lingers (docs/pi-operations.md).
if [[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" != "yes" ]]; then
    echo ""
    echo "WARNING: lingering is off for $(id -un); the user units will not start at boot."
    echo "         Enable it with: sudo loginctl enable-linger $(id -un)"
fi

echo ""
echo "=== Status ==="
systemctl list-timers --no-pager "${SYSTEM_ENABLE[@]}" || true
echo ""
echo "Boots in the journal (more than one once it is persistent):"
sudo journalctl --list-boots --no-pager 2>/dev/null | tail -n 3 || true
systemctl --user is-enabled "${USER_UNITS[@]}" 2>/dev/null | paste -d' ' <(printf '%s\n' "${USER_UNITS[@]}") - || true
