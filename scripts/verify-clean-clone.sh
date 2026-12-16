#!/usr/bin/env bash
# Starts the committed repository from a fresh clone and checks it, as a stranger would (SPEC section 9).
# It uses its own Compose project, volumes and image names, and removes only those when it ends.
# It stops nothing else: if a host port is busy it refuses and says how to stop the development stack.
set -euo pipefail

export COMPOSE_PROJECT_NAME=seatbooking-clean-clone
export APP_IMAGE=seatbooking-clean-clone-app:check
export WEB_IMAGE=seatbooking-clean-clone-web:check
# 1 builds the project images without cache, so the run does not depend on layers of an earlier build.
NO_CACHE=${NO_CACHE:-1}
PORTS=(8080 3000 15432 16379 15673)
SOURCE=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
EVENT=summer-concert-2027
STARTED=0
WORK=$(mktemp -d)

# Times are UTC, written with a Z.
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
# Compose progress lines are noise; show the end of them only when a command fails.
quiet() { "$@" >"$WORK/last.log" 2>&1 || { tail -40 "$WORK/last.log"; return 1; }; }
# Output of the long commands, without this machine's home folder or the temporary folder.
scrub() { sed -e "s|/private$WORK|<tmp>|g" -e "s|$WORK|<tmp>|g" -e "s|$HOME|~|g"; }
fail() { log "FAIL: $*"; exit 1; }

cleanup() {
  status=$?
  set +e
  if [ "$STARTED" = 1 ]; then
    log "cleanup: removing Compose project $COMPOSE_PROJECT_NAME with its volumes, its two images and the temporary clone"
    (cd "$WORK/clone" && docker compose down -v --remove-orphans >/dev/null 2>&1)
    docker image rm "$APP_IMAGE" "$WEB_IMAGE" >/dev/null 2>&1
  fi
  rm -rf "$WORK"
  [ "$status" = 0 ] && log "OK" || log "exit code $status"
  exit "$status"
}
trap cleanup EXIT

busy=()
for port in "${PORTS[@]}"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then busy+=("$port"); fi
done
if [ ${#busy[@]} -gt 0 ]; then
  echo "Host port(s) ${busy[*]} are busy. This script stops nothing by itself." >&2
  echo "Stop the development stack with 'docker compose stop' in the repository root, then run it again." >&2
  exit 3
fi

if [ -n "$(git -C "$SOURCE" status --porcelain)" ]; then
  log "note: the working tree has uncommitted changes; the clone contains only what is committed"
fi
git clone --quiet "$SOURCE" "$WORK/clone"
cd "$WORK/clone"
log "cloned commit $(git rev-parse --short HEAD) into a new temporary directory"
[ ! -e .env ] || fail "the clone contains a .env file"

psql() { docker compose exec -T postgres psql -U booking -d booking -Atc "$1"; }
free_seats() { psql "SELECT count(*) FROM seats WHERE event_id = '$EVENT' AND state = 'free'"; }
bookings() { psql "SELECT count(*) FROM bookings WHERE event_id = '$EVENT'"; }
healthy_workers() { docker compose ps --format '{{.Service}} {{.Health}}' worker-1 worker-2 | grep -c ' healthy$' || true; }

check_stack() {
  [ "$(free_seats)" = "$1" ] || fail "expected $1 free seats, found $(free_seats)"
  health=$(curl -si http://localhost:8080/health) || fail "no answer from the gateway"
  echo "$health" | grep -q '"status":"ok"' || fail "gateway health is not ok: $health"
  # Two requests are not proof of two instances, so ask until both have answered.
  seen=""
  for _ in $(seq 1 40); do
    id=$(curl -si http://localhost:8080/health | tr -d '\r' | awk -F': ' 'tolower($1)=="x-instance-id"{print $2}')
    case " $seen " in *" $id "*) ;; *) seen="$seen $id" ;; esac
    [ "$(echo $seen | wc -w)" -ge 2 ] && break
  done
  [ "$(echo $seen | wc -w)" -ge 2 ] || fail "only these instance ids answered:$seen"
  log "health ok, instance ids:$seen"
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:3000)" = 200 ] || fail "http://localhost:3000 did not return 200"
  [ "$(healthy_workers)" = 2 ] || fail "two workers are not healthy"
  log "free seats $1, web page 200, two workers healthy"
}

if [ "$NO_CACHE" = 1 ]; then
  log "building the project images without cache"
  quiet docker compose build --no-cache
fi
STARTED=1
log "docker compose up -d --wait (no .env file)"
quiet docker compose up -d --wait || fail "docker compose up -d --wait exited non-zero"
check_stack 500

log "booking one seat"
USER_ID=clean-clone-check
call() { curl -s -w '\n%{http_code}' -H "X-User-Id: $USER_ID" -H 'Content-Type: application/json' "$@"; }
held=$(call -X POST "http://localhost:8080/events/$EVENT/holds" -d '{"seatIds":["A-1-1"]}')
[ "$(echo "$held" | tail -1)" = 201 ] || fail "hold answered: $held"
hold_id=$(echo "$held" | head -1 | sed -E 's/.*"holdId":"([^"]+)".*/\1/')
confirmed=$(call -X POST "http://localhost:8080/holds/$hold_id/confirm")
[ "$(echo "$confirmed" | tail -1)" = 200 ] || fail "confirm answered: $confirmed"
[ "$(bookings)" = 1 ] || fail "expected 1 booking"
log "booked seat A-1-1: 1 booking"

log "docker compose down, then up again, keeping the volumes"
quiet docker compose down
quiet docker compose up -d --wait || fail "restart with docker compose up -d --wait exited non-zero"
[ "$(bookings)" = 1 ] || fail "the booking is gone after the restart"
log "after the restart the booking is still there"
check_stack 499

log "pnpm install --frozen-lockfile"
npx pnpm@12.29.0 install --frozen-lockfile 2>&1 | scrub
log "npm test"
npm test 2>&1 | scrub
log "npm run load"
npm run load 2>&1 | scrub
