#!/usr/bin/env bash
# Whole-host disaster recovery (runbooks/disaster-recovery.md "The whole host"): rebuilds an environment on a fresh host
# from a backup and the environment's offline age key. Nothing from the lost host is needed.
#
#   OFFLINE_KEY=/media/offline/offline.key BACKUP=/srv/12id-backups/daily/<stamp> infra/scripts/dr-rebuild.sh all
#
# Before it, on the new host: host-setup.sh; the bundle of the release that ran, unpacked in /opt/12id; its images
# reachable (docker login, or offline-kit.sh load); your own certificate back in /opt/12id/tls, if you use one. Run it as
# the deploy user, like init.sh. The lost host must stay off: two hosts with the same
# validators would write two different ledgers.
#
#   OFFLINE_KEY   the private half of the offline age key, on removable media
#   BACKUP        one backup directory (default: the newest under $BACKUPS/daily)
#   PUBLIC_IP     only when the new host is reached on another address than the lost one
#   REPO          only for backups without settings.tar.gz.age (before 0.16): a copy of the repo with infra/env/<env>
#   REHEARSAL=1   a test on a machine without any network, while the real host keeps running: the hostnames lead to this
#                 machine, Caddy signs its own certificates. The backup holds the live ledger keys, mail password and
#                 webhooks, so cut the machine off before you start; it refuses to run where the real host answers.
#                 Have the images here first (offline-kit.sh load, or init.sh images)
#
# Steps, in order (`all` runs them):
#   prep      settings, a new host age key, every sops file re-keyed to it, the genesis and its signing key, tails files
#   ledger    the validators' volumes from the backup, then the validators, then the edge with the genesis
#   restore   the two Postgres instances, roles, every dump, roles again
#   deploy    every stack, in the bring-up order
#   check     row counts, then init.sh timers and verify (REHEARSAL=1: verify only; it cannot sign in to the mail server)
set -euo pipefail

export PATH="$PATH:/usr/local/bin"
R=/opt/12id
S=$R/infra/scripts
die() { printf 'dr-rebuild: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

STAGE="${1:?usage: OFFLINE_KEY=… BACKUP=… dr-rebuild.sh all|prep|ledger|restore|deploy|check}"
[ "$(id -u)" -ne 0 ] || die "run it as the deploy user, not root"
OFFLINE="${OFFLINE_KEY:?OFFLINE_KEY=the offline age key}"
[ -r "$OFFLINE" ] || die "cannot read $OFFLINE"
BACKUPS="${BACKUPS:-/srv/12id-backups}"
if [ -n "${BACKUP:-}" ]; then
  B="$(cd "$BACKUP" && pwd)" || die "no such backup: $BACKUP"
else
  newest="$(find "$BACKUPS/daily" -mindepth 1 -maxdepth 1 -type d -name '2*' 2> /dev/null | sort | tail -1)"
  B="${newest:?no backup under $BACKUPS/daily; name one with BACKUP=}"
fi
[ -f "$B/SHA256SUMS" ] || die "$B is not a backup (no SHA256SUMS)"
decrypt() { age -d -i "$OFFLINE" "$B/$1"; }

# The environment's name: given, or the settings file in the backup.
if [ -z "${ENV:-}" ] && [ -f "$B/settings.tar.gz.age" ]; then
  ENV="$(decrypt settings.tar.gz.age | tar -tz | sed -n 's#^infra/env/\([^/]*\)\.env$#\1#p' | head -1)"
fi
export ENV="${ENV:?ENV=the name of the environment}"
ENV_FILE="$R/infra/env/$ENV.env"
setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
put() { sed -i "/^$1=/d" "$ENV_FILE"; printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"; }
deploy() { # quiet unless it fails
  local out
  out="$("$S/deploy.sh" "$@" 2>&1)" || { tail -20 <<< "$out" >&2; failed_jobs "$1"; die "deploy.sh $* failed"; }
}
failed_jobs() { # Compose only says that a job failed; the job's own log says why
  local id
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=$1" --filter status=exited); do
    [ "$(docker inspect -f '{{.State.ExitCode}}' "$id")" != 0 ] || continue
    { echo "--- docker logs $(docker inspect -f '{{.Name}}' "$id" | tr -d /)"; docker logs --tail 20 "$id" 2>&1; } >&2
  done
}
rehearsal_hosts() { for h in CONSOLE_HOST API_HOST AGENT_HOST MEDIATOR_HOST GENESIS_HOST VDR_HOST; do setting "$h"; done; }
wait_healthy() {
  local c n
  for c in "$@"; do
    n=0
    until [ "$(docker inspect -f '{{.State.Health.Status}}' "$c" 2> /dev/null)" = healthy ]; do
      n=$((n + 1)); [ "$n" -lt 200 ] || die "$c is not healthy after 10 minutes (docker logs $c)"
      sleep 3
    done
  done
}

stage_prep() {
  local f h s v t overlay hosts kept new old rule
  [ ! -e "$R/secrets/age.key" ] || die "$R/secrets/age.key exists: this host already holds an installation. Use a fresh one"
  (cd "$B" && sha256sum -c --quiet SHA256SUMS) || die "$B is damaged; take another backup"
  say "backup $B: checksums ok"
  [ -d "$R" ] && [ -w "$R" ] || die "$R must exist and belong to $(id -un) (host-setup.sh)"
  if [ -n "${REPO:-}" ]; then
    cp -a "$REPO/infra" "$R/" && cp "$REPO/.sops.yaml" "$R/.sops.yaml"
  fi
  [ -d "$R/infra/compose" ] || die "unpack the release's bundle in $R first"
  if [ -f "$B/settings.tar.gz.age" ]; then
    # An image list that is already here points at this host's registry (the offline kit wrote it): it stays.
    kept=""; [ ! -s "$R/infra/compose/release.env" ] || { kept="$(mktemp)"; cp "$R/infra/compose/release.env" "$kept"; }
    decrypt settings.tar.gz.age | tar -xz -C "$R"
    if [ -n "$kept" ]; then
      [ "$(sed -n 's/^VERSION=//p' "$kept")" = "$(sed -n 's/^VERSION=//p' "$R/infra/compose/release.env")" ] \
        || die "release.env here is $(sed -n 's/^VERSION=//p' "$kept"), the backup is from $(sed -n 's/^VERSION=//p' "$R/infra/compose/release.env"): rebuild with that release, upgrade afterwards"
      cat "$kept" > "$R/infra/compose/release.env"
    fi
  fi
  [ -f "$ENV_FILE" ] || die "no $ENV_FILE: this backup has no settings, name a copy of them with REPO="
  if [ "${REHEARSAL:-}" = 1 ] && timeout 5 bash -c "exec 3<> /dev/tcp/$(setting PUBLIC_IP)/443" 2> /dev/null; then
    die "this machine reaches $(setting PUBLIC_IP), where the real installation runs. Cut its network, then rehearse on a fresh machine"
  fi

  # A new host key takes the lost one's place in this environment's rule: the first recipient.
  mkdir -p "$R/secrets" && chmod 700 "$R/secrets"
  rule="$(awk -v env="infra/env/$ENV/secrets/" 'index($0, "path_regex: " env) { grab = 1; next } grab && /age:/ { print; exit }' "$R/.sops.yaml")"
  old="$(grep -oE 'age1[a-z0-9]+' <<< "$rule" | head -1 || true)"
  [ -n "$old" ] || die "$R/.sops.yaml has no rule for $ENV"
  (umask 077; age-keygen -o "$R/secrets/age.key" 2> /dev/null)
  new="$(age-keygen -y "$R/secrets/age.key")"
  sed -i "s/$old/$new/" "$R/.sops.yaml"
  for f in "$R/infra/env/$ENV"/secrets/*.sops.env; do
    (cd "$R" && SOPS_AGE_KEY_FILE="$OFFLINE" sops updatekeys -y "$f" > /dev/null 2>&1) || die "cannot re-key ${f##*/}: is $OFFLINE this environment's offline key?"
  done
  say "a new host key; the secrets are re-keyed to it"

  # The genesis signing key is kept in sops as well.
  f="$R/infra/env/$ENV/secrets/genesis.sops.env"
  if [ -f "$f" ] && [ -f "$R/infra/env/$ENV/genesis-signing.pub" ]; then
    (umask 077; SOPS_AGE_KEY_FILE="$R/secrets/age.key" sops -d --input-type dotenv --output-type dotenv "$f" \
      | sed -n 's/^MINISIGN_SECRET_KEY_B64=//p' | base64 -d > "$R/secrets/minisign.key")
    cp "$R/infra/env/$ENV/genesis-signing.pub" "$R/secrets/minisign.pub"
  fi
  mkdir -p "$R/genesis" "$R/metrics"
  decrypt genesis.tar.gz.age | tar -xz -C "$R/genesis"
  chmod -R a+rX "$R/genesis"
  say "genesis: $(ls "$R/genesis" | tr '\n' ' ')"
  # Revocation tails files (implement/32): agent-service writes there as uid 1000; backups before them have none.
  sudo install -d -o 1000 -g 1000 -m 0755 "$R/tails"
  if [ -f "$B/tails.tar.age" ]; then
    decrypt tails.tar.age | sudo tar -x -C "$R/tails"
    sudo chown -R 1000:1000 "$R/tails"
    say "tails: $(sudo find "$R/tails" -maxdepth 1 -type f ! -name '.*' | wc -l) files, URL $(sudo cat "$R/tails/.base-url" 2> /dev/null || echo 'not recorded')"
  fi

  if [ -n "${PUBLIC_IP:-}" ] && [ "$PUBLIC_IP" != "$(setting PUBLIC_IP)" ]; then
    say "PUBLIC_IP: $(setting PUBLIC_IP) -> $PUBLIC_IP"
    put PUBLIC_IP "$PUBLIC_IP"
    if [ -f "$B/ledger-node1.tar.gz.age" ] && [ "$(setting LEDGER_READS)" != https ]; then
      say "WARN the genesis names the old address, where phones look for the validators: publish a new version afterwards (runbooks/genesis-rotation.md)"
    fi
  fi
  if [ "${REHEARSAL:-}" = 1 ]; then
    hosts="$(rehearsal_hosts)"
    # Written in place: in a container /etc/hosts is a mount, which sed -i cannot replace.
    t="$(mktemp)"; cp /etc/hosts "$t"
    for h in $hosts; do sed -i "/[[:space:]]$h\([[:space:]]\|$\)/d" "$t"; done
    echo "127.0.0.1 $(echo $hosts)" >> "$t"
    sudo cp "$t" /etc/hosts; rm -f "$t"
    put EDGE_TLS internal
    sed -i '/^EDGE_CA_FILE=/d' "$ENV_FILE"    # Caddy's own, once it runs (stage_ledger)
    # Containers do not read /etc/hosts: an overlay per stack gives them the names.
    for s in mediator agent ledger biometric platform console monitoring; do
      overlay="$R/infra/env/$ENV/compose.$s.yml"
      [ ! -e "$overlay" ] || { say "WARN $overlay exists: add the hostnames to its services as extra_hosts (host-gateway) yourself"; continue; }
      v="$("$S/deploy.sh" "$s" --profile '*' config --services 2> /dev/null)" || die "cannot list the services of $s"
      { echo "services:"
        for v in $v; do
          printf '  %s:\n    extra_hosts:\n' "$v"
          for h in $hosts; do printf '      - "%s:host-gateway"\n' "$h"; done
        done; } > "$t"
      cp "$t" "$overlay"; rm -f "$t"
    done
    say "rehearsal: hostnames on 127.0.0.1, Caddy's own CA (EDGE_TLS=internal)"
  fi
  printf 'ENV=%s\n' "$ENV" | sudo tee /etc/default/12id > /dev/null
}

stage_ledger() {
  local n volume alpine nodes=()
  alpine="$(sed -n 's/^ALPINE_IMAGE=//p' "$R/infra/compose/release.env" | tail -1)"
  for n in 1 2 3 4; do
    [ ! -f "$B/ledger-node$n.tar.gz.age" ] || nodes+=("$n")
  done
  if [ ${#nodes[@]} -gt 0 ]; then
    deploy ledger-nodes up --no-start    # makes the volumes and the network
    for n in "${nodes[@]}"; do
      volume="12id-ledger-node$n-data"
      # The image may have put its empty directories there; a node's keys mean the volume is in use.
      docker run --rm --network none -v "$volume:/data" "$alpine" sh -c '[ -z "$(find /data -name "*.key*" | head -1)" ]' \
        || die "$volume already holds a validator"
      decrypt "ledger-node$n.tar.gz.age" | docker run --rm -i --network none -v "$volume:/data" "$alpine" tar -xzf - -C /data
      say "restored validator $n"
    done
    deploy ledger-nodes up -d
    wait_healthy ledger-nodes-node{1,2,3,4}-1
    say "4 validators up"
  else
    say "no validators in this backup: an existing network, nothing to restore"
  fi
  [ -d "$R/tls" ] || sudo install -d -m 700 "$R/tls"    # before Docker makes it, open to all
  deploy edge up -d    # serves the genesis, which the agents fetch at their start
  if [ "${REHEARSAL:-}" = 1 ]; then
    n=0
    until docker exec edge-caddy-1 test -s /data/caddy/pki/authorities/local/root.crt 2> /dev/null; do
      n=$((n + 1)); [ "$n" -lt 60 ] || die "Caddy made no certificate authority within a minute (docker logs edge-caddy-1)"
      sleep 1
    done
    # Readable by everyone: the services run as an ordinary user.
    docker exec edge-caddy-1 cat /data/caddy/pki/authorities/local/root.crt | sudo install -m 644 /dev/stdin "$R/tls/rehearsal-ca.pem"
    put EDGE_CA_FILE "$R/tls/rehearsal-ca.pem"
    say "the services trust Caddy's own CA"
  fi
}

stage_restore() {
  local t0 f db container
  deploy mediator up -d postgres valkey
  deploy agent up -d agent-postgres
  wait_healthy mediator-postgres-1 agent-agent-postgres-1
  "$S/pg-roles.sh" all 2>&1 | tail -3
  t0=$(date +%s)
  for f in "$B"/*.dump.age; do
    db=$(basename "$f" .dump.age)
    container=mediator-postgres-1
    case "$db" in agent-*) db=${db#agent-}; container=agent-agent-postgres-1 ;; esac
    docker exec "$container" psql -U postgres -qc "drop database if exists \"$db\" with (force)" > /dev/null
    age -d -i "$OFFLINE" "$f" | docker exec -i "$container" pg_restore -U postgres --create --dbname=postgres 2>&1 \
      | grep -vE "role .* does not exist|could not execute query|^Command was|errors ignored" | head -3 || true
    say "restored $db into $container"
  done
  # Again: the restored objects belong to the service roles, and the monitoring grants find their tables.
  "$S/pg-roles.sh" all 2>&1 | tail -3
  # Revocation (implement/32): a registry's next free slot rolled back with the backup, so a slot handed out
  # after it could be handed out again, and revoking one credential would revoke both. Retire every registry that
  # was active; agent-service makes a new one for each definition when it starts (two ledger writes each).
  docker exec agent-agent-postgres-1 psql -U postgres -d agent_service -qtAc \
    "update revocation_registries set status = 'full', updated_at = now() where status = 'active' returning tag" 2> /dev/null \
    | wc -l | xargs -I{} echo "revocation registries retired after the restore: {}"
  say "restore took $(( $(date +%s) - t0 ))s"
}

stage_deploy() {
  local t0 s
  t0=$(date +%s)
  deploy mediator up -d
  "$S/check-mediator-tables.sh" --after-start 2>&1 | tail -2 || true
  for s in agent biometric platform console monitoring edge; do deploy "$s" up -d; say "up $s"; done
  "$S/pg-roles.sh" all 2>&1 | tail -3
  say "deploy took $(( $(date +%s) - t0 ))s"
}

stage_check() {
  local checks=(
    "agent-agent-postgres-1|platform_api|select count(*) from tenants"
    "agent-agent-postgres-1|platform_api|select count(*) from wallets"
    "agent-agent-postgres-1|agent_root|select count(*) from agent_service.items"
    "agent-agent-postgres-1|console|select count(*) from \"user\""
    "mediator-postgres-1|drizzle|select count(*) from \"DidcommMediation\""
    "mediator-postgres-1|message_pickup|select count(*) from queued_message"
  )
  local c container db q
  for c in "${checks[@]}"; do
    IFS='|' read -r container db q <<< "$c"
    say "$db: $q = $(docker exec "$container" psql -U postgres -d "$db" -Atc "$q")"
  done
  [ "${REHEARSAL:-}" = 1 ] || "$S/init.sh" timers
  "$S/init.sh" verify
}

case "$STAGE" in
  all)
    stage_prep
    [ "${REHEARSAL:-}" = 1 ] || "$S/init.sh" check
    stage_ledger; stage_restore; stage_deploy; stage_check
    say ""
    say "Rebuilt. Point the DNS names here if the address changed, and give the backup machine its access again." ;;
  prep|ledger|restore|deploy|check) "stage_$STAGE" ;;
  *) die "unknown step $STAGE" ;;
esac
