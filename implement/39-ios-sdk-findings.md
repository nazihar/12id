# 39: iOS SDK, findings

Evidence for the plan in `38-ios-sdk.md`. Unless said otherwise, all runs are on the owner's Mac (Apple M5, macOS 27.2, Xcode 27.3, Swift 6.4.4), in the iPhone 17 Simulator.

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
- `statfs` comes from Askar. The likely user is SQLite, which asks for the type of file system, not for free space. Apple has no reason for that; `E174.1` (enough space to write) is the nearest. SQLite makes the call on every Apple system, whatever its build options, so the entry stays.

## S3: the sample app against staging (2026-12-22)

`infra/smoke/sdk-ios.ts` drives the sample app (`sdk-ios/sample`) in the iPhone 17 Simulator, iOS 27.3. The organisation's side goes through the public API and signed webhooks. All 19 steps passed on commit `481229b`, over two runs (the times below), and again in one unbroken run on `7e1bcfc` with the prebuilt package.

| Step | Result |
|---|---|
| 1 fresh install | Ready after 2.5 s |
| 2 connect | connected |
| 3 expected offer, accepted | offer in the app after 1.9 s; 1 new card |
| 4 offer pushed while the app is open, declined | abandoned |
| 5 the open, idle app | 0 pickups in 60 s |
| 6 offer without a push | collected 1.7 s after opening the app |
| 7 push while another app is in front | collected in the background; a second offer inside the 30 s wake-up pause after 11.6 s, with 1 wake-up |
| 8 proof shared; second one declined | verified; abandoned |
| 9 cards suspended, then reinstated | read as revoked and not offered for a proof; then active and proven |
| 10 offer, connection broken before sending | still pending, accepted again, 1 new card |
| 11 offer, broken after sending, no second try | 1 new card |
| 12 the same, second try at once | 1 new card |
| 13 accepted twice at once | one sent, one `notFound`, 1 new card |
| 14 proof request, broken before sending | still pending, shared again, verified |
| 15 proof request, broken after sending | verified, gone from the list |
| 16 decline, broken before sending | still pending, declined again, abandoned |
| 17 app stopped while it stores a card | the card is there after the next start |
| 18 restart | 7 cards, same mediator connection |
| 19 wallet files gone, invitation already used | Ready after 33 s with a new invitation |

**Pushes are not shown.** The Simulator refuses a silent push ("Notification has no user visible content"), so steps 4 and 7 run the code the app runs on a push. Whether iOS wakes a suspended or stopped app needs the iPhone and Apple's push service (S6).

### Found on the way

| Finding | What was done |
|---|---|
| An app does not read the SDK's `Package.resolved`. Three libraries that `peerdid-swift` brings in came in newer versions, one of which did not compile | All versions are exact in `Package.swift`. Resolving without a lock file gives the tested set |
| Xcode 27.3 refuses to build an app with the prebuilt native libraries: their bundle ids contain an underscore. Building the SDK alone never shows this | Rebuilt libraries with valid ids (S3b). These runs used a patched copy on the Mac |
| A push token needs the `aps-environment` entitlement | In the sample; goes into the guide |
| A card valid until 21 January reads 22 January in Dhaka, because its last day ends at midnight UTC | The sample shows the day in UTC; goes into the guide |

## S3b: native libraries for iOS 15, and the prebuilt package (2026-12-22)

On `7e1bcfc`, with Rust 1.77.2 installed on the Mac for this.

| Check | Result |
|---|---|
| `native/build.sh` | Every object in all three libraries is built for iOS 15.0; the committed Swift bindings match the sources |
| Linker warnings about a newer iOS (982 with upstream's libraries) | 0 |
| Full suite on the rebuilt libraries | 247 passed, 0 failed, 1 skipped (the live test) |
| `package/build.sh` | No coverage code; privacy file and Swift interface inside; nothing needed that is not part of iOS |
| All of it again on `4cae49a`, after the changes below | 247 passed, 0 failed, 1 skipped; package built; 19 of 19 in one run |
| Size for an iPhone | 27.7 MB, **11.0 MB zipped** |
| Sample app on the package | Debug and Release build; the Release app is 11.1 MB zipped |
| `smoke:sdk-ios` on the package | 19 of 19 in one run, all webhook signatures valid |

### Found on the way

| Finding | What was done |
|---|---|
| Xcode embeds the framework of a prebuilt package by itself; the sample's own embed step did it twice | Step removed |
| The framework held 764 strings with the builder's home folder, and with it a user name | Both scripts build in a neutral folder under `/Users/Shared`, Rust included, and fail when a home folder is named. None is left in the binary, the symbols or the interface |
| In a prebuilt library a new enum case would break an app's `switch` | `WalletState`, `ConnectionStatus` and `BiometricOutcome` are fixed for good (`@frozen`); for the others the guide asks for a `default` |
| A Mac with macOS 27 and Xcode 27 cannot run the iOS 15 and 16 Simulators | `ci-sdk-ios.yml` builds the app on one runner and starts it on an older one |

### Ledger reads after a spell offline (I21)

Two faults that Android found on the phone are in the iOS code too, because both use Indy VDR:

- Without a network, the ledger read before an answer failed as an internal error instead of `networkUnavailable`.
- Indy VDR's network thread can end while offline. Every later read then failed until the app was restarted.

`LedgerUnreachableTest` ends the thread in the real library, with a genesis file whose address cannot be connected to. It showed two things that reading the code had not: a request can be sent only once, so the second try needs a new one; and closing or freeing such a pool panics in the library, or waits for ever. The waiting showed only on GitHub's slower Mac; on Linux a pause of one second before the close repeats it. It would have kept a wallet from closing. A pool is therefore never closed; what is left behind is two sleeping threads. With the fix, 6 of 6 pass on Linux, and `WalletCoreTest` 10 of 10. Without keeping the dead pool, the test never finished. In the Simulator on `00be943`: 253 passed, 0 failed, 1 skipped, this test included. Not yet seen: a real spell offline on a phone. `smoke:sdk-ios` on the same code: 19 of 19 in one run.

## S4: the checks on GitHub

`ci-sdk-ios.yml` on GitHub's Intel Macs, Xcode 26.6, iOS 26.5 Simulator, commit `c0abf34`: all tests, the list of public functions, the prebuilt package and the sample on it pass.

**iOS 15 and 16:** the same sample app starts on iOS 15.0, 15.5 and 16.4 in the Simulator: every library loads, Askar makes the wallet key, and the app gets as far as asking for its wallet token. 15.0 was run once, with the version limit in its description raised, because it refuses a Mac newer than macOS 14; the check uses 15.5. Cards and proofs: below.

| Finding | What was done |
|---|---|
| GitHub gave no Apple Silicon Mac in 4 of 6 tries on 2026-12-22, a shortage it names itself | Intel runners. They also run the package's Intel half |
| The runner's home folder is in every build, because Rust's own library was built on such a runner | The check for home folders is skipped there |
| Xcode 26 cannot verify the interface of a dependency whose type is named like its module | That verification is off; ours is checked by the sample |
| Xcode 27 writes `Module::Name` into the package's interface, which apps built with an older Xcode cannot read (191 lines on the Mac) | Switched off, and `package/build.sh` fails when one is left. Tested below |
| Apple offers iOS 15 only as an installer package | The check unpacks it itself |
| `package/build.sh` missed now and then that the compiler can switch `Module::Name` off (`grep -q` with `pipefail`), and its own check then stopped the build | It reads the whole list. The same slip is gone from the check for test-coverage code, where it could have hidden a problem |
| Right after a GitHub Mac starts, Xcode can find no Simulator and refuses to build | The check waits for them first |
| Two pickup tests hung in one run: the tests' clock ran ahead while iOS took its time over the process's first request for background time. The SDK was not at fault: with a pause of 0.3 s there, both hang on Linux too | The clock waits for the pickup to end. With the same pause, 8 of 8 pass |

**Final run on the Mac** (`e30d4f8`, 2026-12-23): 253 tests passed, 0 failed, 1 skipped; package and sample built; `smoke:sdk-ios` 19 of 19 in one run.

**An older Xcode** (`sdk-ios-package.yml`, `b9441d2`): GitHub built the package with Xcode 27.3, 27,739,904 bytes for the iPhone, the same size as on the Mac. The sample builds on it with Xcode 26.0.1, for the Simulator and as a release for the iPhone, and starts on iOS 26.0. So the guide now asks for Xcode 26 instead of 27. An older one is not worth supporting: Apple takes no apps built with it since April 2026.

**Cards and proofs on iOS 15.5 and 16.4** (`smoke-sdk-ios.yml`, run 51328885629, 2026-12-23): `smoke:sdk-ios` on staging, 19 of 19 on each, in one run. The app was the one Xcode 26.0.1 built on the finished package. On GitHub's Intel Mac the first start takes 14 to 19 s, against 2 s on the iPhone.

## S5: on an iPhone (2026-12-23)

iPhone 17 Pro Max, iOS 26.7.1, signed with a free Apple ID (how: `sdk-ios/README.md`). The package was the one built on the Mac with Xcode 27.3 at `d4b4f0e`.

| Check | Result |
|---|---|
| `smoke:sdk-ios` on staging, over the cable (`fed663c`) | 19 of 19 in one run of about 7 minutes. Ready 2.1 s after a fresh start |
| Hardware key | The wallet opens. The SDK stops with an error when there is no Secure Enclave, so its key was used; the log has no line that says so |
| Camera | An invitation of 724 characters scanned from a screen; connected in under half a second |
| By hand over Wi-Fi | A card accepted |
| Mobile data | A proof shared with Wi-Fi off and no cable, sent once and verified. That it was mobile data is the owner's word: the log does not name the network, and the Mac could not reach the phone 38 s later |
| Phone locked, app not running | Started in the background: wallet open 0.06 s after the push code began, waiting offer collected after 0.4 s. The phone had been unlocked once since it was switched on |

Not tested: whether iOS wakes the app for a real push (S6), and the time between a restart and the first unlock.

### Found on the way

| Finding | What was done |
|---|---|
| Uninstalling the last app of a free Apple ID makes iOS forget that its developer is trusted | On an iPhone the smoke installs over the app and lets the debug build delete its own data |
| A free Apple ID cannot sign the push entitlement | `sample/NoPush.entitlements` for such a build |
| `connect` with an invitation that was already used fails as an internal error with the framework's text ("An out of band record with invitation … already exists"). Android has the same check and text | The sample no longer keeps a scanned invitation in its field. The SDKs are unchanged; both should answer the same way, so that is a change of its own |
