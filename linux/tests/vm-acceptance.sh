#!/bin/bash
# BeeZilla Linux server — acceptance test on a real machine (VM or throwaway server).
#
# Runs as root on a fresh Linux host with systemd. Installs the package handed to it,
# then checks what a person would do: the service comes up, the setup link works,
# the owner signs in, Talk loads through the gateway with the local owner, a key can be
# saved through the bridge, data survives a restart, SELinux logged no denials, and
# removal keeps the data.
#
#   sudo bash vm-acceptance.sh /path/to/beezilla-<v>.<arch>.rpm|.deb|.tar.gz
#
# Prints PASS/FAIL lines and exits non-zero on any failure. Never run it on a server
# that already holds real BeeZilla data: it removes the package at the end.
set -u
PKG=${1:?package path}
PORT=${BZ_TEST_PORT:-7331}
SCHEME=${BZ_TEST_SCHEME:-https}
BASE="$SCHEME://127.0.0.1:$PORT"
JAR=$(mktemp)
fails=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails+1)); }
check() { local name=$1; shift; if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi; }
curlk() { curl -sk --max-time 20 -b "$JAR" -c "$JAR" "$@"; }
origin_post() { curlk -X POST -H "Origin: $BASE" "$@"; }

[ "$(id -u)" = 0 ] || { echo "run as root"; exit 2; }
. /etc/os-release
echo "== $PRETTY_NAME ($(uname -m)), systemd $(systemctl --version | head -1 | awk '{print $2}'), SELinux $(getenforce 2>/dev/null || echo none)"
start_ts=$(date '+%m/%d/%Y %H:%M:%S')

# ── install ─────────────────────────────────────────────────────────────────
case "$PKG" in
  *.rpm) if command -v dnf >/dev/null; then dnf install -y "$PKG" >/tmp/bz-install.log 2>&1; else yum install -y "$PKG" >/tmp/bz-install.log 2>&1; fi ;;
  *.deb) DEBIAN_FRONTEND=noninteractive apt-get install -y "$PKG" >/tmp/bz-install.log 2>&1 ;;
  *.tar.gz) d=$(mktemp -d); tar -xzf "$PKG" -C "$d"; (cd "$d"/beezilla-* && sh ./install.sh --from-dir . --yes) >/tmp/bz-install.log 2>&1 ;;
  *) echo "unknown package type"; exit 2 ;;
esac
check "package installs" test -x /opt/beezilla/bin/beezilla-gateway
check "service user exists" id beezilla
check "service enabled" systemctl is-enabled beezilla
for i in $(seq 1 90); do curl -sk --max-time 2 "$BASE/_bz/health" | grep -q '"ok"' && break; sleep 1; done
check "health answers over HTTPS" sh -c "curl -sk '$BASE/_bz/health' | grep -q ok"
check "setup page is public" sh -c "curl -sk -o /dev/null -w '%{http_code}' '$BASE/_bz/setup' | grep -q 200"
check "Talk needs sign-in" sh -c "curl -sk -o /dev/null -w '%{http_code}' -H 'Accept: text/html' '$BASE/buzzy/talk' | grep -qE '30[23]'"
check "APIs need sign-in" sh -c "curl -sk -o /dev/null -w '%{http_code}' '$BASE/api/auth/get-session' | grep -q 401"

# ── setup ───────────────────────────────────────────────────────────────────
CODE=$(beezilla setup --json 2>/dev/null | sed -nE 's/.*"code" *: *"([A-Z0-9-]+)".*/\1/p' | head -1)
[ -n "$CODE" ] || CODE=$(sed -n '1p' /var/lib/beezilla/gateway/setup-code.txt 2>/dev/null)
check "setup code available to root" test -n "$CODE"
check "setup link carries the code in the fragment" sh -c "beezilla setup 2>/dev/null | grep -q '#code='"
check "short password refused" sh -c "curl -sk -X POST -H 'Origin: $BASE' --data-urlencode 'code=$CODE' --data-urlencode 'password=short' '$BASE/_bz/setup' | grep -qi '15 characters'"
PW='purple bees build tall hives at dawn'
origin_post -o /dev/null --data-urlencode "code=$CODE" --data-urlencode "password=$PW" "$BASE/_bz/setup"
check "setup gives a session cookie" grep -q bz_session "$JAR"
check "Talk loads with the bridge injected" sh -c "curl -sk -b '$JAR' '$BASE/buzzy/talk' | grep -q 'id=\"chatInput\"' && curl -sk -b '$JAR' '$BASE/buzzy/talk' | grep -q '/_bz/bridge.js'"
check "the session is the local owner" sh -c "curl -sk -b '$JAR' '$BASE/api/auth/get-session' | grep -q local_owner"
check "capabilities answer" sh -c "curl -sk -b '$JAR' -o /dev/null -w '%{http_code}' '$BASE/api/buzzy/capabilities' | grep -q 200"
check "cross-site POST refused" sh -c "curl -sk -b '$JAR' -X POST -H 'Origin: https://evil.example' -o /dev/null -w '%{http_code}' '$BASE/_bz/bridge/settings/get' | grep -q 403"
check "setup closed after the owner exists" sh -c "curl -sk -o /dev/null -w '%{http_code}' '$BASE/_bz/setup' | grep -qE '404|30[23]'"

# ── a key through the bridge, as Settings saves it ──────────────────────────
origin_post -H 'content-type: application/json' -o /tmp/bz-save.json \
  --data '{"provider":"byok","key":"sk-test-0000000000000000000000","baseUrl":"https://example.invalid/v1","model":"test-model"}' \
  "$BASE/_bz/bridge/settings/saveInference"
check "key saved through the bridge" grep -q '"ok":true' /tmp/bz-save.json
for i in $(seq 1 60); do curl -sk -b "$JAR" "$BASE/api/buzzy/capabilities" | grep -q '"id":"chat","label":"[^"]*","ok":true' && break; sleep 1; done
check "chat reports a provider after the save" sh -c "curl -sk -b '$JAR' '$BASE/api/buzzy/capabilities' | grep -q '\"id\":\"chat\",\"label\":\"[^\"]*\",\"ok\":true'"
check "the key is stored encrypted" sh -c "grep -q '\"encrypted\": *true' /var/lib/beezilla/data/inference.json && ! grep -q sk-test-0000 /var/lib/beezilla/data/inference.json"

# ── restart keeps everything ────────────────────────────────────────────────
systemctl restart beezilla
for i in $(seq 1 90); do curl -sk --max-time 2 "$BASE/_bz/health" | grep -q '"ok"' && break; sleep 1; done
check "session survives a restart" sh -c "curl -sk -b '$JAR' '$BASE/api/auth/get-session' | grep -q local_owner"
check "wrong password refused" sh -c "curl -sk -X POST -H 'Origin: $BASE' --data-urlencode 'password=not the right password at all' -o /dev/null -w '%{http_code}' '$BASE/_bz/login' | grep -qvE '30[23]'"
check "doctor runs" beezilla doctor
check "status runs" beezilla status

# ── SELinux and logs ────────────────────────────────────────────────────────
if command -v ausearch >/dev/null && [ "$(getenforce 2>/dev/null)" = Enforcing ]; then
  if ausearch -m avc -ts "$start_ts" 2>/dev/null | grep -qiE 'beezilla|node'; then
    fail "no SELinux denials"; ausearch -m avc -ts "$start_ts" 2>/dev/null | grep -iE 'beezilla|node' | tail -5
  else pass "no SELinux denials"; fi
fi
# The first-run block prints the setup code to the root-only journal by design (it is
# single use and dead once the owner exists); an API key must never appear there.
check "no API key in the journal" sh -c "! journalctl -u beezilla --no-pager | grep -q 'sk-test-0000'"

# ── removal keeps data ──────────────────────────────────────────────────────
case "$PKG" in
  *.rpm) dnf remove -y beezilla >/dev/null 2>&1 || yum remove -y beezilla >/dev/null 2>&1 ;;
  *.deb) apt-get remove -y beezilla >/dev/null 2>&1 ;;
  *.tar.gz) systemctl disable --now beezilla >/dev/null 2>&1; rm -rf /opt/beezilla /usr/bin/beezilla /etc/systemd/system/beezilla.service /usr/lib/systemd/system/beezilla.service; systemctl daemon-reload ;;
esac
check "package removed" sh -c "! test -e /opt/beezilla"
check "data kept after removal" test -e /var/lib/beezilla/data
rm -f "$JAR"
echo "== $((fails)) failed"
exit $(( fails > 0 ))
