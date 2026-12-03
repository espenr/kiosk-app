#!/bin/bash
#
# Refresh the TV browser (send Ctrl+F5 for hard refresh)
#

PI_USER="pi"
PI_MDNS="${PI_MDNS:-kiosk.local}"
PI_IP="${PI_IP:-192.168.50.37}"

# mDNS name first, reserved IP as fallback (override with PI_MDNS / PI_IP)
if ssh -o ConnectTimeout=3 -o BatchMode=yes "$PI_USER@$PI_MDNS" true &>/dev/null; then
    PI_HOST="$PI_MDNS"
else
    PI_HOST="$PI_IP"
fi

echo "Sending hard refresh to TV browser..."
ssh "$PI_USER@$PI_HOST" 'DISPLAY=:0 xdotool key --clearmodifiers ctrl+F5'
echo "Done!"
