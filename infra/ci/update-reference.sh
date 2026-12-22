#!/usr/bin/env bash
# Updates the Demo backend on staging, on the VM (implement/42; infra/runbooks/reference-demo.md "Updating the
# backend"). deploy-staging.yml runs it through remote.sh, in a directory that holds backend/, a git archive
# of reference/backend. The VM's own .env, tenant.json (and their backups) and data/ are never touched.
#
# The new code first checks tenant.json against the platform, in a throwaway container. If the new version
# does not become healthy, the old one is put back.
set -euo pipefail
umask 022 # the container reads the code as another user

DIR="${REFERENCE_DIR:-/opt/12id-reference}"
HEALTH="${REFERENCE_HEALTH:-http://127.0.0.1:3700/healthz}"
live="$DIR/backend"
exec 9> "$DIR/.deploy.lock"
flock -n 9 || { echo "another update is running" >&2; exit 1; }

cp -p "$live/.env" "$live/tenant.json" backend/
image="$(cd backend && docker compose config --images | head -1)"
info="$(docker run --rm --env-file backend/.env -v "$PWD/backend":/app:ro -w /app "$image" node src/tenant-info.ts)" ||
  { echo "the new code could not read the platform; nothing was changed" >&2; exit 1; }
grep -q 'fits this catalogue' <<< "$info" ||
  { sed -n '/does not fit:/,$p' <<< "$info"; echo "tenant.json does not fit; nothing was changed" >&2; exit 1; }
rm -f backend/.env backend/tenant.json
echo "tenant.json fits"

keep=(--exclude='/.env*' --exclude='/tenant.json*' --exclude='/data/')
backup="$DIR/backend-src.prev-$(date -u +%Y%m%d-%H%M%S)"
rsync -a "${keep[@]}" "$live/" "$backup/"

healthy() {
  for _ in $(seq 30); do
    if curl -fsS -m 5 "$HEALTH" > /dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
start() { (cd "$live" && docker compose up -d --force-recreate > "$DIR/.up.log" 2>&1) && healthy; }

changed="$(rsync -rlcE --delete "${keep[@]}" --out-format='%n' backend/ "$live/" | grep -v '/$' || true)"
printf '%s\n' "${changed:-no file changed; restarting anyway}"
if start; then
  echo "the Demo backend is healthy (previous code: $backup)"
  exit 0
fi

tail -5 "$DIR/.up.log" >&2
# The backend's log can name demo users and the workflow's log can be public, so it stays on the VM.
(cd "$live" && docker compose logs --tail 200 backend) > "$DIR/.failed.log" 2>&1 || true
echo "its log: $DIR/.failed.log" >&2
echo "the new version did not become healthy; putting the previous one back" >&2
rsync -rlcE --delete "${keep[@]}" "$backup/" "$live/"
if start; then echo "the previous version runs again" >&2; else echo "THE PREVIOUS VERSION DID NOT START EITHER" >&2; fi
exit 1
