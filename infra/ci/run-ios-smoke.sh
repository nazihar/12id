#!/usr/bin/env bash
# Runs smoke:sdk-ios (infra/smoke/sdk-ios.ts) on one Simulator after the other, and writes a table to the workflow's
# summary. A failure on one iOS version does not stop the next.
#
#   run-ios-smoke.sh <Sample.app> <file with a line "<iOS version> <device id>" for each>
#
# Env: PLATFORM_TENANT_ID, PLATFORM_API_KEY, ONLY (optional); the tunnel is open.
set -uo pipefail

app="${1:?Sample.app}"
devices="$(cat "${2:?devices file}")"
cd "$(dirname "$0")/.." || exit 1
[ -n "${ONLY:-}" ] || unset ONLY # empty would mean "no steps"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

printf '| iOS | Result | Time |\n|---|---|---|\n' >> "$summary"
failed=0
while read -r ios device; do
  echo "::group::iOS $ios"
  start=$SECONDS
  xcrun simctl bootstatus "$device" -b < /dev/null | tail -1
  if SIMULATOR="$device" APP_PATH="$app" APP_LOG_OUT="app-$ios.log" node smoke/sdk-ios.ts < /dev/null; then
    result=passed
  else
    result=FAILED
    failed=1
    # The log is public: message contents, and anything long enough to be a token or an invitation, are left out.
    echo "--- the app's last lines"
    grep -v "{" "app-$ios.log" | tail -80 | sed -E 's/[A-Za-z0-9_=+\/.-]{40,}/<cut>/g'
  fi
  xcrun simctl shutdown "$device" < /dev/null
  echo "::endgroup::"
  echo "iOS $ios: $result"
  echo "| $ios | $result | $((SECONDS - start)) s |" >> "$summary"
done <<< "$devices"
exit "$failed"
