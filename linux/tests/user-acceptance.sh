#!/bin/bash
# BeeZilla for Linux: acceptance run WITHOUT root, for a server you cannot (or do not want to) install on.
#
# It unpacks the release tarball into a private folder, runs the packaged gateway on two
# loopback-only ports, checks what a person would do (first setup, sign-in, Talk, saving a key,
# restart), measures start-up time and memory, stops it and deletes everything it made.
# No install, no service, no firewall change, nothing listens on the network.
#
#   bash user-acceptance.sh /path/to/beezilla-<version>-linux-<arch>.tar.gz [workdir]
#
# What it does NOT cover (use vm-acceptance.sh on a disposable machine for these): the .rpm/.deb
# install and removal, the systemd unit, SELinux, the firewall, a reboot, real certificates.
#
# Safe on a busy shared server: refuses to start when disk or memory is tight, runs at the lowest
# CPU priority, a watchdog stops everything if free memory drops too low or the run takes too long,
# and a trap deletes the folder on any exit.
#
# Environment (all optional):
#   BZ_TEST_PORT / BZ_TEST_RUNTIME_PORT   loopback ports (27331 / 27431)
#   BZ_TEST_MIN_DISK_MB / BZ_TEST_MIN_MEM_MB   refuse to start below these (3000 / 1500)
#   BZ_TEST_STOP_MEM_MB / BZ_TEST_MAX_SECONDS  watchdog limits (700 / 900)
#   BZ_TEST_CONNECT=1   also start the account "device code" flow against the real account service
#                       (BZ_CLOUD_URL if set, else beezilla.net). It is never approved: the code is
#                       not printed and runs out by itself after ten minutes.
set -u
TARBALL=${1:?usage: user-acceptance.sh /path/to/beezilla-<version>-linux-<arch>.tar.gz [workdir]}
WORK=${2:-$HOME/bz-linux-test}
GPORT=${BZ_TEST_PORT:-27331}
RPORT=${BZ_TEST_RUNTIME_PORT:-27431}
MIN_DISK_MB=${BZ_TEST_MIN_DISK_MB:-3000}
MIN_MEM_MB=${BZ_TEST_MIN_MEM_MB:-1500}
STOP_MEM_MB=${BZ_TEST_STOP_MEM_MB:-700}
MAX_SECONDS=${BZ_TEST_MAX_SECONDS:-900}
BASE=https://127.0.0.1:$GPORT
T0=$(date +%s)
fails=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails+1)); }
note() { printf 'INFO  %s\n' "$*"; }
check() { local n=$1; shift; if "$@" >/dev/null 2>&1; then pass "$n"; else fail "$n"; fi; }
avail_mb() { awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo; }
free_kb() { df -Pk "$HOME" | awk 'NR==2{print $4}'; }

# ── guards ──────────────────────────────────────────────────────────────────
[ "$(id -u)" != 0 ] || { echo "run as a normal user, not root"; exit 2; }
for c in curl openssl ss awk tar pkill ldd; do command -v "$c" >/dev/null 2>&1 || { echo "needs $c"; exit 2; }; done
[ -f "$TARBALL" ] || { echo "no such file: $TARBALL"; exit 2; }
[ ! -e "$WORK" ] || { echo "$WORK already exists; remove it first"; exit 2; }
FREE0=$(free_kb)
[ "$FREE0" -ge $((MIN_DISK_MB * 1024)) ] || { echo "only $((FREE0/1024)) MB free on disk; need $MIN_DISK_MB"; exit 2; }
[ "$(avail_mb)" -ge "$MIN_MEM_MB" ] || { echo "only $(avail_mb) MB of memory available; need $MIN_MEM_MB"; exit 2; }
for p in $GPORT $RPORT; do ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ":$p\$" && { echo "port $p is in use"; exit 2; }; done

# Lowest CPU priority, and the lowest disk priority where the kernel honours it.
LOW="nice -n 19"
command -v ionice >/dev/null 2>&1 && LOW="ionice -c 2 -n 7 nice -n 19"

JAR=$WORK/jar.txt
stop_all() {
  # Only processes that run our own copy of Node (their command line starts with its path).
  pkill -TERM -f "^$WORK/beezilla-[^ ]*/opt/beezilla/node/bin/node" 2>/dev/null; sleep 3
  pkill -KILL -f "^$WORK/beezilla-[^ ]*/opt/beezilla/node/bin/node" 2>/dev/null; return 0
}
cleanup() {
  stop_all
  [ -n "${WATCH:-}" ] && kill "$WATCH" 2>/dev/null
  rm -rf "$WORK"
  note "removed $WORK; disk free before $((FREE0/1024)) MB, after $(( $(free_kb)/1024 )) MB"
}
trap cleanup EXIT
trap 'echo "interrupted"; exit 130' INT TERM HUP

echo "== $(. /etc/os-release; echo "$PRETTY_NAME") · kernel $(uname -r) · $(uname -m) · $(nproc) CPUs · SELinux $(getenforce 2>/dev/null || echo none) · glibc $(ldd --version 2>/dev/null | head -1 | awk '{print $NF}')"
note "before: load $(cut -d' ' -f1-3 /proc/loadavg), memory available $(avail_mb) MB, disk free $((FREE0/1024)) MB"

# ── unpack ──────────────────────────────────────────────────────────────────
mkdir -p "$WORK/state" "$WORK/etc" "$WORK/home" "$WORK/tmp" && chmod 700 "$WORK" "$WORK/state"
$LOW tar -xzf "$TARBALL" -C "$WORK" 2>"$WORK/tar.err"
TOP=$(echo "$WORK"/beezilla-*); OPT=$TOP/opt/beezilla; NODE=$OPT/node/bin/node
check "tarball unpacks with no warnings" test ! -s "$WORK/tar.err"
check "launcher link points inside the tree" sh -c "[ \"\$(readlink '$TOP/usr/bin/beezilla')\" = ../../opt/beezilla/bin/beezilla ]"
check "bundled Node starts on this system" "$NODE" -v
note "bundled $("$NODE" -v 2>&1), unpacked size $(du -sm "$TOP" | cut -f1) MB, version $(cat "$OPT/VERSION"), build $(tr -d '\n ' < "$OPT/BUILD.json" | cut -c1-160)"
check "no missing shared libraries" sh -c "! ldd '$NODE' 2>&1 | grep -q 'not found'"
openssl rand -hex 32 > "$WORK/etc/secret.key"; chmod 600 "$WORK/etc/secret.key"

# ── watchdog ────────────────────────────────────────────────────────────────
( while sleep 5; do
    a=$(avail_mb)
    if [ "$a" -lt "$STOP_MEM_MB" ]; then echo "WATCHDOG: only $a MB left, stopping" >> "$WORK/watchdog.log"; stop_all; fi
    if [ $(( $(date +%s) - T0 )) -gt "$MAX_SECONDS" ]; then echo "WATCHDOG: $MAX_SECONDS seconds, stopping" >> "$WORK/watchdog.log"; stop_all; fi
  done ) &
WATCH=$!

# ── run ─────────────────────────────────────────────────────────────────────
# umask 077 mirrors the systemd unit's UMask=0077; env -i keeps the caller's environment out.
start_gateway() {
  ( umask 077; cd "$WORK" && exec env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$WORK/home" TMPDIR="$WORK/tmp" LANG=C.UTF-8 \
      NODE_ENV=production BZ_STATE_DIR="$WORK/state" BZ_SECRET_KEY_FILE="$WORK/etc/secret.key" \
      BZ_LISTEN="127.0.0.1:$GPORT" BZ_TLS=self-signed BZ_RUNTIME_PORT=$RPORT \
      ${BZ_CLOUD_URL:+"BZ_CLOUD_URL=$BZ_CLOUD_URL"} \
      $LOW "$NODE" "$OPT/app/linux/gateway.mjs" ) >> "$WORK/gateway.log" 2>&1 &
  GPID=$!
}
wait_health() {  # prints seconds to answer; non-zero if it never did
  local t=$(date +%s.%N) i
  for i in $(seq 1 240); do
    if curl -sk --max-time 2 "$BASE/_bz/health" 2>/dev/null | grep -q '"ok":true'; then
      awk -v a="$(date +%s.%N)" -v b="$t" 'BEGIN{printf "%.1f", a-b}'; return 0
    fi
    kill -0 "$GPID" 2>/dev/null || return 1
    sleep 1
  done
  return 1
}
curlk() { curl -sk --max-time 30 -b "$JAR" -c "$JAR" "$@"; }
origin_post() { curlk -X POST -H "Origin: $BASE" "$@"; }
rss_mb() { ps -eo rss=,args= | awk -v n="$NODE" '{ r=$1; $1=""; sub(/^ +/,""); if (index($0,n)==1) s+=r } END{printf "%d", s/1024}'; }
procs() { ps -eo pid=,args= | awk -v n="$NODE" '{ $1=""; sub(/^ +/,""); if (index($0,n)==1) c++ } END{print c+0}'; }

start_gateway
if S1=$(wait_health); then pass "health answers over HTTPS ($S1 s after start)"; else fail "health never answered"; tail -30 "$WORK/gateway.log"; exit 1; fi
note "running: $(procs) processes, $(rss_mb) MB resident, load $(cut -d' ' -f1-3 /proc/loadavg)"
check "setup page is public" sh -c "curl -sk -o /dev/null -w '%{http_code}' '$BASE/_bz/setup' | grep -q 200"
check "Talk needs sign-in" sh -c "curl -sk -o /dev/null -w '%{http_code}' -H 'Accept: text/html' '$BASE/buzzy/talk' | grep -qE '30[23]'"
check "APIs need sign-in" sh -c "curl -sk -o /dev/null -w '%{http_code}' '$BASE/api/auth/get-session' | grep -q 401"
PUBIP=$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)
echo | openssl s_client -connect "127.0.0.1:$GPORT" -servername x 2>/dev/null | openssl x509 -noout -text > "$WORK/cert.txt" 2>/dev/null
if [ -n "$PUBIP" ]; then
  check "certificate names the server's public address ($PUBIP)" grep -q "IP Address:$PUBIP" "$WORK/cert.txt"
else
  note "no global IPv4 address on this host; skipping the certificate-address check"
fi
note "certificate names: $(grep -A1 'Alternative Name' "$WORK/cert.txt" | tail -1 | sed 's/^ *//')"

# ── owner setup ─────────────────────────────────────────────────────────────
CODE=$(sed -n '1p' "$WORK/state/gateway/setup-code.txt" 2>/dev/null)
check "setup code was written (owner-only file)" sh -c "[ -n '$CODE' ] && [ \"\$(stat -c %a '$WORK/state/gateway/setup-code.txt')\" = 600 ]"
check "short password refused" sh -c "curl -sk -X POST -H 'Origin: $BASE' --data-urlencode 'code=$CODE' --data-urlencode 'password=short' '$BASE/_bz/setup' | grep -qi '15 characters'"
PW='purple bees build tall hives at dawn'
origin_post -o /dev/null --data-urlencode "code=$CODE" --data-urlencode "password=$PW" "$BASE/_bz/setup"
check "setup gives a session cookie" grep -q bz_session "$JAR"
# One request, with its status, size and time kept: the first Talk page is the slowest thing a
# new owner waits for, and a miss here needs the evidence, not just a FAIL.
talk_try() { curl -sk --max-time 60 -b "$JAR" -D "$WORK/talk.hdr" -o "$WORK/talk.html" -w '%{http_code} %{size_download} bytes %{time_total}s' "$BASE/buzzy/talk" 2>&1; }
talk_ok() { grep -q 'id="chatInput"' "$WORK/talk.html" && grep -q '/_bz/bridge.js' "$WORK/talk.html"; }
M1=$(talk_try)
if talk_ok; then pass "Talk loads with the bridge injected (first request: $M1)"
else
  fail "Talk loads with the bridge injected (first request: $M1)"
  echo "   headers: $(tr -d '\r' < "$WORK/talk.hdr" | head -12 | tr '\n' '|')"
  echo "   first bytes: $(head -c 300 "$WORK/talk.html" | tr '\n' ' ')"
  sleep 5; M2=$(talk_try)
  if talk_ok; then note "a second request 5 s later worked ($M2)"; else note "a second request 5 s later also failed ($M2): $(head -c 300 "$WORK/talk.html" | tr '\n' ' ')"; fi
  tail -25 "$WORK/gateway.log" | sed 's/^/   log: /'
fi
check "the session is the local owner" sh -c "curl -sk -b '$JAR' '$BASE/api/auth/get-session' | grep -q local_owner"
check "capabilities answer" sh -c "curl -sk -b '$JAR' -o /dev/null -w '%{http_code}' '$BASE/api/buzzy/capabilities' | grep -q 200"
check "cross-site POST refused" sh -c "curl -sk -b '$JAR' -X POST -H 'Origin: https://evil.example' -o /dev/null -w '%{http_code}' '$BASE/_bz/bridge/settings/get' | grep -q 403"
check "setup closed after the owner exists" sh -c "curl -sk -o /dev/null -w '%{http_code}' '$BASE/_bz/setup' | grep -qE '404|30[23]'"

# ── asking the real account service for a connect code (needs nobody signed in) ──────────
# BZ_TEST_CONNECT=1 only. It starts the same device-code flow "Connect BeeZilla account" starts,
# and never approves it. A second request after 20 s returns the same code only while the
# gateway's polling of the service is still getting "authorization pending".
if [ "${BZ_TEST_CONNECT:-0}" = 1 ]; then
  t=$(date +%s.%N)
  origin_post -H 'content-type: application/json' --data null -o "$WORK/connect1.json" "$BASE/_bz/bridge/account/signin"
  dt=$(awk -v a="$(date +%s.%N)" -v b="$t" 'BEGIN{printf "%.1f", a-b}')
  check "the account service hands this server a device code ($dt s)" grep -q '"ok":true' "$WORK/connect1.json"
  C1=$(sed -n 's/.*"userCode":"\([^"]*\)".*/\1/p' "$WORK/connect1.json")
  URI=$(sed -n 's/.*"verificationUri":"\([^"]*\)".*/\1/p' "$WORK/connect1.json")
  EXP=$(sed -n 's/.*"expiresAt":"\([^"]*\)".*/\1/p' "$WORK/connect1.json")
  note "approval page $URI · code shape $(echo "$C1" | sed 's/[A-Za-z0-9]/X/g') · expires in $(( $(date -d "$EXP" +%s 2>/dev/null || echo 0) - $(date +%s) )) s"
  check "the approval page is on HTTPS" sh -c "echo '$URI' | grep -q '^https://'"
  check "the code has the expected shape" sh -c "echo '$C1' | grep -qE '^[A-Za-z0-9-]{6,12}\$'"
  sleep 20
  origin_post -H 'content-type: application/json' --data null -o "$WORK/connect2.json" "$BASE/_bz/bridge/account/signin"
  C2=$(sed -n 's/.*"userCode":"\([^"]*\)".*/\1/p' "$WORK/connect2.json")
  check "after 20 s of polling the service, the same code is still waiting" test -n "$C1" -a "$C1" = "$C2"
  check "no connect error in the log" sh -c "! grep -qiE 'device sign-in|could not finish|account service' '$WORK/gateway.log'"
fi

# ── a key, as Settings saves it ─────────────────────────────────────────────
origin_post -H 'content-type: application/json' -o "$WORK/save.json" \
  --data '{"provider":"byok","key":"sk-test-0000000000000000000000","baseUrl":"https://example.invalid/v1","model":"test-model"}' \
  "$BASE/_bz/bridge/settings/saveInference"
check "key saved through the bridge" grep -q '"ok":true' "$WORK/save.json"
for i in $(seq 1 90); do curl -sk -b "$JAR" "$BASE/api/buzzy/capabilities" | grep -q '"id":"chat","label":"[^"]*","ok":true' && break; sleep 1; done
check "chat reports a provider after the save" sh -c "curl -sk -b '$JAR' '$BASE/api/buzzy/capabilities' | grep -q '\"id\":\"chat\",\"label\":\"[^\"]*\",\"ok\":true'"
check "the key is stored encrypted" sh -c "grep -q '\"encrypted\": *true' '$WORK/state/data/inference.json' && ! grep -q sk-test-0000 '$WORK/state/data/inference.json'"
note "after setup and a key: $(procs) processes, $(rss_mb) MB resident, load $(cut -d' ' -f1-3 /proc/loadavg)"

# ── stop cleanly, start again ───────────────────────────────────────────────
kill -TERM "$GPID"
for i in $(seq 1 60); do kill -0 "$GPID" 2>/dev/null || break; sleep 1; done
check "stops by itself on SIGTERM" sh -c "! kill -0 $GPID 2>/dev/null"
sleep 1
check "nothing of ours left running" test "$(procs)" = 0
check "both ports released" sh -c "! ss -ltn | awk '{print \$4}' | grep -qE ':($GPORT|$RPORT)\$'"
start_gateway
if S2=$(wait_health); then pass "starts again ($S2 s)"; else fail "second start never answered"; tail -30 "$WORK/gateway.log"; fi
check "session survives the restart" sh -c "curl -sk -b '$JAR' '$BASE/api/auth/get-session' | grep -q local_owner"
check "wrong password refused" sh -c "curl -sk -X POST -H 'Origin: $BASE' --data-urlencode 'password=not the right password at all' -o /dev/null -w '%{http_code}' '$BASE/_bz/login' | grep -qvE '30[23]'"
check "saved key still readable after the restart" sh -c "curl -sk -b '$JAR' -X POST -H 'Origin: $BASE' -H 'content-type: application/json' --data null '$BASE/_bz/bridge/settings/get' | grep -q '0000 (30 chars)'"
check "no API key and no password in the log" sh -c "! grep -qE 'sk-test-0000|purple bees' '$WORK/gateway.log'"
check "watchdog never fired" test ! -e "$WORK/watchdog.log"

echo "== $fails failed · $(( $(date +%s) - T0 )) s"
note "after: load $(cut -d' ' -f1-3 /proc/loadavg), memory available $(avail_mb) MB"
exit $(( fails > 0 ))
