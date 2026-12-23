#!/usr/bin/env bash
# Starts the sample app in a Simulator where its backend cannot be reached, so it has no wallet token. Reaching that error
# shows that every library loaded, that Askar made the wallet key and that the Secure Enclave code wrapped it.
#
#   start-check.sh <device id> <Sample.app>
set -euo pipefail

device="${1:?device id}"
app=com.onetwoid.sample
running() { xcrun simctl spawn "$device" launchctl list | grep "$app"; }

xcrun simctl install "$device" "${2:?Sample.app}"
xcrun simctl launch "$device" "$app"
log="$(xcrun simctl get_app_container "$device" "$app" data)/Documents/smoke/app.log"
# Mostly under a minute, but a Simulator that has just started for the first time can be much slower. An app that has
# ended is not waited for.
deadline=$((SECONDS + 420))
until grep -q 'state=' "$log" 2>/dev/null; do
  if ! running >/dev/null; then echo "the app has ended"; break; fi
  if [ "$SECONDS" -ge "$deadline" ]; then echo "no answer from the app in 7 minutes"; break; fi
  sleep 3
done

if ! grep 'state=failed networkUnavailable' "$log" 2>/dev/null; then
  echo "--- the app's log"
  cat "$log" 2>/dev/null || echo "none"
  echo "--- crash reports"
  find "$HOME/Library/Logs/DiagnosticReports" -name 'Sample*' -mmin -20 -exec head -c 6000 {} \; 2>/dev/null || true
  echo "--- the Simulator's log about it"
  xcrun simctl spawn "$device" log show --last 10m --style compact --predicate 'process == "Sample" OR eventMessage CONTAINS "com.onetwoid.sample"' | tail -60
  uptime
  exit 1
fi
cat "$log"
sleep 5
running
