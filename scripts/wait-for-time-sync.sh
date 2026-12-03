#!/bin/sh
# Wait until the system clock is NTP-synchronized before the kiosk browser starts.
#
# The Pi has no RTC: at boot the clock resumes from the last saved time, which can be
# hours off. Requests made before NTP sync then fail (e.g. Google rejects the calendar
# JWT with "invalid_grant ... iat and exp"). Gives up after a timeout so the kiosk
# still starts when the network is down.
#
# Usage: wait-for-time-sync.sh [timeout_seconds]   (default 90)

TIMEOUT="${1:-90}"
i=0
while [ "$i" -lt "$TIMEOUT" ]; do
  if [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = "yes" ]; then
    echo "Clock synchronized after ${i}s: $(date)"
    exit 0
  fi
  sleep 1
  i=$((i + 1))
done

echo "Clock not synchronized after ${TIMEOUT}s, starting anyway: $(date)"
exit 0
