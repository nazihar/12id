#!/usr/bin/env bash
# The GitHub runner's side of a staging deploy (implement/42). Used by deploy-staging.yml and smoke-staging.yml.
#
#   remote.sh setup                          write the deploy key ($STAGING_DEPLOY_SSH_KEY), known_hosts, ssh config
#   remote.sh run <local-dir> <command...>   copy the directory to the VM, run the command in it, follow its log
#   remote.sh tunnel                         hold -R 3200:127.0.0.1:3201 open (smoke-issuer.<domain> -> this runner)
#
# `run` does not tie the command to the SSH connection: links to the VM have dropped in the middle of a run
# (implement/19), and a deploy cut off halfway is worse than one that finishes unwatched. The command runs
# detached on the VM, its output and exit code go to files, and this script reads them over short connections.
set -euo pipefail

HOST=12id-staging
KEY="$HOME/.ssh/12id_staging_ed25519" # where infra/smoke/platform-common.ts looks
here="$(cd "$(dirname "$0")" && pwd)"

# A short connection, tried again when the link fails (255 is ssh's own error, not the command's).
vm() {
  local attempt code
  for attempt in 1 2 3 4 5; do
    code=0
    ssh -n "$HOST" "$@" || code=$?
    [ "$code" -eq 255 ] || return "$code"
    sleep $((attempt * 5))
  done
  return 255
}

case "${1:?usage: remote.sh setup|run|tunnel}" in
  setup)
    [ -n "${STAGING_DEPLOY_SSH_KEY:-}" ] || {
      echo "::error::The secret STAGING_DEPLOY_SSH_KEY is not set. Run infra/ci/setup-deploy-key.sh once (infra/runbooks/staging-from-github.md)."
      exit 1
    }
    umask 077
    mkdir -p "$HOME/.ssh"
    printf '%s\n' "$STAGING_DEPLOY_SSH_KEY" > "$KEY"
    cat "$here/known_hosts" >> "$HOME/.ssh/known_hosts"
    cat >> "$HOME/.ssh/config" <<CONFIG
Host $HOST
  HostName 123.176.58.72
  User ubuntu
  IdentityFile $KEY
Host $HOST 123.176.58.72
  IdentitiesOnly yes
  BatchMode yes
  StrictHostKeyChecking yes
  ConnectTimeout 20
  ServerAliveInterval 15
  ServerAliveCountMax 4
CONFIG
    vm true
    echo "connected to staging"
    ;;

  run)
    dir="${2:?local directory}"
    shift 2
    id="ci-${GITHUB_RUN_ID:-manual}-${GITHUB_RUN_ATTEMPT:-1}-$(basename "$dir")"
    remote="/opt/12id/incoming/$id"
    # Extracting twice is harmless, so a dropped upload is simply sent again.
    sent=0
    for attempt in 1 2 3; do
      if tar -C "$dir" -cz . | ssh "$HOST" "mkdir -p -m 700 /opt/12id/incoming && mkdir -p $remote && tar -xpz -C $remote"; then sent=1; break; fi
      sleep $((attempt * 5))
    done
    [ "$sent" = 1 ] || { echo "::error::could not copy the files to staging; nothing was started"; exit 1; }
    # `mkdir started` makes a repeated start (the link dropped after the first one) a no-op.
    vm "cd $remote && mkdir started 2>/dev/null && { setsid nohup bash detached.sh $(printf '%q ' "$@") > log 2>&1 < /dev/null & } ; test -d started"
    offset=0
    deadline=$((SECONDS + ${RUN_TIMEOUT:-2100}))
    while :; do
      # The exit code is read before the log, so a finished run's log is complete.
      code="$(vm "cat $remote/exit 2>/dev/null || true")" || code=''
      # Not vm(): a retry after half an answer would print that half twice.
      if ssh -n "$HOST" "tail -c +$((offset + 1)) $remote/log" > /tmp/chunk; then
        cat /tmp/chunk
        offset=$((offset + $(wc -c < /tmp/chunk)))
      fi
      if [ -n "$code" ]; then
        vm "rm -rf $remote" || true
        exit "$code"
      fi
      [ "$SECONDS" -lt "$deadline" ] || {
        echo "::error::No result yet. The command is still running on the VM; its log is $remote/log"
        exit 1
      }
      sleep 5
    done
    ;;

  tunnel)
    if vm "ss -ltnH 'sport = :3200' | grep -q ."; then
      echo "::error::Port 3200 on staging is taken: another test run (often a phone test on the Mac) is using the smoke tunnel. Try again when it has finished."
      exit 1
    fi
    # permitlisten on the key names localhost:3200, which is what ssh asks for when no address is given.
    nohup bash -c "while :; do ssh -N -o ExitOnForwardFailure=yes -R 3200:127.0.0.1:3201 $HOST; sleep 3; done" > /tmp/tunnel.log 2>&1 &
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      sleep 2
      if vm "ss -ltnH 'sport = :3200' | grep -q ."; then echo "tunnel open"; exit 0; fi
    done
    cat /tmp/tunnel.log
    echo "::error::the smoke tunnel did not open"
    exit 1
    ;;

  *) echo "usage: remote.sh setup|run|tunnel" >&2; exit 2 ;;
esac
