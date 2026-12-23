#!/usr/bin/env bash
# Builds the SDK as customers get it: OneTwoIdSDK.xcframework, one dynamic framework with the wallet framework and the
# native libraries inside, for iPhone and Simulator. Run ../native/build.sh once before.
#
# Builds from a copy in /Users/Shared/12id-package (or PACKAGE_WORK): the framework and its symbols keep the paths they
# were built from, and customers should not read a developer's user name in them.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
sdk="$(dirname "$here")"
version="$(cat "$sdk/VERSION")"
work="${PACKAGE_WORK:-/Users/Shared/12id-package}"
output="$here/OneTwoIdSDK.xcframework"
minimum=15.0

[ -d "$sdk/native/out/askar_uniffiFFI.xcframework" ] || { echo "run native/build.sh first" >&2; exit 1; }
rm -rf "$output" "$work/frameworks"
mkdir -p "$work/src"
rsync -a --delete --exclude '/sample' --exclude '/package' --exclude '/DerivedData*' --exclude '/.build' --exclude '/native/.work' \
  "$sdk/" "$work/src/"

# Swift 6.4 writes names in the interface as Module::Name, which the Xcode of an older app cannot read.
swift_flags='$(inherited) -no-verify-emitted-module-interface'
# Not `grep -q`, here and below: it stops reading at the first match, and with pipefail the broken pipe counts as no match.
if xcrun swiftc -frontend -help-hidden | grep -e '-disable-module-selectors-in-module-interface' >/dev/null; then
  swift_flags="$swift_flags -Xfrontend -disable-module-selectors-in-module-interface"
fi

# slice <folder> <destination> <products folder>
slice() {
  echo "== $1"
  # Xcode's own scheme for a package adds test-coverage code to every configuration.
  # Xcode 26 cannot verify the interface of BaseX, a dependency whose type has the module's own name. Nobody gets that
  # interface; ours is checked by building the sample on the package.
  (cd "$work/src" && xcodebuild build -quiet -scheme holder-sdk-ios -configuration Release -destination "$2" \
    -derivedDataPath "$work/DerivedData" -disableAutomaticPackageResolution \
    BUILD_LIBRARY_FOR_DISTRIBUTION=YES CODE_SIGNING_ALLOWED=NO \
    CLANG_ENABLE_CODE_COVERAGE=NO CLANG_COVERAGE_MAPPING=NO \
    OTHER_SWIFT_FLAGS="$swift_flags")
  local products="$work/DerivedData/Build/Products/$3"
  local framework="$work/frameworks/$1/OneTwoIdSDK.framework"
  mkdir -p "$work/frameworks/$1"
  ditto "$products/PackageFrameworks/OneTwoIdSDK.framework" "$framework"

  # Xcode leaves the module files and the privacy file beside the framework. The binary .swiftmodule files only work with
  # this very compiler, and the private interface names internals; the .swiftinterface files are what an app needs.
  mkdir -p "$framework/Modules/OneTwoIdSDK.swiftmodule"
  find "$products/OneTwoIdSDK.swiftmodule" -type f \( -name '*.swiftinterface' -o -name '*.swiftdoc' \) \
    ! -name '*.private.swiftinterface' ! -name '*.package.swiftinterface' \
    -exec cp {} "$framework/Modules/OneTwoIdSDK.swiftmodule/" \;
  cp "$sdk/Sources/OneTwoIdSDK/PrivacyInfo.xcprivacy" "$framework/"

  plutil -replace CFBundleIdentifier -string com.onetwoid.sdk "$framework/Info.plist"
  plutil -replace CFBundleShortVersionString -string "$version" "$framework/Info.plist"
  plutil -replace CFBundleVersion -string "$version" "$framework/Info.plist"
  plutil -replace MinimumOSVersion -string "$minimum" "$framework/Info.plist"

  # For readable crash reports; not part of the app. Xcode has made it and stripped the binary already.
  ditto "$products/OneTwoIdSDK.framework.dSYM" "$work/frameworks/$1/OneTwoIdSDK.framework.dSYM"
  strip -x "$framework/OneTwoIdSDK"
}

slice ios 'generic/platform=iOS' Release-iphoneos
slice ios-simulator 'generic/platform=iOS Simulator' Release-iphonesimulator
xcodebuild -create-xcframework \
  -framework "$work/frameworks/ios/OneTwoIdSDK.framework" \
  -debug-symbols "$work/frameworks/ios/OneTwoIdSDK.framework.dSYM" \
  -framework "$work/frameworks/ios-simulator/OneTwoIdSDK.framework" \
  -debug-symbols "$work/frameworks/ios-simulator/OneTwoIdSDK.framework.dSYM" \
  -output "$output" >/dev/null

# --- verify --------------------------------------------------------------------------------------
fail=0
problem() { echo "$1" >&2; fail=1; }
for framework in "$output"/*/OneTwoIdSDK.framework; do
  binary="$framework/OneTwoIdSDK"
  name="$(basename "$(dirname "$framework")")"
  for file in PrivacyInfo.xcprivacy Info.plist Modules/OneTwoIdSDK.swiftmodule; do
    [ -e "$framework/$file" ] || problem "$name: $file is missing"
  done
  if otool -arch all -l "$binary" | grep -E '__llvm_(prf|cov)|__LLVM_COV' >/dev/null; then
    problem "$name: test-coverage code"
  fi
  [ "$(otool -arch all -l "$binary" | awk '$1 == "minos" { print $2 }' | sort -u)" = "$minimum" ] || problem "$name: not built for iOS $minimum"
  # Rust's own library is built on a GitHub runner and names that home folder, which is nobody's.
  if [ "$HOME" != /Users/runner ] && grep -r -q -a -F "$HOME/" "$(dirname "$framework")"; then
    problem "$name: names your home folder"
  fi
  # Everything but Apple's own libraries must be inside.
  if otool -arch all -L "$binary" | grep -E '^\t' | grep -v -E '^\t(/usr/lib/|/System/Library/|@rpath/OneTwoIdSDK\.framework/|@rpath/libswift)'; then
    problem "$name: needs a library that is not part of iOS"
  fi
  if grep -h -m 3 -E '[A-Za-z_]::[A-Za-z_]' "$framework"/Modules/OneTwoIdSDK.swiftmodule/*.swiftinterface; then
    problem "$name: the interface has names as Module::Name, which an older Xcode cannot read"
  fi
  # An app cannot build when the interface names a module it does not have.
  if grep -h -E '^(@[a-zA-Z_()]+ )*(public )?import ' "$framework"/Modules/OneTwoIdSDK.swiftmodule/*.swiftinterface \
    | grep -E 'AriesFramework|Askar|Anoncreds|IndyVdr|Semaphore|uniffi'; then
    problem "$name: the interface names internal modules"
  fi
  printf '%-32s %10d bytes, zipped %d\n' "$name" "$(stat -f %z "$binary")" "$(ditto -c -k "$framework" - | wc -c)"
done
[ "$fail" = 0 ] || { echo "verification FAILED" >&2; exit 1; }
echo "OK: $output ($version)"
