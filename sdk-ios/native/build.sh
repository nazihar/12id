#!/usr/bin/env bash
# Builds the three UniFFI wrapper libraries (Askar, AnonCreds, Indy VDR) for iOS from the same pinned sources as
# Android (../../sdk-android/native/versions.env) into out/*.xcframework, which Package.swift uses, and checks that
# every object in them runs on the oldest iOS we support.
#
# Needs a Mac with Xcode, rustup, git, perl and make (OpenSSL is built from source).
#
# Sources and build folders are in /Users/Shared/12id-native (or NATIVE_WORK): the libraries keep the paths they were
# built from, and customers should not read a developer's user name in them.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../../sdk-android/native/versions.env
. "$here/../../sdk-android/native/versions.env"

work="${NATIVE_WORK:-/Users/Shared/12id-native}"
out="$here/out"
# Upstream leaves this unset, so OpenSSL, SQLite and ZeroMQ were compiled for the iOS version of the builder's Xcode.
export IPHONEOS_DEPLOYMENT_TARGET=15.0
device=(aarch64-apple-ios)
simulator=(aarch64-apple-ios-sim x86_64-apple-ios)

mkdir -p "$work"
# The toolchain too: a crate keeps the path of the cargo that built it.
export RUSTUP_HOME="$work/rustup"
rustup toolchain install "$RUST_TOOLCHAIN" --profile minimal >/dev/null
rustup target add --toolchain "$RUST_TOOLCHAIN" "${device[@]}" "${simulator[@]}" >/dev/null
# Downloaded crates too. Only now: rustup looks for itself in this folder.
export CARGO_HOME="$work/cargo"

# --- sources -------------------------------------------------------------------------------------
src="$work/src"
if [ ! -d "$src/.git" ]; then
  git clone --quiet --no-checkout "$UPSTREAM_REPO" "$src"
fi
git -C "$src" fetch --quiet origin "refs/tags/$UPSTREAM_TAG:refs/tags/$UPSTREAM_TAG"
git -C "$src" -c advice.detachedHead=false checkout --quiet --force "$UPSTREAM_COMMIT"
[ "$(git -C "$src" rev-parse "$UPSTREAM_TAG^{commit}")" = "$UPSTREAM_COMMIT" ] \
  || { echo "tag $UPSTREAM_TAG no longer points at $UPSTREAM_COMMIT" >&2; exit 1; }

# --- build ---------------------------------------------------------------------------------------
# framework <folder> <library> <name>: a static framework. Unlike upstream's, its bundle id has no underscore: Xcode 27
# refuses to build an app that embeds one with it.
framework() {
  local target="$1/$3.framework"
  mkdir -p "$target/Headers" "$target/Modules"
  cp "$2" "$target/$3"
  cp "$work/bindings/$3.h" "$target/Headers/"
  cat > "$target/Modules/module.modulemap" <<EOF
framework module $3 {
  umbrella header "$3.h"

  export *
  module * { export * }
}
EOF
  cat > "$target/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>$3</string>
	<key>CFBundleIdentifier</key>
	<string>com.onetwoid.native.$(echo "$3" | tr _ -)</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>$3</string>
	<key>CFBundlePackageType</key>
	<string>FMWK</string>
	<key>CFBundleShortVersionString</key>
	<string>$UPSTREAM_TAG</string>
	<key>CFBundleVersion</key>
	<string>1</string>
	<key>MinimumOSVersion</key>
	<string>$IPHONEOS_DEPLOYMENT_TARGET</string>
</dict>
</plist>
EOF
}

rm -rf "$out" "$work/bindings" "$work/frameworks"
mkdir -p "$out" "$work/bindings"
for crate in askar anoncreds indy-vdr; do
  lib="$(echo "$crate" | tr - _)_uniffi"
  echo "== $crate"
  target="$work/target/$crate"
  for triple in "${device[@]}" "${simulator[@]}"; do
    (cd "$src/$crate" && CARGO_TARGET_DIR="$target" \
      cargo "+$RUST_TOOLCHAIN" rustc --release --locked --lib --crate-type staticlib --target "$triple")
  done

  # The committed Swift bindings must belong to these sources.
  # Most functions are declared in the Rust code: the generator reads them from the library.
  udl="$(ls "$src/$crate"/uniffi/*.udl)"
  (cd "$src/$crate" && CARGO_TARGET_DIR="$target" \
    cargo "+$RUST_TOOLCHAIN" run --quiet --release --locked --bin uniffi-bindgen -- \
      generate "$udl" --language swift --no-format --out-dir "$work/bindings" \
      --lib-file "$target/${device[0]}/release/lib$lib.a")

  folder="$work/frameworks/$lib"
  mkdir -p "$folder/simulator"
  lipo -create $(printf "$target/%s/release/lib$lib.a " "${simulator[@]}") -output "$folder/simulator/lib$lib.a"
  framework "$folder/ios" "$target/${device[0]}/release/lib$lib.a" "${lib}FFI"
  framework "$folder/ios-simulator" "$folder/simulator/lib$lib.a" "${lib}FFI"
  xcodebuild -create-xcframework \
    -framework "$folder/ios/${lib}FFI.framework" \
    -framework "$folder/ios-simulator/${lib}FFI.framework" \
    -output "$out/${lib}FFI.xcframework" >/dev/null
done

# --- verify --------------------------------------------------------------------------------------
fail=0
for binding in Askar/askar_uniffi Anoncreds/anoncreds_uniffi IndyVdr/indy_vdr_uniffi; do
  cmp "$here/bindings/$binding.swift" "$work/bindings/$(basename "$binding").swift" \
    || { echo "bindings/$binding.swift does not match the sources" >&2; fail=1; }
done
for binary in "$out"/*.xcframework/*/*.framework/*FFI; do
  # LC_BUILD_VERSION has "minos", the older LC_VERSION_MIN_IPHONEOS has "version".
  newest="$(otool -arch all -l "$binary" | awk '
    $1 == "cmd" { command = $2 }
    command == "LC_BUILD_VERSION" && $1 == "minos" { print $2 }
    command ~ /^LC_VERSION_MIN_/ && $1 == "version" { print $2 }' | sort -t. -k1,1n -k2,2n | tail -1)"
  printf '%-64s %10d bytes  built for iOS %s\n' "${binary#"$out"/}" "$(stat -f %z "$binary")" "${newest:-unknown}"
  if [ -z "$newest" ] || [ "$(printf '%s\n' "$newest" "$IPHONEOS_DEPLOYMENT_TARGET" | sort -t. -k1,1n -k2,2n | tail -1)" != "$IPHONEOS_DEPLOYMENT_TARGET" ]; then
    echo "$binary needs iOS ${newest:-unknown}; $IPHONEOS_DEPLOYMENT_TARGET is the oldest we support" >&2
    fail=1
  fi
  # Rust's own library is built on a GitHub runner and names that home folder, which is nobody's.
  if [ "$HOME" != /Users/runner ] && grep -q -a -F "$HOME/" "$binary"; then
    echo "$binary names your home folder" >&2
    fail=1
  fi
done
[ "$fail" = 0 ] || { echo "verification FAILED" >&2; exit 1; }
(cd "$out" && find . -type f -name '*FFI' | sort | xargs shasum -a 256 > SHA256SUMS)
echo "OK: $out (SHA256SUMS written)"
