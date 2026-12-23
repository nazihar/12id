# iOS holder SDK: plan

**Status:** approved by the owner 2026-12-22, with the recommendations below. S0 (trial build) passed; S1 to S5 done 2026-12-23 (`39-ios-sdk-findings.md`). S6 needs a paid Apple developer account, S7 an iPhone. This is W6 of [`18-phase-9-production.md`](18-phase-9-production.md) (go-live gate).

## Context
- The Mac is here. S5 ran on a temporary iPhone; another one comes later. There is a free Apple account, no paid one.
- The Mac is ready for Simulator work: Apple M5, macOS 27.2, Xcode 27.3, iOS 27.2 Simulator (iPhone 17 and others). It signs for an iPhone with the free account.
- **Goal:** the same wallet as Android (`com.onetwoid.sdk`), with the same functions, events and errors, in Swift. A customer who has integrated one can read the other.
- No platform, mediator or console change is needed. The SDK uses the same routes as Android.

## What we start from
| Part | Source | State |
|---|---|---|
| Wallet framework | `LF-Decentralized-Trust-labs/aries-framework-swift` at `42639b2` (2024-11-07, the latest commit), 9,200 lines, Apache-2.0 | Needs the fixes below |
| Native libraries (Askar, AnonCreds, Indy VDR) | `aries-uniffi-wrappers` `0.2.1`, prebuilt | Same source release as our Android libraries; checksums match the package manifest. **Good for development, not for release:** they declare iOS 15, but their OpenSSL, SQLite and ZeroMQ parts were compiled for iOS 17.2 |

**Trial build (S0), 2026-12-22:** the framework compiles unchanged on Xcode 27.3 / Swift 6.4. Offline tests in the iPhone 17 Simulator: 59 of 60 passed, then 477 of 480 over 8 repeats. All 4 failures are the same one: creating a wallet failed because the database was still locked or gave an I/O error (I15). Flows that need an issuer, a verifier or a ledger were not run.

**The native libraries must be rebuilt before a release** if we support anything older than iOS 17.2, with the same sources and the minimum set to iOS 15. This needs Rust on the Mac, and is repeated only when the upstream version changes. Android needed the same (`sdk-android/native/README.md`).

## Fixes the framework needs
Read from its source on 2026-12-22. "Android" is the matching row in `sdk-android/FORK.md`.

| # | Problem in the Swift framework | Fix | Android |
|---|---|---|---|
| I1 | An invitation without a `label` cannot be read; our mediator sends none | Default to empty | F1 |
| I2 | The DID document is sent without its `@context` at all; Credo checks for one | Send `https://www.w3.org/ns/did/v1` | F2 |
| I3 | A polling timer always starts, and nothing reports that a batch is finished | Interval 0 starts no timer; publish a pickup event | F4, F9 |
| I4 | The HTTP status is logged and ignored: an empty refusal counts as delivered, and a 429 is not retried | Outside 2xx is a failed send; honour `Retry-After` | F10 |
| I5 | Of several restrictions in a proof request, only the last one counts | Join them with `$or` | F11 |
| I6 | The revocation tails file is fetched with a blocking call and never checked against its hash | Async fetch, size limit, hash check, atomic write | F12 |
| I7 | **An offer or proof request is marked answered before the reply is sent.** If the send fails, it is lost to the user | Mark it answered only after the send, one answer at a time. A retry sends the same card request, because after a timeout the organisation may already have it. Let the card come through the mediator instead of the same connection, where a drop loses it. Accept an answer that arrives for a pending item | Same open bug on Android |
| I8 | **A message is removed from the mediator before it is processed.** Storing a card reads the ledger; if that fails, or iOS suspends the app, the card is lost | Save the encrypted message in the wallet first, delete it once handled, replay what is left at the next start | New |
| I9 | Acknowledgements are sent in a detached task whose error is dropped | Report the failure and retry once | New |
| I10 | A reply that arrives before the code starts waiting for it is forgotten, so the wait runs to its 20 s timeout | Keep the early signal | New |
| I11 | Several credentials with revocation are processed in parallel into an unprotected dictionary, which can crash | Collect the results safely | New |
| I12 | The wallet is in `Documents`: included in iCloud backups, and visible if the host app shares files | `Application Support`, excluded from backup | Same as `noBackupFilesDir` |
| I13 | Bluetooth transport is compiled in, although we don't use it. Apple can require every customer's app to explain Bluetooth use | Remove it and its dependency | New |
| I14 | Framework logs go only to Apple's log, not to the customer's `logSink` | Route them through one logger, `Info` by default | F5 |
| I15 | Creating a wallet sometimes fails with "database is locked". Likely cause, not proven: the previous wallet at the same path has not fully closed | Wait for the close; retry creation briefly. Matters for `reset()` followed by `initialize()` | New |
| I16 | A task that is still running when the wallet closes crashes the app: the framework force-unwraps the closed wallet | Throw an error instead | New |
| I17 | The base58 library `Base58Swift` misreads every key that starts with a zero byte, about 1 in 256; that organisation could never be reached. Found by repeating the tests | Our own base58 code; three fewer dependencies | Not affected |
| I18 | Accepting an invitation waits up to 20 s for a reply that only comes when somebody asks the mediator, which is the SDK's job | Let the SDK continue once the request is sent | New |
| I19 | A failed read looks like an empty wallet, and a wrong key like a busy database. The SDK could register a good wallet again, or tell the user it is lost | Separate errors | New |
| I20 | Messages go through a WebSocket first. iOS cuts it when it suspends the app, and a message written into it is lost without an error | HTTP first | New |
| I21 | Without a network a ledger read ends in an internal error, and after a spell offline the ledger connection can stay dead until the app is restarted (Android's F14) | Report it as no network; open the ledger connection again | New |

Not needed on iOS: the bundled Let's Encrypt roots (F8), to be confirmed against staging, and the R8 rules (F6).

## The SDK
- **Location:** `sdk-ios/`, laid out like `sdk-android/` (fork, SDK, sample, docs, `FORK.md`).
- **Name:** module `OneTwoIdSDK`, main type `OneTwoId`. They must differ: a prebuilt Swift library whose module and type share a name fails to import.
- **Minimum:** iOS 15.0, once the native libraries are rebuilt for it. iOS 15 and 16 are then checked in their Simulators on an older GitHub runner (`ci-sdk-ios.yml`), since Xcode 27 cannot run them. Both start the app (2026-12-22). `smoke-sdk-ios.yml` runs cards and proofs on them against staging: 19 of 19 steps on both (2026-12-23).
- **Xcode:** 26 or later for a customer's app, the oldest Apple accepts. The package is built with Xcode 27, and `sdk-ios-package.yml` builds an app on it with 26.0.1. Run it before each release.
- **API:** `async` functions named as on Android; `states` and `events` as an `AsyncStream`, plus a listener; `OneTwoIdError` as an enum with the Android cases. Times are `Date`. Nothing of the framework is public, which the compiler checks. The public functions are listed in `sdk-ios/api/OneTwoIdSDK.api`, and a change of them fails the check until the list is updated.
- **Files:** everything is in one folder in `Application Support`, outside backups and readable after the first unlock, so a push can open the wallet on a locked phone.

| Component | Why it is needed | What it costs |
|---|---|---|
| Fork with I1–I21 | Without I1 and I2 it is not expected to connect to our mediator | We maintain a second fork; upstream has had no commit since November 2024 |
| Wallet key protection | The key that opens the wallet must not leave the phone. It is encrypted by a Secure Enclave key, as Android does with Keystore. The encrypted key is a file beside the wallet, not a keychain entry | Small, and no dependency. No biometric prompt, so a push can open the wallet |
| Rebuilt native libraries | The prebuilt ones are compiled for iOS 17.2 | Rust on the Mac and a build script; no change to the sources |
| Delivery scheduler | On-demand collection, as in Android 0.2.0 | A port with its tests |
| Signed genesis check | A compromised platform cannot point the wallet at another ledger | A port with its tests; Askar already has the signature check |
| Privacy manifest | The App Store asks for one, and the framework and native libraries have none | One file, to be checked again after S3b |
| Sample app | Our test target and the customer's example | A small SwiftUI app |

### Where iOS differs from Android
- **Push.** iOS limits silent pushes and does not deliver them after the user force-quits the app. The guide will recommend a visible push; opening the app always collects what is queued.
- **Background time.** iOS gives about 30 s after a push, and Android's follow-up checks run to 32 s. `awaitDelivery` therefore ends after 22 s by default; the next opening covers the rest. Each pickup and each answer asks iOS for the time to finish, so the app is not suspended halfway.
- **Reinstall.** The wallet's key is not in the iOS keychain, which survives an uninstall. Uninstalling removes the wallet and its key together, as on Android.

## Steps
| Step | Content | Needs | Done when |
|---|---|---|---|
| S0 | Trial build of the unchanged framework | Mac | ✅ 2026-12-22 |
| S1 | Fork with I1–I17, each with a test (I18–I20 were found in S2) | Mac | Tests pass; the Simulator connects to staging's mediator |
| S2 | SDK, unit tests ported from Android, public API check | Mac | ✅ 2026-12-22: same test cases as Android pass |
| S3 | Sample app and `infra/smoke/sdk-ios.ts`, driven through the Simulator | Mac, staging | The steps of `smoke:sdk-android` pass, with simulated pushes, plus I7 and I8 with the network cut |
| S3b | Native libraries rebuilt for iOS 15, and the script that makes the prebuilt package | Mac with Rust | Every object is built for iOS 15 or lower; the package has no coverage code and has its privacy file and Swift module files inside; the S3 smoke passes on it |
| S4 | CI on a macOS runner; integration guide | Cloud | Green on a pull request |
| S5 | iPhone checks | iPhone; a free Apple ID is enough | ✅ 2026-12-23: install, camera QR, Secure Enclave, mobile data, locked phone |
| S6 | Real push, release | Paid Apple account ($99 a year) | First tagged release |
| S7 | Face check: AWS add-on | iPhone | Matches the Android smoke |

**S0 to S4 need neither the iPhone nor the Apple account.** The Simulator has no camera and gives no proof of real push timing or of the hardware key.

## Delivery to customers
One prebuilt package added by URL in Xcode (Swift Package Manager), as Android customers add one Maven dependency.
- **Why prebuilt:** customers do not compile our fork or inherit its dependency versions.
- **Cost:** a small public repository for the package manifest and release files, created by the owner before S6. The library adds about 11 MB to a download (zipped) and 28 MB on the phone.

## Not in the first release
- **Prism face capture:** Prism's own iOS SDK has no capture yet (`30-prism-biometric.md`, F6).
- The iOS version of the 12iD Demo app.
- Bluetooth, wallet backup, Objective-C API, CocoaPods.

## Decided by the owner, 2026-12-22
1. **I8 (save each message before processing it) is in the first release.** It adds a little code to every message, and prevents a lost card. iOS suspends apps more often than Android.
2. **iOS 15 as the minimum**, which means rebuilding the native libraries.
3. **Prebuilt package** as the delivery form.
4. **The first release has no face check;** the AWS add-on follows once the iPhone is here.
