#!/bin/bash
#
# Install the kiosk's systemd units on the Pi. Run once on a fresh Pi (it
# enables the units and checks lingering), and again after changing a system
# unit (tv-on/tv-off). The user units are also kept in step by auto-update.sh
# (sync_user_units) on every deploy, so a user-unit change needs no re-run.
# Safe to re-run: unchanged files are left alone.
#
#   System units (sudo):  tv-on/tv-off .service + .timer -> /etc/systemd/system,
#                         daemon-reload, enable --now the two timers
#   User units:           kiosk, tv-boot-on, unclutter -> ~/.config/systemd/user,
#                         systemctl --user daemon-reload, enable (not started)
#
# Usage, as user pi (not with sudo):
#   bash /var/www/kiosk/scripts/setup-units.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_SRC="$SCRIPT_DIR/systemd"
SYSTEM_DIR="/etc/systemd/system"
USER_DIR="$HOME/.config/systemd/user"

SYSTEM_UNITS=(tv-on.service tv-off.service tv-on.timer tv-off.timer)
SYSTEM_ENABLE=(tv-on.timer tv-off.timer)   # only the timers; the services are oneshots they trigger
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
systemctl --user is-enabled "${USER_UNITS[@]}" 2>/dev/null | paste -d' ' <(printf '%s\n' "${USER_UNITS[@]}") - || true
