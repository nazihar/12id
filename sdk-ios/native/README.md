# native: Askar, AnonCreds and Indy VDR for iOS

| Part | Source |
|---|---|
| `out/*.xcframework` (git-ignored) | `build.sh` builds them from upstream [`aries-uniffi-wrappers`](https://github.com/LF-Decentralized-Trust-labs/aries-uniffi-wrappers), the same commit, lock files and Rust release as Android (`../../sdk-android/native/versions.env`) |
| `bindings/` (committed) | The Swift code UniFFI generates from those sources, unchanged. `build.sh` fails when it no longer matches |

The Rust sources are upstream's. Only the build is ours:

| Upstream's release | Here | Why |
|---|---|---|
| OpenSSL, SQLite and ZeroMQ compiled for iOS 17.2 | Everything for iOS 15.0 | Our minimum. `build.sh` checks every object |
| Bundle ids with an underscore | Without | Xcode 27 refuses to build an app with them |
| Libraries for Mac apps too | iPhone and Simulator only | Not used |

Run `./build.sh` once per Mac, and again when `versions.env` changes. It needs Xcode and [rustup](https://rustup.rs).
