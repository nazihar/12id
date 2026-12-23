# 12iD Demo app for iOS: plan

**Status:** draft 2026-12-23, waiting for the owner's answer. Nothing is built. Evidence: [`47-ios-demo-app-findings.md`](47-ios-demo-app-findings.md).

## Goal
The 12iD Demo app on an iPhone, with the same two flows and the same look as on Android (`reference/android`, version 14):
1. Sign in, take a photo, pass the face check, get the customer card.
2. Send money and approve it with the card. From 5,000 a face check comes first.

It is also the example an iOS customer reads, as the Android app is for Android customers.

## The main point: the face check
The demo bank on staging requires a face check before it issues the card. The iOS SDK has the calls for it (`registerCapture`, `verifyFace`) but no camera add-on yet. **Without the add-on, an iPhone never gets a card from the demo bank, so neither flow works.**

| Option | What you can show | Cost |
|---|---|---|
| **A. Build the AWS add-on with the app** (recommended) | The same demo as on Android, on the same backend and demo bank | One small package (Android's is two files). It is step S7 of [`38-ios-sdk.md`](38-ios-sdk.md), so the work is needed anyway. The camera part can only be tested on an iPhone |
| B. A second demo bank without face checks, for iPhones | Card and transfers, no face check | No add-on, but a second organisation, backend copy, web address and webhook to keep running. Thrown away once A exists |
| C. Switch the face check off at the demo bank | Same as B | Free, but the Android demo loses its face check too |

Both A and B need an iPhone to show it on a phone, so B saves little time. Until then the Simulator on the Mac shows everything except the camera.

## What gets built

| Component | Why it is needed | What it costs |
|---|---|---|
| `reference/ios`, a SwiftUI app | The demo itself | The largest part: Android's is about 2,000 lines, 1,200 of them screens. From then on, each change to the demo is made twice |
| `sdk-ios/biometrics-aws`, the face-check add-on | The demo bank requires it, and so will customers who use AWS | Brings Amazon's `amplify-ui-swift-liveness` and its AWS libraries. Added size is not measured yet; it is measured in D2. Kept outside the core SDK, so customers without face checks do not carry it |
| One build step in `ci-sdk-ios.yml` | An SDK change that breaks the app shows on the pull request | A few minutes per run, on the package that check already builds |

**No change to the platform, the SDK's core or the demo backend's flows.** No other library: the app uses Apple's own networking, camera and icons.

### How it maps to Android

| Android | iOS | Difference |
|---|---|---|
| `Wallet.kt` | `Wallet.swift` | None: the SDK has the same functions |
| `Backend.kt` | `Backend.swift` | Session and installation id go in a file kept out of backups. In Apple's usual settings store a new phone restored from a backup would come up signed in, with an empty wallet (Android had this bug) |
| `MainViewModel.kt` | `DemoModel.swift` | Same steps, waits and messages, including "Your answer could not be sent" with a second try |
| `Skin.kt` | `Skin.swift` | None |
| `Photo.kt` | `Photo.swift` | Apple's camera screen, front camera. The Simulator has no camera, so the debug build picks a picture from the library |
| `Jubilee.kt` | Several files, one per group of screens | Same colours, text and font (Plus Jakarta Sans). Apple's icons instead of Google's. iPhone habits: swipe back, bottom sheet |

- **iOS 15 and later**, like the SDK. iPhone only, portrait, light look, as on Android.
- **App id:** `com.onetwoid.demo` is kept for the company's Apple account. Builds with the free account use `com.onetwoid.demo.phone`.
- **Icon:** the "iD" mark. The full 1·2 iD logo everywhere else.
- **The SDK comes from this repository** (the prebuilt package, as in the sample) until the public package exists (S6 of plan 38). Then it becomes one address.
- **No push.** Both flows start in the app, so none is needed, as on Android.

## Steps

| Step | Content | Needs | Done when |
|---|---|---|---|
| D1 | The app without the camera parts | Mac | Builds; the screens match Android's store screenshots side by side |
| D2 | The AWS add-on, and the photo step | Mac | Builds for iOS 15; its settings reader passes the same tests as Android's; added size is written down |
| D3 | Both flows in the Simulator against staging | Mac, staging | One automated UI test passes: sign in, card, transfer approved, transfer declined, connection cut, log out, delete account |
| D4 | On an iPhone, against the real demo bank | **iPhone**; the free Apple account is enough | Photo, face check for the card, 1,000 without and 5,000 with a face check, a failed and a cancelled face check, delete account |
| D5 | Giving it to other people | **Paid Apple account** ($99 a year) | An iPhone installs it without the Mac |

**D1 to D3 can be done now.** For D3 the demo backend runs on the Mac, connected to the staging test organisation that the SDK tests already use. That organisation needs no face check, so the live demo bank is not touched and nothing is deployed.

**Not proven before D4:** the camera, the face check and how the app feels in the hand.

## Showing it to people

| Way | Needs | Limits |
|---|---|---|
| Simulator on the Mac, shared screen | Nothing | No camera, so no face check |
| Your own iPhone, installed from the Mac | Free Apple account | Stops working after 7 days; then install again. At most 3 iPhones |
| Chosen iPhones (Apple's "ad hoc") | Paid account | Up to 100 iPhones a year, each registered by its id first |
| TestFlight, your own team | Paid account | Up to 100 people who are members of the company's Apple account |
| TestFlight, anyone with a link | Paid account | Up to 10,000 people. Apple reviews it and expects an app meant for public release |
| App Store | Paid account | Apple's rules turn demos away ("use TestFlight instead"). A real 12iD Wallet would be a separate plan |

I suggest your own iPhone first, then ad hoc for clients, because neither waits for Apple's review.

Once there is a download for iPhones, `demo.12id.naziharitsolution.com/app` must send them there: today it gives every phone the Android file. That is a small backend change in D5, with a deploy that needs the owner's word.

## Not in this plan
- Push, other banks' looks, iPad, dark mode.
- Prism face checks (Prism has no iOS capture yet).
- An App Store release.

## Decisions for the owner
1. **Face check:** A, B or C. Recommended: A.
2. **Start D1 to D3 now,** or wait until there is an iPhone. Recommended: now, so that the next iPhone is needed only for D4.
