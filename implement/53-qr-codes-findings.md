# QR codes for the demo: findings

Plan: [`52-qr-codes.md`](52-qr-codes.md).

## Q1: built (2026-12-24)
- **Backend:** typecheck clean, 32/32 tests, 3 new: a code works once and only for a signed-in phone with a card; 12iD is asked only after the scan; cancelled and late codes do nothing; a scan replaces what waited on that phone; the shop with a code and with a customer ID.
- **The QR code itself:** 302 codes drawn by `qr.js` were read back correctly by another reader (jsQR), at the smallest and the largest length too.
- **Pages:** clicked through in Chromium against the real backend code with a stand-in for 12iD. The code was read from the picture on the screen and sent as the app would: sign-in, 10,000 in cash, 1,250 in the shop. Also: a code that ran out, the customer ID instead, laptop and phone width.
- **App:** the release build compiles. The scanner's own reading function read the sign-in page's code from a turned, blurred, greyed picture. The new screens were drawn on the build machine and looked at.
- **Size:** the release app is 47.16 MB; app 17 is 47.11 MB.

**Not checked:** a real camera, the camera permission, and the steps after a scan against a real wallet. That is Q4.

## Q2 to Q4: live and on the phone (2026-12-24)
- **Staging:** the demo backend was updated from GitHub; every page answers.
- **App 18:** installed over app 17 on the owner's phone. The sign-in and the card were kept, and Scan opens the camera.
- **The scans:** the owner tested them on their phone and reported "all tested. ok". That is their word: the single scans were not looked up in staging's records, and they did not say whether a code that is not ours was among them.
- **From the test:** the way back to the home page was hard to find, because the link was in small print at the bottom. It is now a bar at the top of every page.
