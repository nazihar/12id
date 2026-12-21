#!/usr/bin/env bash
# Rebuild the git-ignored staging files that smokes and e2e:staging read, from
# environment variables. For a fresh machine or a cloud session whose
# environment holds the variables below. Writes nothing for a variable that is
# unset, never prints a value, and leaves existing files alone unless FORCE=1.
#
#   bash infra/smoke/restore-staging-files.sh
#
# Variables (staging and dev only):
#   STAGING_SSH_KEY_B64                     -> ~/.ssh/12id_staging_ed25519 (+ Host 12id-staging)
#   CONSOLE_STAGING_API_KEY[_LABEL]         -> console/.staging/api-key[-label].txt
#   CONSOLE_STAGING_E2E_OPERATOR_PASSWORD   -> console/.staging/e2e-operator-password.txt
#   CONSOLE_STAGING_TOTP_SECRET             -> console/.staging/totp-secret.txt
#   CONSOLE_STAGING_OWNER_PASSWORD          -> console/.staging/owner-password.txt
#   CONSOLE_STAGING_OWNER_TOTP_SECRET       -> console/.staging/owner-totp-secret.txt
#   BIOMETRIC_SMOKE_TENANT_ID/_API_KEY      -> infra/smoke/.biometric-smoke.env
#   PHASE7_SMOKE_TENANT_ID/_API_KEY         -> infra/smoke/.phase7-smoke.env
#   PRISM_CHECK_TENANT_ID/_API_KEY          -> infra/smoke/.prism-check.env
#   SPIKE_AWS_REGION/_ACCESS_KEY_ID/_SECRET_ACCESS_KEY -> services/spikes/.aws-spike.env
set -euo pipefail
umask 077

repo=$(cd "$(dirname "$0")/../.." && pwd)
force=${FORCE:-0}
written=()

put() { # put <path> <content>
  local path=$1
  if [[ -e $path && $force != 1 ]]; then return; fi
  mkdir -p "$(dirname "$path")"
  printf '%s\n' "$2" > "$path"
  written+=("${path#"$repo"/}")
}
have() { for name in "$@"; do [[ -n ${!name:-} ]] || return 1; done; }

if have STAGING_SSH_KEY_B64; then
  mkdir -p ~/.ssh && chmod 700 ~/.ssh
  key=~/.ssh/12id_staging_ed25519
  if [[ ! -e $key || $force == 1 ]]; then
    printf '%s' "$STAGING_SSH_KEY_B64" | base64 -d > "$key" && chmod 600 "$key"
    written+=("$key")
  fi
  if ! grep -qs '^Host 12id-staging' ~/.ssh/config; then
    printf '\nHost 12id-staging id-dev\n  HostName 123.176.58.72\n  User ubuntu\n  IdentityFile ~/.ssh/12id_staging_ed25519\n  IdentitiesOnly yes\n  StrictHostKeyChecking accept-new\n  ServerAliveInterval 30\n' >> ~/.ssh/config
    chmod 600 ~/.ssh/config
  fi
fi

s=$repo/console/.staging
have CONSOLE_STAGING_API_KEY && put "$s/api-key.txt" "$CONSOLE_STAGING_API_KEY"
have CONSOLE_STAGING_API_KEY_LABEL && put "$s/api-key-label.txt" "$CONSOLE_STAGING_API_KEY_LABEL"
have CONSOLE_STAGING_E2E_OPERATOR_PASSWORD && put "$s/e2e-operator-password.txt" "$CONSOLE_STAGING_E2E_OPERATOR_PASSWORD"
have CONSOLE_STAGING_TOTP_SECRET && put "$s/totp-secret.txt" "$CONSOLE_STAGING_TOTP_SECRET"
have CONSOLE_STAGING_OWNER_PASSWORD && put "$s/owner-password.txt" "$CONSOLE_STAGING_OWNER_PASSWORD"
have CONSOLE_STAGING_OWNER_TOTP_SECRET && put "$s/owner-totp-secret.txt" "$CONSOLE_STAGING_OWNER_TOTP_SECRET"

m=$repo/infra/smoke
have BIOMETRIC_SMOKE_TENANT_ID BIOMETRIC_SMOKE_API_KEY &&
  put "$m/.biometric-smoke.env" "TENANT_ID=$BIOMETRIC_SMOKE_TENANT_ID"$'\n'"PLATFORM_API_KEY=$BIOMETRIC_SMOKE_API_KEY"
have PHASE7_SMOKE_TENANT_ID PHASE7_SMOKE_API_KEY &&
  put "$m/.phase7-smoke.env" "TENANT_ID=$PHASE7_SMOKE_TENANT_ID"$'\n'"PLATFORM_API_KEY=$PHASE7_SMOKE_API_KEY"
have PRISM_CHECK_TENANT_ID PRISM_CHECK_API_KEY &&
  put "$m/.prism-check.env" "PLATFORM_TENANT_ID=$PRISM_CHECK_TENANT_ID"$'\n'"PLATFORM_API_KEY=$PRISM_CHECK_API_KEY"

have SPIKE_AWS_REGION SPIKE_AWS_ACCESS_KEY_ID SPIKE_AWS_SECRET_ACCESS_KEY &&
  put "$repo/services/spikes/.aws-spike.env" "AWS_REGION=$SPIKE_AWS_REGION"$'\n'"AWS_ACCESS_KEY_ID=$SPIKE_AWS_ACCESS_KEY_ID"$'\n'"AWS_SECRET_ACCESS_KEY=$SPIKE_AWS_SECRET_ACCESS_KEY"

if ((${#written[@]})); then printf 'wrote %s\n' "${written[@]}"; else echo 'nothing to write'; fi
