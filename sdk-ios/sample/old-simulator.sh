#!/usr/bin/env bash
# Installs iOS 15.5 or a 16.x for the Simulator on a GitHub runner (macos-15, Xcode 26: Xcode 27 cannot run them), starts
# an iPhone 13 on it and prints its id. Everything else goes to stderr.
#
#   device="$(old-simulator.sh 15.5)"
set -euo pipefail

ios="${1:?usage: old-simulator.sh <iOS version>}"
{
  case "$ios" in
    # Apple still offers iOS 15 only as an installer package, which xcodebuild does not download and which does not know
    # where its files go. 15.0 refuses a Mac this new.
    15.5)
      temp="$(mktemp -d)"
      curl -sSf --retry 3 -o "$temp/runtime.dmg" https://devimages-cdn.apple.com/downloads/xcode/simulators/com.apple.pkg.iPhoneSimulatorSDK15_5-15.5.1.1653527639.dmg
      hdiutil attach -quiet -nobrowse -readonly -mountpoint "$temp/runtime" "$temp/runtime.dmg"
      pkgutil --expand-full "$temp"/runtime/*.pkg "$temp/expanded"
      hdiutil detach -quiet "$temp/runtime"
      rm "$temp/runtime.dmg"
      contents="$(find "$temp/expanded" -maxdepth 5 -type d -name Contents -print -quit)"
      runtimes=/Library/Developer/CoreSimulator/Profiles/Runtimes
      sudo mkdir -p "$runtimes"
      sudo mv "$(dirname "$contents")" "$runtimes/iOS $ios.simruntime"
      sudo chown -R root:wheel "$runtimes/iOS $ios.simruntime"
      ;;
    16.*)
      # The first call after the start of the machine can fail with "Unable to connect to simulator".
      for _ in 1 2 3; do
        xcrun simctl list runtimes
        if xcodebuild -downloadPlatform iOS -buildVersion "$ios"; then break; fi
        sleep 20
      done
      ;;
    *) echo "no way to install iOS $ios here"; exit 2 ;;
  esac
  xcrun simctl list runtimes
  device="$(xcrun simctl create "iOS $ios" 'iPhone 13' "com.apple.CoreSimulator.SimRuntime.iOS-${ios//./-}")"
  xcrun simctl bootstatus "$device" -b | tail -1
} >&2
echo "$device"
