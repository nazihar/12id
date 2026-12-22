# sdk-ios

The 1·2 iD holder SDK for iOS (iOS 15 and later). Plan: [`implement/38-ios-sdk.md`](../implement/38-ios-sdk.md); evidence: [`39-ios-sdk-findings.md`](../implement/39-ios-sdk-findings.md).

| Folder | What it is |
|---|---|
| `Sources/AriesFramework` | The wallet framework: a vendored fork of `aries-framework-swift`. Every change is in [`FORK.md`](FORK.md) |
| `Tests/AriesFrameworkTests` | Its tests. They need no ledger, mediator or network |

Build and test on a Mac with Xcode, in the simulator:

```sh
cd sdk-ios
xcodebuild test -scheme holder-sdk-ios -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath DerivedData
```

`MediatorLiveTest` is skipped unless it gets two single-use mediator invitations (`GET /v1/wallet/mediator-invitation`, one per wallet) in `TEST_RUNNER_MEDIATOR_INVITATIONS`, separated by a space.
