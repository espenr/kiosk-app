#!/bin/bash
# Quick script to verify Pi configuration

PI_USER="pi"
PI_MDNS="${PI_MDNS:-kiosk.local}"
PI_IP="${PI_IP:-192.168.50.37}"

# mDNS name first, reserved IP as fallback (override with PI_MDNS / PI_IP)
if ssh -o ConnectTimeout=3 -o BatchMode=yes "$PI_USER@$PI_MDNS" true &>/dev/null; then
    PI_HOST="$PI_MDNS"
else
    PI_HOST="$PI_IP"
fi

echo "Checking Pi configuration..."
echo ""

echo "1. Checking if setup is complete:"
curl -s "http://$PI_HOST/api/auth/status" | python3 -m json.tool
echo ""

echo "2. Checking data files on Pi:"
ssh "$PI_USER@$PI_HOST" "ls -lh /var/www/kiosk/server/data/ 2>/dev/null"
echo ""

echo "3. Checking backend service:"
ssh "$PI_USER@$PI_HOST" "systemctl status kiosk-photos | grep -E 'Active:|Main PID'"
echo ""

echo "4. Testing auth endpoint from Pi localhost:"
ssh "$PI_USER@$PI_HOST" "curl -s http://localhost:3001/api/auth/status"
echo ""
