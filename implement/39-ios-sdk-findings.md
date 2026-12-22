# 39: iOS SDK, findings

Evidence for the plan in `38-ios-sdk.md`. All runs are on the owner's Mac (Apple M5, macOS 27.2, Xcode 27.3, Swift 6.4.4), in the iPhone 17 Simulator.

## S0: trial build of the upstream framework (2026-12-22)

- Upstream `42639b25` compiles unchanged. 59 of its 60 offline tests passed; over 8 repeats 477 of 480. All 4 failures: creating a wallet gave "database is locked" (3) or "disk I/O error" (1).
- The prebuilt native libraries (`aries-uniffi-wrappers` 0.2.1; zip checksums match its manifest) contain OpenSSL, SQLite and ZeroMQ objects built for iOS 17.2, although the Rust code is built for iOS 10. They must be rebuilt for iOS 15 (S3b).

## S1: the fork, fixes I1–I17 (2026-12-22)

| Commit | Run | Result |
|---|---|---|
| `6957b21` | Full suite | 124 of 127 passed, 1 skipped. Failures: a received DID document's `@context` was not kept (fixed); a test that needs a running Indy ledger (removed) |
| `a5a3be3` | Full suite | 125 passed, 0 failed, 1 skipped (the live test) |
| `a5a3be3` | Live test against staging's mediator | Passed in 3.1 s |
| `a5a3be3` | Wallet, storage, inbox and delivery tests, 15 times | 494 of 495. No "database is locked" and no "disk I/O error". The one failure is the key bug below |
| `52f35b2` | Full suite from an empty build folder | 129 passed, 0 failed, 1 skipped |
| `52f35b2` | The failing test, 200 times | 200 passed |
| `f8b9f32` | Live test again | Passed in 2.9 s |
| `52ff11a` | Full suite (final I7) | 133 passed, 0 failed, 1 skipped |
| `52ff11a` | Delivery tests, 10 times | 80 passed |
| `241706c` | The 50 tests around the last change (shutdown, declines) | 50 passed |
| `241706c` | Live test again | Passed in 2.9 s |

**What the live test shows.** Two new wallets registered at the staging mediator with their own invitations and connected to each other. Every message between them was forwarded, queued and picked up. One wallet was then stopped and started again without a new invitation. Not shown yet: an organisation, a credential or a proof through staging (S3).

**Issuance, proof and revocation** run between two agents in the Simulator on an in-memory ledger (`FakeLedgerService`) with real AnonCreds objects. The Indy ledger itself is not covered before S3.

### One key in 256 was misread (I17)

- The repeat run failed once in 495 with "undeliverable"; the reason was only logged. With the reason in the error it was `Invalid key data`.
- `Base58Swift` 2.1.7 decodes a leading zero byte as 49. Checked with 40,000 random keys: the 140 that start with zero were all wrong, the other 39,860 right. 60 of the 140 are still valid keys, so a message would go out without an error and nobody could read it.
- An organisation or mediator with such a key could never be reached from that phone, and trying again would not help. Any app on upstream has this bug.
- Replaced by our own base58 code. `Base58Test` packs and unpacks a message with a real key that starts with zero. The failed run did not print its key, so the link to that run is an inference. 200 clean repeats alone would not prove it: the failure was rare enough to be missed.
- Android is not affected by reading its code: its base58 comes from bitcoinj and keeps the zeros.

### A failed send and a lost answer (I7, I8)

- I7 follows the Android plan `40-android-lost-replies.md`; the measurements with Credo are in `41-android-lost-replies-findings.md`. Tested here: a send that fails, a request that arrives although its send failed (with and without a retry), a second tap while the first answer is being sent, and that the app is told about an answer only after it was sent.
- Not shown yet: these cases against staging with a real network cut (S3).
- Shutting down during a pickup lost the messages the mediator had just handed over (found by reading the code after a test log showed "Wallet is not open"). `shutdown()` now waits for them, at most 5 seconds. It follows one pickup at a time, so the SDK must not run two at once.

## S2: the SDK (2026-12-22)

| Commit | Run | Result |
|---|---|---|
| `578414b` | Full suite, SDK (108 tests) and framework (140), in the Simulator | 247 passed, 0 failed, 1 skipped (the live test) |
| `578414b` | Live test against staging's mediator | Passed in 4.3 s |
| `578414b` | Public function list | 201 declarations. The first list was made on Linux, which leaves out `@Sendable`; corrected in three places by the Mac's output. Not run again since |

- `WalletCoreTest` runs the whole SDK against a mediator, an issuer and a verifier in memory, with real wallets and AnonCreds objects: connect, offer, card, restart offline, proof, a send that fails, a double tap, a decline, a lost key, a reset.
- Not shown yet: the SDK itself against staging, a real ledger, a push, and a real Secure Enclave outside the Simulator (S3, S5).
- The SDK also builds on Linux with the native libraries compiled from source and small stand-ins for Apple's modules. That is not in the repository; it made most of the testing possible without the Mac.

### Found on the way

| Finding | What was done |
|---|---|
| A wallet deleted right after it closed could stop halfway, because the closing database removes its own files meanwhile. What was left never opened again. Seen in 2 tests on Linux | I15 extended. No such error in 40 more runs of the wallet tests |
| A failed read of the wallet looked like a new wallet | I19 |
| Accepting an invitation waited for an answer nobody collected | I18 |
| A message written into a WebSocket that iOS has cut is lost without an error | I20. The order is covered by a test; the live log does not name the address used |

### Release build for a device (arm64)

| | Without coverage code | As Xcode's own scheme builds it |
|---|---|---|
| Binary | 31.6 MB | 34.1 MB |
| Stripped | 27.7 MB | 28.7 MB |
| Stripped and zipped | **11.0 MB** | 11.3 MB |

For the packaging script (S3b):
- Xcode's own scheme puts test-coverage code into the release build. `CLANG_ENABLE_CODE_COVERAGE=NO CLANG_COVERAGE_MAPPING=NO` removes it.
- The privacy file ends up in a bundle beside the framework, and the Swift module files are missing. Apple wants the privacy file in the bundle that holds the binary, so both must be put inside.
- The framework's id and version are automatic, and the binary names SDK 15.0 as the one it was linked with, although Xcode 27.3 was used. To be looked at before an App Store upload.
- 982 linker warnings say the prebuilt native libraries were compiled for iOS 17.2, as known from S0.

### Privacy manifest

- The binary uses `stat`, `fstat`, `lstat` (file metadata) and `statfs`, `fstatfs` (disk space), and nothing from Apple's "system boot time" list. The manifest now declares the first two and no longer the third.
- `statfs` comes from Askar. The likely user is SQLite, which asks for the type of file system, not for free space. Apple has no reason for that; `E174.1` (enough space to write) is the nearest. S3b can probably remove the call with an SQLite build option, and then the entry goes too.
