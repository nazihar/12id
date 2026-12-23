# sdk-ios

The 1·2 iD holder SDK for iOS (iOS 15 and later). Plan: [`implement/38-ios-sdk.md`](../implement/38-ios-sdk.md); evidence: [`39-ios-sdk-findings.md`](../implement/39-ios-sdk-findings.md).

| Folder | What it is |
|---|---|
| `Sources/OneTwoIdSDK` | The SDK: what an app uses is `OneTwoId` and the types beside it. Nothing of the framework is public, which the compiler checks (`internal import`) |
| `Tests/OneTwoIdSDKTests` | Its tests, with a mediator, an issuer and a verifier in memory |
| `native/` | Askar, AnonCreds and Indy VDR, rebuilt for iOS 15 ([`native/README.md`](native/README.md)) |
| `package/` | What customers get: one prebuilt framework, made by `build.sh` |
| `docs/integration.md` | The guide for customers |
| `sample/` | Example app, on the prebuilt framework like a customer's. Its debug build is driven by `infra/smoke/sdk-ios.ts`, against staging, in the Simulator (see the script's header) |
| `api/` | The list of public functions, and the script that checks it |
| `Sources/AriesFramework` | The wallet framework: a vendored fork of `aries-framework-swift`. Every change is in [`FORK.md`](FORK.md) |
| `Tests/AriesFrameworkTests` | Its tests. They need no ledger, mediator or network |

Build and test on a Mac with Xcode, in the simulator:

```sh
cd sdk-ios
native/build.sh          # once per Mac; needs Rust (rustup)
xcodebuild test -scheme holder-sdk-ios -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath DerivedData
```

Then check the public functions (`update` instead of `check` writes the list again):

```sh
api/public-api.py check arm64-apple-ios15.0-simulator "$(xcrun --sdk iphonesimulator --show-sdk-path)" DerivedData/Build/Products/Debug-iphonesimulator
```

`MediatorLiveTest` is skipped unless it gets two single-use mediator invitations (`GET /v1/wallet/mediator-invitation`, one per wallet) in `TEST_RUNNER_MEDIATOR_INVITATIONS`, separated by a space.

## The sample on an iPhone

Connect the iPhone by cable, trust the Mac, switch on Developer Mode (Settings → Privacy & Security), and sign in to Xcode with an Apple ID. A free one is enough, without push: it cannot sign the push entitlement, so the build uses `NoPush.entitlements`.

```sh
cd sdk-ios/sample
xcodebuild build -scheme Sample -destination 'generic/platform=iOS' -derivedDataPath DerivedData \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=<team id> CODE_SIGN_ENTITLEMENTS=NoPush.entitlements PRODUCT_BUNDLE_IDENTIFIER=com.onetwoid.sample.phone
```

Use another app id than `com.onetwoid.sample`, as here: Apple reserves an id for the first account that signs with it.

The first time, the iPhone also asks you to trust the developer (Settings → General → VPN & Device Management). With a free Apple ID the app stops working after seven days. Then run the staging smoke on it, with the phone unlocked and Auto-Lock off: `IPHONE=<id> APP_ID=com.onetwoid.sample.phone APP_PATH=<…/Debug-iphoneos/Sample.app>` before the command in the header of `infra/smoke/sdk-ios.ts`.
