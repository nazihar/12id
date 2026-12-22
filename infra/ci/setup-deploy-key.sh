#!/usr/bin/env bash
# Once, on the owner's machine: gives GitHub Actions its own SSH key for staging (implement/42).
#
#   bash infra/ci/setup-deploy-key.sh
#
# It makes a new key pair, puts the public half on the VM, stores the private half as the Actions secret
# STAGING_DEPLOY_SSH_KEY, and deletes its own copy. It also stores the smoke tenant's id and API key from
# infra/smoke/.biometric-smoke.env. Nothing secret is printed. Running it again
# replaces the key, and is needed after the repository changes between public and private; to take GitHub's
# access away, delete the line ending in "github-actions-staging" from ~ubuntu/.ssh/authorized_keys on the VM.
#
# Needs: gh, signed in (`gh auth login`), and SSH access to staging (~/.ssh/12id_staging_ed25519).
set -euo pipefail

REPO="${REPO:-nazihar/12id}"
VM="${VM_SSH:-ubuntu@123.176.58.72}"
VM_KEY="${VM_SSH_KEY:-$HOME/.ssh/12id_staging_ed25519}"
MARK=github-actions-staging
here="$(cd "$(dirname "$0")" && pwd)"
smoke="$here/../smoke/.biometric-smoke.env"

command -v gh > /dev/null || { echo "install the GitHub CLI first: brew install gh && gh auth login" >&2; exit 1; }
private="$(gh repo view "$REPO" --json isPrivate --jq .isPrivate)"

value() { sed -n "s/^$1=//p" "$smoke" | tail -1 | tr -d "\"'\r\n"; }
if [ ! -f "$smoke" ] || [ -z "$(value TENANT_ID)" ] || [ -z "$(value PLATFORM_API_KEY)" ]; then
  echo "$smoke must hold TENANT_ID and PLATFORM_API_KEY. Nothing was changed." >&2
  exit 1
fi

# Where the secrets go. GitHub's free plan has environments for public repositories only, and ignores their
# rules and secrets in a private one.
#   public:  the `staging` environment: master only, and each run waits for your approval
#   private: repository secrets; starting the workflow by hand is the approval
if [ "$private" = false ]; then
  me="$(gh api user --jq .id)"
  gh api -X PUT "repos/$REPO/environments/staging" --input - > /dev/null <<JSON
{"reviewers":[{"type":"User","id":$me}],"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
JSON
  policies="repos/$REPO/environments/staging/deployment-branch-policies"
  [ "$(gh api "$policies" --jq '[.branch_policies[].name] | index("master") != null')" = true ] ||
    gh api -X POST "$policies" -f name=master > /dev/null
  [ "$(gh api "repos/$REPO/environments/staging" --jq '[.protection_rules[].type] | index("required_reviewers") != null')" = true ] ||
    { echo "GitHub did not keep the approval rule. No key was made." >&2; exit 1; }
  scope=(--env staging)
else
  scope=()
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
ssh-keygen -q -t ed25519 -N '' -C "$MARK" -f "$work/key"

# `restrict` turns off everything a deploy does not need (terminal, agent, X11); the only port it may open on
# the VM is the smoke tunnel's.
line="restrict,port-forwarding,permitlisten=\"localhost:3200\" $(cat "$work/key.pub")"
printf '%s\n' "$line" | ssh -i "$VM_KEY" "$VM" "set -e; umask 077; cd ~/.ssh; cp authorized_keys authorized_keys.prev
  { grep -v ' $MARK\$' authorized_keys.prev || true; cat; } > authorized_keys.new; mv authorized_keys.new authorized_keys"

ssh -i "$work/key" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$here/known_hosts" "$VM" true
gh secret set STAGING_DEPLOY_SSH_KEY --repo "$REPO" ${scope[@]+"${scope[@]}"} < "$work/key"
value TENANT_ID | gh secret set STAGING_SMOKE_TENANT_ID --repo "$REPO" ${scope[@]+"${scope[@]}"}
value PLATFORM_API_KEY | gh secret set STAGING_SMOKE_API_KEY --repo "$REPO" ${scope[@]+"${scope[@]}"}
# A copy left at the other place from before the repository changed visibility would hold the old key.
if [ "$private" = false ]; then
  for name in STAGING_DEPLOY_SSH_KEY STAGING_SMOKE_TENANT_ID STAGING_SMOKE_API_KEY; do
    gh secret delete "$name" --repo "$REPO" > /dev/null 2>&1 || true
  done
fi
echo "Done: GitHub Actions can reach staging."
