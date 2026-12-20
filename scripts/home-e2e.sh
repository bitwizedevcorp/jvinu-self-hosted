#!/usr/bin/env bash
# End-to-end check of jvinu Home (docker compose --profile home) and of plain
# `docker compose up`, on this machine's architecture. Run from the repository root with a
# jvinu image already built:
#
#   docker build -t jvinu:e2e . && JVINU_IMAGE=jvinu JVINU_VERSION=e2e scripts/home-e2e.sh
#
# Needs Docker Compose 2.24+, curl and jq; uses ports 80, 443 and 3000. Other ports: set
# JVINU_HTTP_PORT and JVINU_HTTPS_PORT (where Caddy is published) and E2E_HTTP_PORT and
# E2E_HTTPS_PORT (where this script looks) to the same, and JVINU_PORT. It
# removes its own containers and volumes at the end (projects jvinu-home-e2e, jvinu-plain-e2e).
#
#   1. no domain: plain http on port 80, first-boot storage, setup, upload, the warning
#   2. recreated: nothing changes, files and keys persist, nothing is bootstrapped again
#   3. JVINU_DOMAIN=localhost: HTTPS (Caddy's local CA), security headers, no warning
#   4. throughout: jvinu's port 3000 and Garage are unreachable; no secret in any log
#   5. without the profile: jvinu alone on port 3000, as before
set -euo pipefail

: "${JVINU_IMAGE:?build an image and set JVINU_IMAGE and JVINU_VERSION}"
: "${JVINU_VERSION:?}"
export JVINU_IMAGE JVINU_VERSION
# No .env: jvinu Home must start with nothing configured.
export JVINU_ENV_FILE="$PWD/.e2e-no-env-file"
rm -f "$JVINU_ENV_FILE"

HTTP_PORT=${E2E_HTTP_PORT:-80}
HTTPS_PORT=${E2E_HTTPS_PORT:-443}
APP_PORT=${JVINU_PORT:-3000}
PROJECT=jvinu-home-e2e
home() { docker compose -p "$PROJECT" --profile home "$@"; }
work=$(mktemp -d)
jar="$work/cookies"
# The admin password for this run's throwaway server: random each time, never in the code.
PASSWORD="e2e-$(head -c 24 /dev/urandom | base64 | tr -d '\n/+=')"

pass() { echo "  ok: $*"; }
die() {
  echo "FAILED: $*" >&2
  home logs --no-color > "$work/logs.txt" 2>&1 || true
  tail -n 80 "$work/logs.txt" >&2 || true
  exit 1
}
cleanup() {
  home down -v --remove-orphans > /dev/null 2>&1 || true
  docker compose -p jvinu-plain-e2e down -v --remove-orphans > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

# Waits until every running service of the project that has a healthcheck is healthy.
wait_healthy() {
  for _ in $(seq 1 90); do
    states=$(home ps --format json | jq -rs 'flatten | map(select(.Health != "")) | map(.Service + "=" + .Health) | join(" ")')
    if [[ -n "$states" ]] && ! grep -qv '=healthy' <<< "$(tr ' ' '\n' <<< "$states")"; then
      pass "healthy: $states"
      return 0
    fi
    sleep 2
  done
  die "not healthy in time: $states"
}

# BASE is where Caddy serves; ORIGIN the browser origin sent with writes.
api() {
  local method=$1 route=$2
  shift 2
  curl -sk -b "$jar" -c "$jar" -X "$method" -H "Origin: $BASE" "$@" "$BASE$route"
}

connection_id() { api GET /api/connections | jq -r --arg n "$1" '.connections[] | select(.name == $n) | .id'; }

unreachable_checks() {
  # Published by compose, but jvinu listens on 3001 on a jvinu Home: nothing answers.
  if curl -s -m 5 -o /dev/null "http://127.0.0.1:$APP_PORT/api/health"; then die "jvinu answers on port $APP_PORT"; fi
  pass "port $APP_PORT has nothing behind it"
  for port in 3900 3901 3903; do
    if curl -s -m 3 -o /dev/null "http://127.0.0.1:$port/"; then die "Garage answers on port $port"; fi
  done
  local garage_id
  garage_id=$(home ps -q garage)
  [[ -n "$garage_id" ]] || die "no Garage container"
  [[ -z "$(docker port "$garage_id")" ]] || die "Garage publishes ports: $(docker port "$garage_id")"
  pass "Garage isn't reachable from outside"
}

secret_checks() {
  home logs --no-color > "$work/logs.txt" 2>&1
  local master rpc admin s3
  master=$(home exec -T jvinu cat /data/secret)
  admin=$(home exec -T jvinu cat /run/garage/admin_token)
  rpc=$(docker run --rm -v "${PROJECT}_garage-secrets:/s:ro" busybox:1.38.0 cat /s/rpc_secret)
  s3=$(home exec -T jvinu node -e '
    const t = require("fs").readFileSync("/run/garage/admin_token", "utf8").trim();
    const h = { authorization: "Bearer " + t };
    fetch("http://garage:3903/v2/ListKeys", { headers: h }).then((r) => r.json())
      .then((keys) => fetch("http://garage:3903/v2/GetKeyInfo?id=" + keys.find((k) => k.name === "jvinu").id + "&showSecretKey=true", { headers: h }))
      .then((r) => r.json()).then((k) => console.log(k.secretAccessKey));')
  for value in "$master" "$admin" "$rpc" "$s3"; do
    [[ ${#value} -ge 32 ]] || die "couldn't read a secret to look for (${#value} characters)"
    if grep -qF "$value" "$work/logs.txt"; then die "a secret appears in docker logs"; fi
  done
  pass "no secret in docker logs (master key, Garage RPC secret, admin token, S3 key)"
  [[ "$(home exec -T jvinu stat -c '%a %u' /data/secret)" = "600 1000" ]] || die "/data/secret isn't 0600 and jvinu's"
  pass "/data/secret is 0600, owned by jvinu"
}

echo "== 1. jvinu Home, no domain"
home up -d
wait_healthy
BASE="http://localhost:$HTTP_PORT"
unreachable_checks

[[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health")" = 200 ]] || die "no jvinu behind Caddy on port 80"
headers=$(curl -s -D - -o /dev/null "$BASE/login")
grep -qi '^x-content-type-options: nosniff' <<< "$headers" || die "no nosniff header"
grep -qi '^x-frame-options: deny' <<< "$headers" || die "no frame-deny header"
pass "served through Caddy with nosniff and frame-deny"

code=""
for _ in $(seq 1 30); do
  code=$(home logs --no-color jvinu 2>&1 | grep -o 'setup code [A-Z0-9-]*' | tail -n 1 | cut -d' ' -f3)
  [[ -n "$code" ]] && break
  sleep 2
done
[[ -n "$code" ]] || die "no setup code in the log"
home logs --no-color jvinu 2>&1 | grep -qF "http://localhost/login?setup=" || die "the setup link doesn't use the server's address"
pass "setup link printed at start: http://localhost/login?setup=…"

status=$(api POST /api/auth/setup -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
  -d "$(jq -n --arg code "$code" --arg password "$PASSWORD" '{code: $code, password: $password, name: "E2E"}')")
[[ "$status" = 201 ]] || die "setup returned $status"
csrf=$(api GET /api/session | jq -r .csrf)
pass "admin account made with the setup code"

for _ in $(seq 1 60); do
  names=$(api GET /api/connections | jq -r '[.connections[] | select(.managed) | .name] | sort | join(",")')
  [[ "$names" = "Documents,Photos" ]] && break
  sleep 2
done
[[ "$names" = "Documents,Photos" ]] || die "managed connections are '$names'"
home exec -T jvinu test -s /data/bootstrap.json || die "no bootstrap.json"
pass "Photos and Documents connected, bootstrap.json written"

photos=$(connection_id Photos)
documents=$(connection_id Documents)
printf '\xff\xd8\xff\xe0e2e-photo\xff\xd9' > "$work/photo.jpg"
printf '%%PDF-1.4\n%% e2e document\n%%%%EOF\n' > "$work/document.pdf"
[[ "$(api PUT "/api/connections/$photos/upload?key=e2e/photo.jpg" -o /dev/null -w '%{http_code}' -H "x-csrf-token: $csrf" -H 'content-type: image/jpeg' --data-binary "@$work/photo.jpg")" = 201 ]] || die "photo upload failed"
[[ "$(api PUT "/api/connections/$documents/upload?key=e2e/document.pdf" -o /dev/null -w '%{http_code}' -H "x-csrf-token: $csrf" -H 'content-type: application/pdf' --data-binary "@$work/document.pdf")" = 201 ]] || die "document upload failed"
api GET "/api/connections/$photos/objects?prefix=e2e/" | grep -q 'e2e/photo.jpg' || die "the photo isn't listed"
api GET "/api/connections/$documents/objects?prefix=e2e/" | grep -q 'e2e/document.pdf' || die "the document isn't listed"
pass "a photo and a document uploaded and listed"

[[ "$(api DELETE "/api/connections/$photos" -o /dev/null -w '%{http_code}' -H "x-csrf-token: $csrf")" != 200 ]] || die "Photos could be removed"
pass "Photos can't be removed"
api GET /dashboard | grep -q 'No domain is set' || die "no plain-http warning in the app"
pass "the app warns that there's no domain"
secret_checks

echo "== 2. Recreated: nothing changes"
before_bootstrap=$(home exec -T jvinu cat /data/bootstrap.json)
before_ids="$photos $documents"
home up -d --force-recreate
wait_healthy
rm -f "$jar"
[[ "$(api POST /api/auth/login -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "$(jq -n --arg p "$PASSWORD" '{password: $p}')")" = 200 ]] ||
  die "can't sign in after a restart"
[[ "$(connection_id Photos) $(connection_id Documents)" = "$before_ids" ]] || die "the connections changed"
[[ "$(home exec -T jvinu cat /data/bootstrap.json)" = "$before_bootstrap" ]] || die "bootstrap.json changed"
api GET "/api/connections/$photos/objects?prefix=e2e/" | grep -q 'e2e/photo.jpg' || die "the photo is gone"
api GET "/api/connections/$documents/objects?prefix=e2e/" | grep -q 'e2e/document.pdf' || die "the document is gone"
[[ "$(api GET /api/connections | jq '[.connections[] | select(.managed)] | length')" = 2 ]] || die "connections were duplicated"
pass "same password, connections, files and bootstrap.json"
unreachable_checks

echo "== 3. JVINU_DOMAIN=localhost: HTTPS"
JVINU_DOMAIN=localhost home up -d
wait_healthy
BASE="https://localhost:$HTTPS_PORT"
[[ "$(curl -sk -o /dev/null -w '%{http_code}' "$BASE/api/health")" = 200 ]] || die "no HTTPS on 443"
headers=$(curl -sk -D - -o /dev/null "$BASE/login")
grep -qi '^strict-transport-security: max-age=' <<< "$headers" || die "no HSTS header"
[[ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$HTTP_PORT/login")" = 308 ]] || die "http doesn't redirect to https"
pass "HTTPS with HSTS; http redirects"
rm -f "$jar"
[[ "$(api POST /api/auth/login -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "$(jq -n --arg p "$PASSWORD" '{password: $p}')")" = 200 ]] ||
  die "can't sign in over HTTPS"
grep -qi 'set-cookie:.*secure' < <(curl -sk -D - -o /dev/null -X POST -H "Origin: $BASE" -H 'content-type: application/json' -d "$(jq -n --arg p "$PASSWORD" '{password: $p}')" "$BASE/api/auth/login") ||
  die "the session cookie isn't Secure over HTTPS"
pass "Secure session cookie"
if api GET /dashboard | grep -q 'No domain is set'; then die "the warning shows with a domain"; fi
pass "no warning with a domain"
unreachable_checks
secret_checks
home down -v --remove-orphans > /dev/null

echo "== 5. Without the profile: as before"
plain() { docker compose -p jvinu-plain-e2e "$@"; }
printf 'JVINU_SECRET=%s\n' "$(head -c 48 /dev/urandom | base64 | tr -d '\n')" > "$work/plain.env"
JVINU_ENV_FILE="$work/plain.env" plain up -d
for _ in $(seq 1 60); do
  [[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$APP_PORT/api/health)" = 200 ]] && break
  sleep 2
done
[[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$APP_PORT/api/health)" = 200 ]] || die "plain jvinu isn't on port $APP_PORT"
[[ "$(plain ps --services | sort | tr '\n' ' ')" = "jvinu " ]] || die "plain mode started more than jvinu: $(plain ps --services)"
pass "jvinu alone, on port $APP_PORT"
echo "All jvinu Home checks passed."
