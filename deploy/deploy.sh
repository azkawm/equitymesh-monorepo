#!/usr/bin/env bash
# EquityMesh backend deploy, run on the server.
#
#   deploy <commit-sha>        switch to that commit of main and its image ghcr.io/azkawm/equitymesh-backend:<sha>
#
# Installed OUTSIDE the repo as /opt/equitymesh/bin/deploy, so a commit cannot change what the
# GitHub deploy key may run. The key is locked to this script in ~/.ssh/authorized_keys:
#   command="/opt/equitymesh/bin/deploy",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 ...
# (the requested command arrives in SSH_ORIGINAL_COMMAND; only "deploy <40-hex sha>" is accepted).
#
# Steps: check the commit is on main -> pull the image -> git checkout + compose up -> health checks
# (feed + api healthy, a new bot cycle, public /api/health) -> on failure, roll back to the previous
# commit + image. Update this script with:  install -m 755 deploy/deploy.sh /opt/equitymesh/bin/deploy
set -euo pipefail

APP=/opt/equitymesh/app
IMAGE_REPO=ghcr.io/azkawm/equitymesh-backend
LOCK=/opt/equitymesh/deploy.lock
PUBLIC_HEALTH=https://api-equitymesh.projectdeadwood.my.id/api/health
HEALTH_TIMEOUT_SEC=240

log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
fail() { log "ERROR: $*"; exit 1; }

REQUEST="${SSH_ORIGINAL_COMMAND:-$*}"
read -r -a WORDS <<< "$REQUEST"
[ "${#WORDS[@]}" -eq 2 ] && [ "${WORDS[0]}" = deploy ] || { echo "usage: deploy <40-hex commit sha>"; exit 2; }
SHA="${WORDS[1]}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "usage: deploy <40-hex commit sha>"; exit 2; }

exec 9>"$LOCK"
flock -w 900 9 || fail "another deploy is still running"

cd "$APP"
PREV_SHA=$(git rev-parse HEAD)
PREV_IMAGE=$(sed -n 's/^EQUITYMESH_IMAGE=//p' .env 2>/dev/null || true)
PREV_IMAGE=${PREV_IMAGE:-equitymesh-backend:latest}
NEW_IMAGE="$IMAGE_REPO:$SHA"
log "deploy $SHA (current ${PREV_SHA:0:12}, image $PREV_IMAGE)"

git fetch -q origin main
git merge-base --is-ancestor "$SHA" origin/main || fail "$SHA is not on main"

log "pull $NEW_IMAGE"
docker pull -q "$NEW_IMAGE" >/dev/null \
  || fail "cannot pull $NEW_IMAGE (is the GHCR package public? GitHub > Packages > equitymesh-backend > settings)"

switch_to() { # <sha> <image>
  git checkout -q --detach "$1"
  printf 'EQUITYMESH_IMAGE=%s\n' "$2" > .env
  docker compose up -d --no-build --remove-orphans --quiet-pull
}

healthy() { # <iso time the switch started>
  local since="$1" deadline=$(( $(date +%s) + HEALTH_TIMEOUT_SEC )) st last pub
  while [ "$(date +%s)" -lt "$deadline" ]; do
    st=$(docker compose ps --format '{{.Service}}={{.Health}}' | tr '\n' ' ')
    last=$(curl -fsS -m 5 http://127.0.0.1:3001/api/health 2>/dev/null | grep -o '"lastCycleAt":"[^"]*"' | cut -d'"' -f4 || true)
    pub=$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$PUBLIC_HEALTH" || true)
    if [[ "$st" == *"feed=healthy"* && "$st" == *"api=healthy"* && -n "$last" && ! "$last" < "$since" && "$pub" == 200 ]]; then
      log "healthy: $st| last bot cycle $last | public $pub"
      return 0
    fi
    sleep 5
  done
  log "NOT healthy after ${HEALTH_TIMEOUT_SEC}s: $st| last bot cycle ${last:-none} | public ${pub:-none}"
  docker compose ps
  docker compose logs --tail 20 2>&1 | tail -60
  return 1
}

SINCE=$(date -u +%Y-%m-%dT%H:%M:%S)
log "switch to $SHA"
if ! { switch_to "$SHA" "$NEW_IMAGE" && healthy "$SINCE"; }; then
  log "rolling back to ${PREV_SHA:0:12} ($PREV_IMAGE)"
  SINCE=$(date -u +%Y-%m-%dT%H:%M:%S)
  if switch_to "$PREV_SHA" "$PREV_IMAGE" && healthy "$SINCE"; then
    log "rollback healthy"
  else
    log "ROLLBACK ALSO UNHEALTHY: check the server"
  fi
  exit 1
fi

# keep the current and the previous image, drop older ones
docker images "$IMAGE_REPO" --format '{{.Repository}}:{{.Tag}}' \
  | grep -vxF -e "$NEW_IMAGE" -e "$PREV_IMAGE" | xargs -r docker rmi -f >/dev/null 2>&1 || true
docker image prune -f >/dev/null 2>&1 || true
log "done: $SHA live"
