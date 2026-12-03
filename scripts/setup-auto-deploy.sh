#!/bin/bash
#
# Setup Automatic Deployment for Kiosk App
# Run this once on the Raspberry Pi to configure auto-updates
#
# Usage: sudo bash setup-auto-deploy.sh
#

set -e

# Check for root
if [[ $EUID -ne 0 ]]; then
    echo "This script must be run as root (sudo)"
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KIOSK_DIR="/var/www/kiosk"
RELEASES_DIR="/var/www/kiosk-releases"

echo "=========================================="
echo "Kiosk App Auto-Deploy Setup"
echo "=========================================="
echo ""

# Create releases directory structure
echo "[1/6] Creating directory structure..."
mkdir -p "$RELEASES_DIR"
chown -R pi:pi "$RELEASES_DIR"

# If kiosk is a directory (not symlink), migrate it
if [[ -d "$KIOSK_DIR" && ! -L "$KIOSK_DIR" ]]; then
    echo "[2/6] Migrating existing installation..."

    # Get current version or create one
    if [[ -f "$KIOSK_DIR/VERSION" ]]; then
        VERSION=$(cat "$KIOSK_DIR/VERSION")
    else
        VERSION="v$(date +'%Y.%m.%d').0"
        echo "$VERSION" > "$KIOSK_DIR/VERSION"
    fi

    # Move to releases dir
    mv "$KIOSK_DIR" "$RELEASES_DIR/$VERSION"

    # Create symlink
    ln -sfn "$RELEASES_DIR/$VERSION" "$KIOSK_DIR"

    echo "  Migrated existing install to $RELEASES_DIR/$VERSION"
else
    echo "[2/6] No existing installation to migrate (OK)"
fi

# Make auto-update script executable
echo "[3/6] Setting up auto-update script..."
chmod +x "$KIOSK_DIR/scripts/auto-update.sh"

# Let pi run, without a password, exactly the sudo commands auto-update.sh runs
# (grep sudo scripts/auto-update.sh) and nothing else. Keep the two in step.
# Arguments with a version name use sudoers regexes (^...$, sudo >= 1.9.10):
# [0-9.] admits no space or slash, so no extra paths can be smuggled in.
echo "[4/6] Configuring sudoers..."
SUDOERS_FILE="/etc/sudoers.d/kiosk-updater"
SYSTEMCTL_BIN="$(command -v systemctl)"
LN_BIN="$(command -v ln)"
MV_BIN="$(command -v mv)"
RM_BIN="$(command -v rm)"
SUDOERS_TMP="$(mktemp)"
cat > "$SUDOERS_TMP" << SUDOERS
# Installed by scripts/setup-auto-deploy.sh: the sudo commands scripts/auto-update.sh runs as pi
Cmnd_Alias KIOSK_UPDATER = \\
    $SYSTEMCTL_BIN restart kiosk-photos, \\
    $SYSTEMCTL_BIN start kiosk-photos, \\
    $LN_BIN ^-sfn $RELEASES_DIR/v[0-9][0-9.]* ${KIOSK_DIR}[.]new\$, \\
    $MV_BIN -T $KIOSK_DIR.new $KIOSK_DIR, \\
    $RM_BIN ^-rf $RELEASES_DIR/v[0-9][0-9.]*\$
pi ALL=(root) NOPASSWD: KIOSK_UPDATER
SUDOERS
if ! visudo -cf "$SUDOERS_TMP"; then
    rm -f "$SUDOERS_TMP"
    echo "ERROR: generated sudoers file is invalid (sudo >= 1.9.10 is needed); $SUDOERS_FILE left unchanged"
    exit 1
fi
install -m 0440 -o root -g root "$SUDOERS_TMP" "$SUDOERS_FILE"
rm -f "$SUDOERS_TMP"
echo "  Installed $SUDOERS_FILE"

# Install systemd service and timer
echo "[5/6] Installing systemd units..."
cp "$SCRIPT_DIR/kiosk-updater.service" /etc/systemd/system/
cp "$SCRIPT_DIR/kiosk-updater.timer" /etc/systemd/system/

systemctl daemon-reload
systemctl enable kiosk-updater.timer
systemctl start kiosk-updater.timer

# Rotate the updater log (it grew to ~10 MB with no rotation). The rule uses
# "create 0644 pi pi", so the fresh log after rotation stays writable for
# auto-update.sh, which runs as pi and opens the log per line (tee -a).
# pi cannot create files in /var/log, so make the log here on a fresh install.
echo "[6/6] Installing logrotate rule..."
if [[ ! -e /var/log/kiosk-updater.log ]]; then
    install -m 644 -o pi -g pi /dev/null /var/log/kiosk-updater.log
fi
install -m 644 -o root -g root "$SCRIPT_DIR/logrotate/kiosk-updater" /etc/logrotate.d/kiosk-updater
echo "  Installed /etc/logrotate.d/kiosk-updater"

echo ""
echo "=========================================="
echo "Setup Complete!"
echo "=========================================="
echo ""
echo "Auto-update is now enabled. The Pi will check for updates every 5 minutes."
echo ""
echo "Commands:"
echo "  Check status:     /var/www/kiosk/scripts/auto-update.sh status"
echo "  Manual update:    /var/www/kiosk/scripts/auto-update.sh update"
echo "  Rollback:         /var/www/kiosk/scripts/auto-update.sh rollback"
echo ""
echo "Systemd:"
echo "  Timer status:     systemctl status kiosk-updater.timer"
echo "  View logs:        journalctl -u kiosk-updater -f"
echo "  Disable updates:  sudo systemctl disable --now kiosk-updater.timer"
echo ""
