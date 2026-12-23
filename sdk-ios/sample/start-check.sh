#!/usr/bin/env bash
# Starts the sample app in a Simulator where its backend cannot be reached, so it has no wallet token. Reaching that error
# shows that every library loaded, that Askar made the wallet key and that the Secure Enclave code wrapped it.
#
#   start-check.sh <device id> <Sample.app>
set -euo pipefail

device="${1:?device id}"
xcrun simctl install "$device" "${2:?Sample.app}"
xcrun simctl launch "$device" com.onetwoid.sample
log="$(xcrun simctl get_app_container "$device" com.onetwoid.sample data)/Documents/smoke/app.log"
for _ in $(seq 60); do
  if grep -q 'state=' "$log" 2>/dev/null; then break; fi
  sleep 2
done
cat "$log"
grep -q 'state=failed networkUnavailable' "$log"
sleep 5
xcrun simctl spawn "$device" launchctl list | grep com.onetwoid.sample
