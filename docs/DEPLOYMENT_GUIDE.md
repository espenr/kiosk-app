# Deployment Guide - Raspberry Pi Kiosk

This guide covers deploying the Kiosk Application to a Raspberry Pi 4 Model B.

## Prerequisites

- Raspberry Pi 4 Model B with Raspberry Pi OS Lite installed
- SSH access configured
- Network connectivity
- NGINX installed

## Architecture Overview

```
┌─────────────────────────────────────┐
│    Raspberry Pi 4 Model B (8GB)     │
├─────────────────────────────────────┤
│  NGINX (serve static files)         │ ~10MB RAM
│  Node.js (photo proxy)              │ ~30MB RAM
│  Chromium (kiosk mode)              │ ~150-200MB RAM
├─────────────────────────────────────┤
│  Auto-updates via GitHub releases   │
└─────────────────────────────────────┘
```

## Deployment Methods

### Option 1: Automatic Deployment (Recommended)

Push to main → GitHub Actions builds → Pi auto-updates within 5 minutes.

See [Automatic Deployment](#automatic-deployment) section below.

### Option 2: Manual Deployment

From your development machine:

```bash
npm run deploy
```

## Installation Steps

### 1. Install Required Packages on Pi

```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install NGINX
sudo apt install -y nginx

# Install Chromium browser
sudo apt install -y chromium-browser

# Install unclutter (hide mouse cursor)
sudo apt install -y unclutter

# Install xdotool (for refresh automation if needed)
sudo apt install -y xdotool

# Install avahi for mDNS (allows resolving kiosk.local from any LAN machine)
sudo apt install -y avahi-daemon
sudo systemctl enable avahi-daemon
```

### 2. Configure NGINX

Create NGINX configuration:

```bash
sudo nano /etc/nginx/sites-available/kiosk
```

Add configuration:

```nginx
server {
    listen 80 default_server;
    root /var/www/kiosk/dist;
    index index.html;

    # API proxy to photo server
    location /api/ {
        proxy_pass http://127.0.0.1:3001/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }

    # Cache static assets
    location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # Security headers
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;
}
```

**Note:** Both deployment methods create the same directory structure with files in `/var/www/kiosk/dist/`.

Enable the site:

```bash
sudo ln -s /etc/nginx/sites-available/kiosk /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl restart nginx
```

### 3. Create Deployment Directory

```bash
sudo mkdir -p /var/www/kiosk
sudo chown pi:pi /var/www/kiosk
```

### 4. Deploy from Development Machine

From your development machine:

```bash
npm run build
npm run deploy
```

Or manually:

```bash
npm run build
rsync -avz --delete dist/ pi@192.168.50.37:/var/www/kiosk/
```

### 5. Configure Chromium Kiosk Mode

Create autostart script:

```bash
mkdir -p ~/.config/lxsession/LXDE-pi
nano ~/.config/lxsession/LXDE-pi/autostart
```

**Note:** This section documents the legacy LXDE autostart method. The current deployment uses systemd user services instead (see below).

Add the following content with **optimized flags for Pi Zero W 2**:

```bash
@lxpanel --profile LXDE-pi
@pcmanfm --desktop --profile LXDE-pi
@xscreensaver -no-splash

# Start Chromium in kiosk mode with memory optimizations
@chromium-browser \
  --kiosk \
  --noerrdialogs \
  --disable-infobars \
  --disable-session-crashed-bubble \
  --disable-features=TranslateUI \
  --check-for-update-interval=31536000 \
  --disable-pinch \
  --overscroll-history-navigation=0 \
  --memory-pressure-off \
  --js-flags="--max-old-space-size=256" \
  --disable-gpu \
  --disable-software-rasterizer \
  --disable-dev-shm-usage \
  --no-sandbox \
  --disable-setuid-sandbox \
  http://localhost
```

### Chromium Flags Explained

**Kiosk Mode:**
- `--kiosk` - Full-screen mode without UI elements
- `--noerrdialogs` - Suppress error dialogs
- `--disable-infobars` - Hide information bars
- `--disable-session-crashed-bubble` - No crash notifications

**Memory Optimizations:**
- `--memory-pressure-off` - Disable memory pressure monitoring
- `--js-flags="--max-old-space-size=256"` - Limit V8 heap to 256MB
- `--disable-gpu` - Disable GPU compositing (save memory)
- `--disable-software-rasterizer` - Disable software rasterizer fallback
- `--disable-dev-shm-usage` - Use /tmp instead of /dev/shm (limited on Pi)

**Security/Sandbox:**
- `--no-sandbox` - Disable sandboxing (saves memory)
- `--disable-setuid-sandbox` - Disable SUID sandbox

**UI Features:**
- `--disable-features=TranslateUI` - No translation prompts
- `--disable-pinch` - Disable pinch-to-zoom
- `--overscroll-history-navigation=0` - Disable swipe navigation

### 6. Auto-Start X Server

If not auto-starting, configure auto-login and X server:

```bash
sudo raspi-config
# Navigate to: System Options -> Boot / Auto Login -> Desktop Autologin
```

Or edit `/etc/systemd/system/getty@tty1.service.d/autologin.conf`:

```ini
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin pi --noclear %I $TERM
```

### 7. Disable Screen Blanking

Edit lightdm configuration:

```bash
sudo nano /etc/lightdm/lightdm.conf
```

Under `[Seat:*]` section, add:

```ini
xserver-command=X -s 0 -dpms
```

Or add to autostart:

```bash
@xset s off
@xset -dpms
@xset s noblank
```

## Memory Management

### Monitor Memory Usage

```bash
# Check overall memory
free -h

# Check process memory
ps aux --sort=-%mem | head -10

# Monitor in real-time
htop
```

### Expected Memory Usage

```
Component              Memory Usage
-----------------------------------
Raspberry Pi OS Lite   ~100MB
NGINX                  ~10MB
Chromium (optimized)   ~150-200MB
-----------------------------------
Total                  ~260-310MB
Free                   ~200-250MB
```

### Emergency Memory Tuning

If experiencing memory issues:

1. **Reduce GPU memory allocation:**
   ```bash
   sudo raspi-config
   # Performance Options -> GPU Memory -> Set to 16MB
   ```

2. **Enable zram compression:**
   ```bash
   sudo apt install -y zram-tools
   sudo nano /etc/default/zramswap
   # Set PERCENTAGE=50
   sudo systemctl restart zramswap
   ```

3. **Further reduce Chromium memory:**
   ```bash
   --js-flags="--max-old-space-size=192"
   ```

## Updating the Application

From your development machine:

```bash
npm run deploy
```

The app will automatically refresh (or add auto-refresh script):

```bash
# On Pi, create refresh script
echo '#!/bin/bash
export DISPLAY=:0
xdotool key F5' > ~/refresh-browser.sh
chmod +x ~/refresh-browser.sh

# Add to deployment
ssh pi@kiosk.local '~/refresh-browser.sh'
```

## Monitoring and Maintenance

### Check NGINX Status

```bash
sudo systemctl status nginx
```

### View NGINX Logs

```bash
sudo tail -f /var/log/nginx/access.log
sudo tail -f /var/log/nginx/error.log
```

### Restart Services

```bash
# Restart NGINX
sudo systemctl restart nginx

# Restart X Server (reconnect via SSH first)
sudo systemctl restart lightdm
```

### Auto-Reboot Schedule (Optional)

Reboot daily at 3 AM to clear memory:

```bash
sudo crontab -e
# Add:
0 3 * * * /sbin/shutdown -r now
```

## Troubleshooting

### Chromium Won't Start

1. Check X server is running:
   ```bash
   echo $DISPLAY  # Should show :0 or :0.0
   ```

2. Try starting manually:
   ```bash
   DISPLAY=:0 chromium-browser --kiosk http://localhost
   ```

3. Check for errors:
   ```bash
   cat ~/.xsession-errors
   ```

### Out of Memory Errors

1. Reduce Chromium memory limit
2. Enable zram compression
3. Consider hardware upgrade (Pi 3B+ or 4)

### App Not Loading

1. Check NGINX is running:
   ```bash
   curl http://localhost
   ```

2. Check files are deployed:
   ```bash
   ls -la /var/www/kiosk/
   ```

3. Check browser console:
   - Press F12 in Chromium
   - Look for JavaScript errors

### Network Issues

1. Check WiFi connection:
   ```bash
   iwconfig
   ```

2. Check external API access:
   ```bash
   curl -I https://api.weather.gov
   ```

## Security Considerations

### Firewall (Optional)

```bash
sudo apt install -y ufw
sudo ufw allow 22/tcp   # SSH
sudo ufw allow 80/tcp   # HTTP
sudo ufw enable
```

### Update Regularly

```bash
sudo apt update && sudo apt upgrade -y
```

### Secure SSH

1. Use SSH keys instead of passwords
2. Disable password authentication
3. Change default port (optional)

## Performance Tips

1. **Use Raspberry Pi OS Lite** - No desktop environment overhead
2. **Minimize background services** - Disable unused services
3. **Use static IP** - Faster network resolution
4. **Regular reboots** - Clear accumulated memory leaks
5. **Monitor temperature** - Ensure adequate cooling

## API Configuration

Since there's no backend, API keys and configurations are managed client-side:

### Environment Variables (Build Time)

Create `.env.production`:

```env
VITE_WEATHER_API_KEY=your_api_key_here
VITE_CALENDAR_CLIENT_ID=your_google_client_id
```

These are embedded at build time.

### Runtime Configuration

Widget configurations are stored in browser localStorage. To reset:

```javascript
// In browser console
localStorage.clear();
location.reload();
```

## Automatic Deployment

The Pi automatically deploys updates when code is pushed to the main branch.

### How It Works

```
Push to main → GitHub Actions builds → Creates release → Pi polls → Downloads & deploys
```

1. **GitHub Actions** (`.github/workflows/release.yml`):
   - Runs on every push to main
   - Builds frontend and server
   - Creates versioned GitHub release with `kiosk-app.tar.gz`

2. **Pi Polling** (systemd timer):
   - Checks GitHub every 5 minutes for new releases
   - Downloads and extracts if version differs
   - Preserves `.env` configuration
   - Restarts services automatically

### Directory Structure

```
/var/www/kiosk                    → symlink to current version
/var/www/kiosk-releases/
├── v2026.02.17.1/               # Current version
│   ├── dist/                    # Frontend build
│   ├── server/                  # Photo proxy server
│   ├── scripts/                 # Deployment scripts
│   └── VERSION                  # Version identifier
├── v2026.02.17.0/               # Previous version (for rollback)
└── staging/                     # Temporary during deploy
```

### Pi Setup (one-time)

After the initial manual deploy:

```bash
# Fix permissions
sudo chown pi:pi /var/www
sudo chown -R pi:pi /var/www/kiosk
sudo touch /var/log/kiosk-updater.log
sudo chown pi:pi /var/log/kiosk-updater.log

# Run setup script
sudo bash /var/www/kiosk/scripts/setup-auto-deploy.sh
```

This installs:
- Systemd timer for polling every 5 minutes
- Sudoers rules for passwordless service restarts
- Directory structure for versioned releases

### Commands

```bash
# Check update status
/var/www/kiosk/scripts/auto-update.sh status

# Manual update
/var/www/kiosk/scripts/auto-update.sh update

# Rollback to previous version
/var/www/kiosk/scripts/auto-update.sh rollback

# View update logs
journalctl -u kiosk-updater -f

# Check timer status
systemctl status kiosk-updater.timer

# Disable auto-updates
sudo systemctl disable --now kiosk-updater.timer
```

### Troubleshooting Auto-Deploy

**Updates not happening:**
```bash
# Check timer is running
systemctl status kiosk-updater.timer

# Check last run
journalctl -u kiosk-updater --since "1 hour ago"

# Manual test
/var/www/kiosk/scripts/auto-update.sh update
```

**Permission errors:**
```bash
# Fix common permission issues
sudo chown pi:pi /var/www
sudo chown -R pi:pi /var/www/kiosk-releases
sudo chown pi:pi /var/log/kiosk-updater.log
```

**Nginx 403 after update:**
- Ensure nginx root is `/var/www/kiosk/dist` (not `/var/www/kiosk`)
- Reload nginx: `sudo nginx -t && sudo systemctl reload nginx`

## Photo Proxy Server

The photo slideshow requires a backend proxy to handle iCloud URL expiration.

### Setup

```bash
# Configure iCloud album URL
echo 'ICLOUD_ALBUM_URL=https://www.icloud.com/sharedalbum/#TOKEN' > /var/www/kiosk/.env

# Install and start service
sudo bash /var/www/kiosk/scripts/setup-photo-server.sh

# Verify
curl http://localhost/api/health
```

### Service Management

```bash
# Check status
systemctl status kiosk-photos

# View logs
journalctl -u kiosk-photos -f

# Restart
sudo systemctl restart kiosk-photos
```

## Systemd Services

The kiosk uses systemd user services for managing components:

### Kiosk Service (Chromium)

Manages the Chromium browser in kiosk mode.

**Setup:**
```bash
# Install service (usually done by setup scripts)
cp scripts/systemd/kiosk.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable kiosk.service
systemctl --user start kiosk.service
```

**Management:**
```bash
# Status
systemctl --user status kiosk.service

# Restart
systemctl --user restart kiosk.service

# Logs
journalctl --user -u kiosk.service -f
```

### Unclutter Service (Cursor Hiding)

Hides the mouse cursor after 0.1 seconds of inactivity.

**Setup:**
```bash
# Install and configure
sudo bash /var/www/kiosk/scripts/setup-unclutter.sh
```

**Management:**
```bash
# Status
systemctl --user status unclutter.service

# Stop (for debugging - makes cursor visible)
systemctl --user stop unclutter.service

# Start (hide cursor)
systemctl --user start unclutter.service

# Logs
journalctl --user -u unclutter.service
```

**Helper Commands:**
```bash
# Check cursor status from dev machine
./scripts/kiosk-service.sh cursor-status

# Hide cursor
./scripts/kiosk-service.sh hide-cursor

# Show cursor (for debugging)
./scripts/kiosk-service.sh show-cursor
```

## Future Improvements

- Admin interface for remote configuration
- Health monitoring and alerting
- Automatic browser refresh on deploy
