#!/usr/bin/env bash
# Runs the staging checks that need no phone, one after the other (implement/42), and writes a table to the
# workflow's summary. A failed check does not stop the ones after it.
#
#   run-smokes.sh all | <name>        names: see ALL
#
# Env: PLATFORM_TENANT_ID and PLATFORM_API_KEY of the biometric smoke tenant (mock provider); the tunnel is open.
# Not here: phone smokes (adb), and reference-credo, which skips itself because the Demo backend asks for a face.
set -uo pipefail

ALL=(console-feedback-check conditional-gate-check approvals-check platform-credo revocation-credo biometric-credo issuance-approval-check)
cd "$(dirname "$0")/.." || exit 1
if [ "${1:?usage: run-smokes.sh all|<name>}" = all ]; then names=("${ALL[@]}"); else names=("$1"); fi
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

printf '| Check | Result | Time |\n|---|---|---|\n' >> "$summary"
failed=0
for name in "${names[@]}"; do
  echo "::group::$name"
  start=$SECONDS
  if timeout --kill-after=10 900 node "smoke/$name.ts"; then result=passed; else result=FAILED; failed=1; fi
  echo "::endgroup::"
  echo "$name: $result"
  echo "| $name | $result | $((SECONDS - start)) s |" >> "$summary"
done
exit "$failed"
