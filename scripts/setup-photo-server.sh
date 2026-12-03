#!/bin/bash
#
# Setup script for the photo proxy server on Raspberry Pi
# Run this script ON the Pi after deploying the server files.
#
# Usage: bash /var/www/kiosk/scripts/setup-photo-server.sh
#        sudo NGINX_CONF_SRC=/tmp/nginx-kiosk.conf bash /var/www/kiosk/scripts/setup-photo-server.sh
#
# Installs kiosk-photos.service and replaces /etc/nginx/sites-enabled/default
# with docker/pi/nginx-kiosk.conf (backup in /etc/nginx/kiosk-backup/, nginx -t
# before reload, restore on failure).

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
SERVICE_FILE="$SCRIPT_DIR/kiosk-photos.service"

echo "=== Setting up Kiosk Photo Proxy Server ==="

# Check if running as root or with sudo
if [ "$EUID" -ne 0 ]; then
    echo "This script needs sudo privileges for systemd configuration."
    echo "Re-running with sudo..."
    exec sudo bash "$0" "$@"
fi

# Install the nginx server block. The reference copy is docker/pi/nginx-kiosk.conf
# (also used by the Pi emulator): root /var/www/kiosk/dist, SPA fallback, and
# /api/ proxied to :3001 WITHOUT a trailing slash, so the /api prefix reaches
# the backend. On the Pi the active site is /etc/nginx/sites-enabled/default,
# a plain file. Override the source with NGINX_CONF_SRC=/path/to/file.
NGINX_SITE="/etc/nginx/sites-enabled/default"
NGINX_BACKUP_DIR="/etc/nginx/kiosk-backup"   # outside sites-enabled, so nginx never loads it

find_nginx_src() {
    local candidate
    for candidate in "${NGINX_CONF_SRC:-}" \
                     "$PROJECT_DIR/docker/pi/nginx-kiosk.conf"; do
        if [ -n "$candidate" ] && [ -f "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done
    return 1
}

# Fail before touching anything if the nginx site cannot be installed.
NGINX_SRC=""
if command -v nginx &> /dev/null && ! NGINX_SRC="$(find_nginx_src)"; then
    echo "ERROR: docker/pi/nginx-kiosk.conf not found (releases before this change did not ship it)."
    echo "Copy it from a checkout and re-run with NGINX_CONF_SRC, e.g.:"
    echo "  scp docker/pi/nginx-kiosk.conf pi@kiosk.local:/tmp/"
    echo "  sudo NGINX_CONF_SRC=/tmp/nginx-kiosk.conf bash $SCRIPT_DIR/setup-photo-server.sh"
    exit 1
fi

# Check if Node.js is installed
if ! command -v node &> /dev/null; then
    echo "Node.js not found. Installing..."
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y nodejs
fi

echo "Node.js version: $(node --version)"

# Install systemd service
echo ""
echo "Installing systemd service..."
cp "$SERVICE_FILE" /etc/systemd/system/kiosk-photos.service
systemctl daemon-reload
systemctl enable kiosk-photos.service

# Start the service
echo ""
echo "Starting photo proxy service..."
systemctl start kiosk-photos.service
systemctl status kiosk-photos.service --no-pager

echo ""
echo "Configuring Nginx..."
if ! command -v nginx &> /dev/null; then
    echo "nginx is not installed (apt-get install nginx), skipping Nginx setup."
elif [ -f "$NGINX_SITE" ] && [ ! -L "$NGINX_SITE" ] && cmp -s "$NGINX_SRC" "$NGINX_SITE"; then
    echo "Nginx site $NGINX_SITE already matches $NGINX_SRC, nothing to do"
else
    BACKUP=""
    if [ -e "$NGINX_SITE" ] || [ -L "$NGINX_SITE" ]; then
        mkdir -p "$NGINX_BACKUP_DIR"
        BACKUP="$NGINX_BACKUP_DIR/default.$(date +%Y%m%d-%H%M%S).$$"
        # -L: if the site is a symlink (stock Debian), save the content it points to
        cp -L "$NGINX_SITE" "$BACKUP" 2>/dev/null || cp -P "$NGINX_SITE" "$BACKUP"
        echo "Backed up $NGINX_SITE to $BACKUP"
    fi

    # Replace (not write through) a symlink, so the site becomes a plain file as on the Pi
    rm -f "$NGINX_SITE"
    install -m 0644 "$NGINX_SRC" "$NGINX_SITE"
    echo "Installed $NGINX_SRC as $NGINX_SITE"

    echo "Testing Nginx configuration..."
    if nginx -t; then
        echo "Reloading Nginx..."
        systemctl reload nginx
    else
        echo "ERROR: nginx -t failed with the new site."
        if [ -n "$BACKUP" ]; then
            rm -f "$NGINX_SITE"
            cp -P "$BACKUP" "$NGINX_SITE"
            echo "Restored $NGINX_SITE from $BACKUP; Nginx was not reloaded."
        else
            rm -f "$NGINX_SITE"
            echo "Removed the new site; Nginx was not reloaded."
        fi
        exit 1
    fi
fi

# Remove old cron job for sync-photos.sh (no longer needed)
echo ""
echo "Checking for old photo sync cron job..."
if crontab -u pi -l 2>/dev/null | grep -q "sync-photos.sh"; then
    echo "Removing old sync-photos.sh cron job (no longer needed)..."
    crontab -u pi -l 2>/dev/null | grep -v "sync-photos.sh" | crontab -u pi -
    echo "Cron job removed"
else
    echo "No old cron job found"
fi

echo ""
echo "=== Setup complete ==="
echo ""
echo "The photo proxy server is now running on port 3001."
echo "Nginx will proxy /api/* requests to the Node.js server."
echo ""
echo "To check status:  systemctl status kiosk-photos"
echo "To view logs:     journalctl -u kiosk-photos -f"
echo "To restart:       systemctl restart kiosk-photos"
