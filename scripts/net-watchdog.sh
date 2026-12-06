#!/bin/bash
#
# Network watchdog for the kiosk Pi. Runs as root every minute from
# net-watchdog.timer. Healthy means: the interface of the default route has an
# IPv4 address and the gateway answers at least one of three pings. That is the
# LAN, not the internet. While the check keeps failing, it escalates. Each step
# runs once per outage, at most one step per run:
#
#   >= 2 min   nmcli connection up <wlan0's connection, else the first Wi-Fi
#              connection> ifname wlan0 (no connection: nmcli device connect)
#   >= 6 min   systemctl restart NetworkManager
#   >= 10 min  unbind + bind the Wi-Fi chip's SDIO host (power-cycles the chip),
#              detached with systemd-run so a hung driver can't hang this script.
#              The host is looked up from wlan0, else the last one seen (saved in
#              /var/lib/net-watchdog/sdio-host), else fe300000.mmcnr
#   >= 20 min  systemctl reboot --no-block; systemctl reboot --force if the Pi
#              is still up 5 min later
#
# Reboot guard (the Pi has no RTC, so all times are /proc/uptime):
#   - reboot only when uptime >= 60 min
#   - after 4 reboots in a row that did not bring the network back, reboot only
#     when uptime >= 6 h (so at most 4 a day). The count is in
#     /var/lib/net-watchdog/failed-reboots and is reset once the network is back
#   - while a reboot is blocked, steps 1-3 repeat every 15 min
# That keeps a dead router from putting the Pi in a reboot loop.
#
# Logs with `logger -t net-watchdog` (read with `journalctl -t net-watchdog`):
# a snapshot of the network state before each step, one "reboot suppressed"
# line per outage, and one "recovered" line when the network is back. Nothing
# while healthy.
#
# Hangs: a wedged Wi-Fi driver can leave a process (iw, ip) stuck in D state,
# which no signal kills and which `timeout` would wait for forever. So every
# command runs in the background with its output in a file, and the script
# polls it until a deadline and then moves on without waiting (run_bounded).
# A run killed by systemd (TimeoutStartSec) leaves /run/net-watchdog/running
# behind; the next run then leaves iw and ip out of its snapshots. The reboot
# is requested before anything else in its run.
#
# Environment overrides, for testing:
#   NET_WATCHDOG_DRY_RUN=1       log the actions instead of running them, and
#                                log to stdout instead of the journal
#   NET_WATCHDOG_STATE_DIR       outage state  (default /run/net-watchdog)
#   NET_WATCHDOG_PERSIST_DIR     reboot count, SDIO host (default /var/lib/net-watchdog)
#                                (dry run: both default to /tmp/net-watchdog-dry-run/)
#   NET_WATCHDOG_UPTIME          uptime in seconds (default /proc/uptime)
#   NET_WATCHDOG_CHECK_CMD       health check run with bash -c; exit 0 = healthy
#   NET_WATCHDOG_ACTION_TIMEOUT  seconds before an action is killed (default 30)
#   NET_WATCHDOG_SYSFS           sysfs root for the SDIO host lookup (default /sys)
#
# No set -e: a failing step must not stop the watchdog. No ((x++)).

set -uo pipefail

IFACE=wlan0
IW=/usr/sbin/iw
# Fallback SDIO host and driver of the Pi 4's Wi-Fi chip
DEFAULT_SDIO_HOST=fe300000.mmcnr
DEFAULT_SDIO_DRIVER=bus/platform/drivers/mmc-bcm2835

DRY_RUN="${NET_WATCHDOG_DRY_RUN:-0}"
if [[ "$DRY_RUN" == 1 ]]; then
    STATE_DIR="${NET_WATCHDOG_STATE_DIR:-/tmp/net-watchdog-dry-run/state}"
    PERSIST_DIR="${NET_WATCHDOG_PERSIST_DIR:-/tmp/net-watchdog-dry-run/persist}"
else
    STATE_DIR="${NET_WATCHDOG_STATE_DIR:-/run/net-watchdog}"
    PERSIST_DIR="${NET_WATCHDOG_PERSIST_DIR:-/var/lib/net-watchdog}"
fi
CHECK_CMD="${NET_WATCHDOG_CHECK_CMD:-}"
ACTION_TIMEOUT="${NET_WATCHDOG_ACTION_TIMEOUT:-30}"
SYSFS="${NET_WATCHDOG_SYSFS:-/sys}"
COUNTER_FILE="$PERSIST_DIR/failed-reboots"
SDIO_FILE="$PERSIST_DIR/sdio-host"
OUT_DIR="$STATE_DIR/out"

# Seconds of continuous failure (steps 1-3 count from the current cycle,
# the reboot from the start of the outage)
STEP1_AFTER=120
STEP2_AFTER=360
STEP3_AFTER=600
REBOOT_AFTER=1200
REPEAT_EVERY=900          # steps 1-3 again, while a reboot is blocked
FORCE_AFTER=300           # reboot --force if still up this long after --no-block
MIN_UPTIME=3600
MAX_FAILED_REBOOTS=4
BACKOFF_UPTIME=21600      # after MAX_FAILED_REBOOTS: reboot only at uptime >= 6 h
SNAPSHOT_WAIT=6

# Time budget per run (net-watchdog.service has TimeoutStartSec=150). Each
# run_bounded call waits at most its timeout + 3 s:
#   check     ip route 8 + ip addr 8 + ping 13              = 29 s
#   snapshot  four commands in parallel                     =  6 s
#   step 1    up to three nmcli lookups 3 x 8 + action 33   = 57 s
#   worst run                                               ~ 92 s

# --- logging -----------------------------------------------------------------

log() {
    if [[ "$DRY_RUN" == 1 ]]; then
        printf '%s\n' "$*"
    else
        logger -t net-watchdog -- "$*"
    fi
}

# log_lines PREFIX: log each line of stdin
log_lines() {
    local line
    while IFS= read -r line; do
        log "$1$line"
    done
}

# --- running commands --------------------------------------------------------

# run_bounded SECS OUTFILE CMD...: run CMD under timeout in the background with
# its output in OUTFILE, and poll until it ends or SECS + 3 s have passed. It
# never blocks on the child: a process stuck in D state is left behind. Returns
# CMD's exit status, or 124 if it is still running.
run_bounded() {
    local secs="$1" out="$2" pid i
    shift 2
    timeout -k 2 "$secs" "$@" < /dev/null > "$out" 2>&1 &
    pid=$!
    for ((i = 0; i < (secs + 3) * 5; i = i + 1)); do
        if ! kill -0 "$pid" 2>/dev/null; then
            wait "$pid"
            return
        fi
        sleep 0.2
    done
    return 124
}

# run_action CMD...: run CMD (bounded by ACTION_TIMEOUT) and log the outcome
# (dry run: log only)
run_action() {
    if [[ "$DRY_RUN" == 1 ]]; then
        log "  DRY RUN, would run: $*"
        return 0
    fi
    local rc
    run_bounded "$ACTION_TIMEOUT" "$OUT_DIR/action" "$@"
    rc=$?
    log_lines "  output: " < "$OUT_DIR/action"
    if [[ $rc -eq 124 || $rc -eq 137 ]]; then
        log "  timed out after ${ACTION_TIMEOUT}s: $*"
    elif [[ $rc -ne 0 ]]; then
        log "  failed (exit $rc): $*"
    else
        log "  done: $*"
    fi
    return "$rc"
}

# snapshot: log nmcli, iw, ip route and brcmf kernel messages. The four commands
# run in parallel; whatever has not finished after SNAPSHOT_WAIT s is reported
# as hung and left behind. iw and ip are skipped while an earlier one is still
# running (stuck), and after a run that was killed.
snapshot() {
    local names=(nmcli iw ip dmesg) labels pids=() n i alive
    labels=("nmcli -t dev" "iw dev $IFACE link" "ip route" "dmesg | grep -i brcmf | tail -20")
    for i in "${!names[@]}"; do
        n="${names[$i]}"
        pids[i]=""
        if [[ "$n" == iw || "$n" == ip ]]; then
            if [[ -n "$PREV_KILLED" ]]; then
                echo "skipped: the previous run was killed" > "$OUT_DIR/snap-$n"
                continue
            fi
            if pgrep -x "$n" > /dev/null 2>&1; then
                echo "skipped: an earlier $n is still running (stuck?)" > "$OUT_DIR/snap-$n"
                continue
            fi
        fi
        case "$n" in
            nmcli) timeout -k 1 5 nmcli -t dev < /dev/null > "$OUT_DIR/snap-$n" 2>&1 & ;;
            iw)    timeout -k 1 5 "$IW" dev "$IFACE" link < /dev/null > "$OUT_DIR/snap-$n" 2>&1 & ;;
            ip)    timeout -k 1 5 ip route < /dev/null > "$OUT_DIR/snap-$n" 2>&1 & ;;
            dmesg) timeout -k 1 5 dmesg < /dev/null > "$OUT_DIR/snap-$n" 2>&1 & ;;
        esac
        pids[i]=$!
    done
    for ((i = 0; i < SNAPSHOT_WAIT * 5; i = i + 1)); do
        alive=0
        for n in "${pids[@]}"; do
            if [[ -n "$n" ]] && kill -0 "$n" 2>/dev/null; then
                alive=1
            fi
        done
        [[ $alive -eq 0 ]] && break
        sleep 0.2
    done
    for i in "${!names[@]}"; do
        n="${names[$i]}"
        log "  snapshot: ${labels[$i]}:"
        if [[ -n "${pids[$i]}" ]] && kill -0 "${pids[$i]}" 2>/dev/null; then
            log "  snapshot:   still running after ${SNAPSHOT_WAIT}s (hung?), left behind"
        elif [[ "$n" == dmesg ]]; then
            grep -i brcmf "$OUT_DIR/snap-$n" | tail -n 20 | log_lines "  snapshot:   "
        else
            log_lines "  snapshot:   " < "$OUT_DIR/snap-$n"
        fi
    done
}

# --- state -------------------------------------------------------------------

has() { [[ -e "$STATE_DIR/$1" ]]; }

put() { printf '%s\n' "${2:-}" > "$STATE_DIR/$1"; }

# get_num NAME: the number stored in NAME, or 0
get_num() {
    local v
    v="$(cat "$STATE_DIR/$1" 2>/dev/null)"
    [[ "$v" =~ ^[0-9]+$ ]] || v=0
    echo "$v"
}

clear_outage() {
    rm -f "${STATE_DIR:?}"/{first_fail,cycle_base,last_step,step1,step2,step3,step4,suppressed,reboot_at,force_done}
}

read_counter() {
    local v
    v="$(cat "$COUNTER_FILE" 2>/dev/null)"
    [[ "$v" =~ ^[0-9]+$ ]] || v=0
    echo "$v"
}

write_counter() {
    if { printf '%s\n' "$1" > "$COUNTER_FILE.tmp"; } 2>/dev/null && mv -f "$COUNTER_FILE.tmp" "$COUNTER_FILE" 2>/dev/null; then
        sync "$COUNTER_FILE" 2>/dev/null
        return 0
    fi
    log "WARNING: could not write $COUNTER_FILE (failed-reboot count $1)"
    return 1
}

uptime_s() {
    local up
    if [[ -n "${NET_WATCHDOG_UPTIME:-}" ]]; then
        up="$NET_WATCHDOG_UPTIME"
    else
        read -r up _ < /proc/uptime
    fi
    echo "${up%.*}"
}

# finish: end the run. Only a run that gets here removes the in-progress marker;
# a run killed by systemd leaves it for the next one to see. (Not an EXIT trap:
# bash runs that on SIGTERM too.)
finish() {
    rm -f "${STATE_DIR:?}/running"
    exit 0
}

# --- check -------------------------------------------------------------------

CHECK_REASON=""
CHECK_DEV="none"    # interface of the default route, for the log

check_network() {
    if [[ -n "$CHECK_CMD" ]]; then
        if run_bounded 20 "$OUT_DIR/check" bash -c "$CHECK_CMD"; then
            return 0
        fi
        CHECK_REASON="check command failed"
        return 1
    fi

    if ! run_bounded 5 "$OUT_DIR/route" ip -4 route show default; then
        CHECK_REASON="ip route failed or hung"
        return 1
    fi
    # The default route with the lowest metric: "<dev> <gateway or ->"
    local dev="" gw=""
    read -r dev gw < <(awk '
        {
            d = ""; g = ""; m = 0
            for (i = 1; i < NF; i++) {
                if ($i == "dev") d = $(i + 1)
                if ($i == "via") g = $(i + 1)
                if ($i == "metric") m = $(i + 1)
            }
            if (d != "" && (bd == "" || m + 0 < bm + 0)) { bd = d; bg = g; bm = m }
        }
        END { if (bd != "") print bd, (bg == "" ? "-" : bg) }' "$OUT_DIR/route")

    if [[ -z "$dev" ]]; then
        CHECK_REASON="no IPv4 default route"
        return 1
    fi
    CHECK_DEV="$dev"
    if [[ -z "$gw" || "$gw" == "-" ]]; then
        CHECK_REASON="default route on $dev has no gateway"
        return 1
    fi
    if ! run_bounded 5 "$OUT_DIR/addr" ip -4 -o addr show dev "$dev" || ! grep -q ' inet ' "$OUT_DIR/addr"; then
        CHECK_REASON="$dev has no IPv4 address"
        return 1
    fi
    if ! run_bounded 10 "$OUT_DIR/ping" ping -q -n -c3 -W2 -I "$dev" "$gw"; then
        CHECK_REASON="no ping reply from $gw on $dev"
        return 1
    fi
    return 0
}

# --- SDIO host ---------------------------------------------------------------

# The platform device above wlan0 with a driver: the SDIO host
# (fe300000.mmcnr bound to mmc-bcm2835 on the Pi 4). Prints "<host> <driver dir>".
find_sdio_host() {
    local dir
    dir="$(readlink -e "$SYSFS/class/net/$IFACE/device" 2>/dev/null)" || return 1
    while [[ -n "$dir" && "$dir" != "/" && "$dir" != "$SYSFS" && "$dir" != "$SYSFS/devices" ]]; do
        if [[ -e "$dir/driver" && "$(readlink -f "$dir/subsystem" 2>/dev/null)" == "$SYSFS/bus/platform" ]]; then
            # Only an SD/SDIO host controller. A USB dongle's first platform
            # device is the PCIe/USB controller; unbinding that kills all USB.
            case "$(basename "$(readlink -f "$dir/driver")")" in
                mmc-bcm2835 | sdhci* | bcm2835-sdhost) ;;
                *) return 1 ;;
            esac
            echo "$(basename "$dir") $(readlink -f "$dir/driver")"
            return 0
        fi
        dir="$(dirname "$dir")"
    done
    return 1
}

# Remember the SDIO host while wlan0 exists, for when it has vanished.
# Writes only when it changed.
remember_sdio_host() {
    local found
    found="$(find_sdio_host)" || return 0
    if [[ "$found" != "$(cat "$SDIO_FILE" 2>/dev/null)" ]]; then
        { printf '%s\n' "$found" > "$SDIO_FILE"; } 2>/dev/null
    fi
}

# Prints "<host> <driver dir> <source>": from wlan0, else the saved one, else
# the Pi 4 default if its driver exists
pick_sdio_host() {
    local found host="" driver=""
    if found="$(find_sdio_host)"; then
        echo "$found found"
        return 0
    fi
    if [[ -r "$SDIO_FILE" ]]; then
        read -r host driver < "$SDIO_FILE"
    fi
    if [[ -n "$host" && -d "$driver" ]]; then
        echo "$host $driver saved"
        return 0
    fi
    if [[ -d "$SYSFS/$DEFAULT_SDIO_DRIVER" ]]; then
        echo "$DEFAULT_SDIO_HOST $SYSFS/$DEFAULT_SDIO_DRIVER default"
        return 0
    fi
    return 1
}

# --- steps -------------------------------------------------------------------

# start_step N TEXT: mark step N done (before acting, so a step that hangs or
# gets killed is not retried by the next run), log it and a snapshot
start_step() {
    put "step$1" "$now"
    put last_step "$1 ($2)"
    log "step $1 after $elapsed s offline (default route dev: $CHECK_DEV): $2"
    snapshot
}

# The connection to bring up: wlan0's current one, else the first Wi-Fi one
wifi_uuid() {
    local name=""
    if run_bounded 5 "$OUT_DIR/conn" nmcli -g GENERAL.CONNECTION device show "$IFACE"; then
        name="$(head -n 1 "$OUT_DIR/conn")"
    fi
    if [[ -n "$name" ]] && run_bounded 5 "$OUT_DIR/conn" nmcli -g connection.uuid connection show id "$name"; then
        head -n 1 "$OUT_DIR/conn"
        return 0
    fi
    if run_bounded 5 "$OUT_DIR/conn" nmcli -t -f UUID,TYPE connection show; then
        awk -F: '$2 == "802-11-wireless" { print $1; exit }' "$OUT_DIR/conn"
    fi
}

step_reconnect() {
    start_step 1 "reconnect $IFACE"
    local uuid
    uuid="$(wifi_uuid)"
    if [[ -n "$uuid" ]]; then
        run_action nmcli --wait 25 connection up "$uuid" ifname "$IFACE"
    else
        log "  no Wi-Fi connection found; trying nmcli device connect"
        run_action nmcli --wait 25 device connect "$IFACE"
    fi
}

step_restart_nm() {
    start_step 2 "restart NetworkManager"
    run_action systemctl restart NetworkManager
}

step_rebind_sdio() {
    start_step 3 "rebind the SDIO host of $IFACE"
    local host="" driver="" source=""
    read -r host driver source < <(pick_sdio_host)
    if [[ -z "$host" || -z "$driver" ]]; then
        log "  skipped: no SDIO host found for $IFACE under $SYSFS"
        return 0
    fi
    log "  SDIO host $host, driver $driver ($source)"
    # Detached: unbind can hang in D state when the chip is wedged. --collect
    # frees the unit name even if it fails, so the next outage can use it again.
    # A host that is not bound (an earlier bind failed) only gets the bind.
    # $1 and $2 are expanded by the inner sh, hence single quotes.
    # shellcheck disable=SC2016
    run_action systemd-run --unit=net-watchdog-rebind --collect --quiet \
        timeout -k 10 60 sh -c 'if [ -e "$2/$1" ]; then echo "$1" > "$2/unbind"; sleep 3; fi; echo "$1" > "$2/bind"' \
        sh "$host" "$driver"
}

# The reboot comes first; the log and snapshot are best effort after it, so
# nothing that hangs can stand between the decision and the reboot.
step_reboot() {
    local count="$1"
    put step4 "$now"
    put last_step "4 (reboot)"
    put reboot_at "$now"
    write_counter "$((count + 1))"
    log "step 4 after $elapsed s offline (default route dev: $CHECK_DEV): reboot (failed-reboot count $count -> $((count + 1)))"
    run_action systemctl reboot --no-block
    snapshot
}

# --- main --------------------------------------------------------------------

if ! mkdir -p "$STATE_DIR" "$OUT_DIR" "$PERSIST_DIR"; then
    log "cannot create $STATE_DIR or $PERSIST_DIR"
    exit 1
fi

# No lock file: the timer never overlaps runs, and a lock held by a child stuck
# in D state would stop the watchdog for good. Instead, a marker shows whether
# the previous run finished.
PREV_KILLED=""
if has running; then
    PREV_KILLED=1
    log "the previous run did not finish (killed after a hang?); snapshots leave out iw and ip this run"
fi
put running "$$"

now="$(uptime_s)"

if check_network; then
    remember_sdio_host
    if has first_fail; then
        log "recovered after $((now - $(get_num first_fail))) s, last step: $(cat "$STATE_DIR/last_step" 2>/dev/null || echo none)"
        clear_outage
    fi
    count="$(read_counter)"
    if [[ $count -gt 0 ]]; then
        log "network up; failed-reboot count reset (was $count)"
        write_counter 0
    fi
    finish
fi

remember_sdio_host

if ! has first_fail; then
    put first_fail "$now"
    put cycle_base "$now"
    put last_step none
    log "outage started (default route dev: $CHECK_DEV): $CHECK_REASON"
fi

first_fail="$(get_num first_fail)"
cycle_base="$(get_num cycle_base)"
elapsed=$((now - first_fail))
in_cycle=$((now - cycle_base))
count="$(read_counter)"

# A reboot was requested: wait for it, and force it if it doesn't happen
if has reboot_at; then
    since=$((now - $(get_num reboot_at)))
    if [[ $since -ge $FORCE_AFTER ]] && ! has force_done; then
        put force_done "$now"
        log "still up $since s after the reboot request; forcing it"
        run_action systemctl reboot --force
    fi
    finish
fi

reboot_block=""
if [[ $now -lt $MIN_UPTIME ]]; then
    reboot_block="uptime $now s is under $MIN_UPTIME s"
elif [[ $count -ge $MAX_FAILED_REBOOTS && $now -lt $BACKOFF_UPTIME ]]; then
    reboot_block="$count reboots in a row did not help; next one at uptime $BACKOFF_UPTIME s"
fi

if ! has step1 && [[ $in_cycle -ge $STEP1_AFTER ]]; then
    step_reconnect
elif ! has step2 && [[ $in_cycle -ge $STEP2_AFTER ]]; then
    step_restart_nm
elif ! has step3 && [[ $in_cycle -ge $STEP3_AFTER ]]; then
    step_rebind_sdio
elif [[ $elapsed -ge $REBOOT_AFTER ]]; then
    if [[ -z "$reboot_block" ]]; then
        step_reboot "$count"
    else
        # Once per outage
        if ! has suppressed; then
            put suppressed "$now"
            log "reboot suppressed: $reboot_block; repeating steps 1-3 every $((REPEAT_EVERY / 60)) min"
        fi
        if [[ $in_cycle -ge $((STEP1_AFTER + REPEAT_EVERY)) ]]; then
            # New cycle: step 1 now, steps 2 and 3 at the usual spacing after it
            put cycle_base "$((now - STEP1_AFTER))"
            rm -f "${STATE_DIR:?}"/{step1,step2,step3}
            in_cycle=$STEP1_AFTER
            step_reconnect
        fi
    fi
fi

finish
