#!/usr/bin/env bash
# Installs a platform release on staging, on the VM (implement/42; it was /tmp/deploy-rc.sh until 0.15.0-rc.1).
# deploy-staging.yml runs it through remote.sh, in a directory that holds:
#   bundle/        the release's 12id-bundle-X.Y.Z.tar.gz, unpacked
#   release.env    the same release's image digests
#   settings/      infra/env/staging.env and infra/env/staging/ from master, without secrets/
#   ghcr-token     a registry token that expires with the workflow run (optional: else the VM's docker login)
#
#   install-release.sh <version> keep|install      the second word: what to do with settings/
#
# Order: check, pull every image, and only then change the VM. A missing secret or a refused pull therefore
# leaves staging as it was. Secrets are never copied: the VM's own files stay (4-init-post-phase-0.md, trap 45).
# Rollback: install the previous version the same way. The old tree is also kept in $ROOT/infra.prev-<time>.
set -euo pipefail
umask 022 # containers read the mounted files as other users

V="${1:?usage: install-release.sh <version> keep|install}"
SETTINGS="${2:?usage: install-release.sh <version> keep|install}"
ROOT="${ROOT:-/opt/12id}"
HERE="$PWD"
STACKS=(mediator agent biometric platform console monitoring edge) # init.sh's order
export ENV=staging
export SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-$ROOT/secrets/age.key}"
next="$HERE/next"

exec 9> "$ROOT/.deploy.lock"
flock -n 9 || { echo "another deploy is running on the VM" >&2; exit 1; }
trap 'rm -rf "$HERE/docker" "$HERE/ghcr-token"' EXIT

[ -d bundle/infra/compose ] || { echo "no bundle" >&2; exit 2; }
grep -qx "VERSION=$V" release.env || { echo "release.env is not $V" >&2; exit 2; }
old="$(sed -n 's/^VERSION=//p' "$ROOT/infra/compose/release.env")"
echo "staging runs $old; installing $V"

# Copies the bundle into an infra tree. In place and by content: an unchanged file keeps its inode, so the
# containers that mount it are not disturbed. Prints what changed. infra/env is the VM's own and stays.
install_tree() { # target
  local d
  for d in compose scripts systemd runbooks; do
    rsync -rlcE --delete --exclude='release.env' --exclude='release.env.prev-*' --out-format="$d/%n" "bundle/infra/$d/" "$1/$d/"
  done
  rsync -c --out-format='%n' bundle/infra/self-host.md "$1/self-host.md"
  rsync -c --out-format='env/%n' bundle/infra/env/template.env "$1/env/template.env"
  cp release.env "$1/compose/release.env"
  if [ "$SETTINGS" = install ]; then
    rsync -rlcE --exclude='secrets/' --out-format='env/%n' settings/ "$1/env/"
  fi
}

echo "== settings (infra/env/staging) against master"
# File and setting names only: the workflow's log can be public, and a value may be somebody's address.
drift=0
while read -r f; do
  cmp -s "$ROOT/infra/env/$f" "settings/$f" && continue
  drift=1
  case "$f" in
    *.env) echo "differs: $f ($(diff "$ROOT/infra/env/$f" "settings/$f" 2>&1 | sed -n 's/^[<>] \([A-Z][A-Z0-9_]*\)=.*/\1/p' | sort -u | paste -sd' ' -))" ;;
    *) echo "differs: $f" ;;
  esac
done < <(cd settings && find . -type f | sed 's#^\./##' | sort)
if [ "$drift" = 0 ]; then echo "same"
elif [ "$SETTINGS" = install ]; then echo "master's version will be installed"
else echo "staging's version stays"; fi

rm -rf "$next"
cp -a "$ROOT/infra" "$next"
install_tree "$next" > /dev/null

echo "== secrets"
missing=0
if [ -f "$next/compose/secrets.list" ]; then
  for stack in "${STACKS[@]}"; do
    file="$ROOT/infra/env/$ENV/secrets/$stack.sops.env"
    wanted="$(awk -v s="$stack" '$1 == s && $3 != "optional" && $3 != "empty" { print $2 }' "$next/compose/secrets.list")"
    [ -n "$wanted" ] || continue
    # Key names only; the values never leave the pipe.
    have="$(sops --decrypt --input-type dotenv --output-type dotenv "$file" | sed -n 's/^\([A-Z][A-Z0-9_]*\)=..*/\1/p')"
    for key in $wanted; do
      if ! grep -qx "$key" <<< "$have"; then
        echo "missing: $stack $key   (on the VM: infra/scripts/set-secret.sh $stack $key, see its --generate)"
        missing=1
      fi
    done
  done
fi
[ "$missing" = 0 ] || { echo "nothing was changed" >&2; exit 1; }
echo "every required secret is set"

echo "== images"
if [ -s ghcr-token ]; then
  mkdir -m 700 docker
  DOCKER_CONFIG="$HERE/docker" docker login ghcr.io -u github-actions --password-stdin < ghcr-token > /dev/null 2>&1 ||
    { echo "GHCR refused the workflow's token; nothing was changed" >&2; exit 1; }
  export DOCKER_CONFIG="$HERE/docker"
fi
for stack in "${STACKS[@]}"; do
  INFRA="$next" "$next/scripts/deploy.sh" "$stack" pull -q ||
    { echo "could not pull $stack's images; nothing was changed" >&2; exit 1; }
done
unset DOCKER_CONFIG
echo "pulled"

echo "== install"
stamp="$(date -u +%Y%m%d-%H%M%S)"
cp -a "$ROOT/infra" "$ROOT/infra.prev-$stamp"
cp "$ROOT/infra/compose/release.env" "$ROOT/infra/compose/release.env.prev-$old"
changed="$(install_tree "$ROOT/infra" | grep -v '/$' || true)"
printf '%s\n' "${changed:-only release.env}"

S="$ROOT/infra/scripts"
failed() {
  echo "FAILED at: $1. $V is installed but not fully deployed. Fix it and deploy again, or deploy $old." >&2
  exit 1
}
for stack in "${STACKS[@]}"; do
  echo "== $stack"
  "$S/deploy.sh" "$stack" up -d --quiet-pull 2>&1 | { grep -vE '^ *(Container|Network|Volume) .* (Running|Creating|Created|Starting|Started|Healthy|Waiting|Exited|Recreate|Recreated) *$' || true; } ||
    failed "$stack"
done
# Compose does not notice a changed file behind a bind mount.
if grep -q '^compose/monitoring/' <<< "$changed"; then
  echo "== monitoring: its configuration files changed"
  "$S/deploy.sh" monitoring up -d --force-recreate > /dev/null 2>&1 || failed "monitoring, recreate"
fi
if grep -qE '^(compose|env/staging)/caddy/' <<< "$changed"; then
  echo "== edge: Caddy's files changed"
  "$S/deploy.sh" edge up -d --force-recreate caddy > /dev/null 2>&1 || failed "edge, recreate"
fi
# New tables exist now: the monitoring grants find them.
"$S/pg-roles.sh" all > roles.log 2>&1 || { tail -20 roles.log; failed "pg-roles.sh"; }

echo "== health"
bad=''
for _ in $(seq 60); do
  bad="$(docker ps -a --format '{{.Names}} {{.Status}}' | grep -E '\((unhealthy|health: starting)\)|Restarting' || true)"
  [ -n "$bad" ] || break
  sleep 5
done
[ -z "$bad" ] || { printf '%s\n' "$bad"; failed "health"; }
docker ps --format '{{.Names}}  {{.Image}}' | grep '/12id-' | sed 's/@sha256:.*//' | sort
"$S/check-inspect-clean.sh" 2>&1 | tail -3
echo "staging runs $V (before: $old; previous tree: infra.prev-$stamp)"
