# 47: 12iD Demo app for iOS, findings

Evidence for [`46-ios-demo-app.md`](46-ios-demo-app.md). So far only reading: nothing has been built or run.

## From this repository (2026-12-23)

| Finding | Where |
|---|---|
| The demo bank's credential definition has the face check set to **required**, and its transfer template asks for one from 5,000 | `21-reference-integration.md`, "The Jubilee tenant on staging" (2026-12-14). Not read again from staging today |
| The iOS SDK has `registerCapture`, `verifyFace` and the capture protocol, but no add-on: "an app cannot pass such a check" | `sdk-ios/docs/integration.md`, "Face checks" |
| The Android add-on is two source files. It reads the session from the platform's `clientConfig` and passes 15-minute AWS credentials to Amazon's screen | `sdk-android/biometrics-aws` |
| The Android app has 2,004 lines of Kotlin, 1,204 of them in `Jubilee.kt` | `wc -l` |
| The app and backend use no push; the app starts every exchange | `reference/README.md`, "What is a stand-in" |
| `smoke-issuer.12id.naziharitsolution.com` forwards every path to port 3200 on the VM, which the smokes tunnel to the Mac. So the demo backend can receive its webhooks (`/webhooks/12id`) there. Only one smoke or demo test can use the port at a time | `infra/env/staging/caddy/staging.caddy` |
| `GET /app` redirects every phone to `APP_DOWNLOAD_URL`, the Android APK | `reference/backend/src/server.ts` |

## From Apple and Amazon (read 2026-12-23)

| Finding | Source |
|---|---|
| Amazon's Swift face-check screen needs iOS 14 or later. It takes a custom credentials provider, so no Amazon sign-in service is needed. The start screen can be switched off | [Amplify UI, Swift Liveness](https://ui.docs.amplify.aws/swift/connected-components/liveness) |
| The camera (front or back) can be chosen for the movement-only challenge, the same rule as on Android | [Customization](https://ui.docs.amplify.aws/swift/connected-components/liveness/customization) |
| Free account: 3 devices, 3 apps per device, and an installed app stops after 7 days | [Compare memberships](https://developer.apple.com/support/compare-memberships/) |
| Paid account: up to 100 devices per product family and membership year, installable by ad hoc distribution | [Devices overview](https://developer.apple.com/help/account/devices/devices-overview/) |
| TestFlight: up to 100 team members, and up to 10,000 outside testers after Apple approves the first build | [TestFlight](https://developer.apple.com/testflight/) |
| Rule 2.2: "Demos, betas, and trial versions of your app don't belong on the App Store – use TestFlight instead", and TestFlight apps "should be intended for public distribution" | [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) |

## Not checked
- The size the AWS libraries add, and whether they build with the prebuilt SDK package (D2).
- That Amazon's screen cannot run in the Simulator. Assumed, because the Simulator has no camera.
- That ad hoc and team-only TestFlight builds skip Apple's review. Apple's pages mention review only for outside testers.
- That iOS restores an app's settings store (`UserDefaults`) from a backup. General knowledge, not tested here. If so, the SDK guide's advice to keep the installation id there has the same weakness and should be corrected.
