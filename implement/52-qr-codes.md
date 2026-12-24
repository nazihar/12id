# QR codes for the demo: plan

**Status:** done: live on staging, Demo app 18 released and tested by the owner on their phone (2026-12-24). The owner approved it on 2026-12-24: website sign-in, cash withdrawal and a new shop payment by QR code, with typing the customer ID as the backup. Evidence: [`53-qr-codes-findings.md`](53-qr-codes-findings.md).

## The scenarios

| Scenario | The other screen | On the phone |
|---|---|---|
| Website sign-in (`/bank`) | Shows a code; opens the account | Scan, "Sign in to internet banking?" (app 18 still says "Sign in to the website?") |
| Cash withdrawal (`/atm`) | Choose the amount, then a code; pays out | Scan, "Withdraw cash?" with the amount |
| Shop payment (`/shop`, new) | The checkout shows a code for the amount; then "Paid" | Scan, "Approve payment" with the amount and the shop |

The staff check keeps the customer ID, because it must also work on a phone call. A payment from the signed-in website needs no code: the website already knows the customer.

## How it works
1. The page asks the backend for a code: random, works once, 3 minutes. The QR code is a link to our own backend with that code in it.
2. The app scans it and sends it to the backend, signed in. **Whoever scans is the customer.** Only now is 12iD asked for the proof.
3. From there everything is as before: the approval, the face check from 5,000, the result on the page.

**No change to the platform, the SDK, the console or the server's settings.** A shop payment is a `transfer` to the shop's account, so it uses "Approve transfer" and its rule. The console shows that name for it.

## What gets built

| Component | Why it is needed | What it costs |
|---|---|---|
| **Scan button and camera screen** in the app | The app had no scanner | One app release (18) |
| **ZXing** (`com.google.zxing:core`) | Reads the code on the phone | About 50 KB in the release app, with the new screens. ML Kit, which the SDK's sample uses, adds megabytes and reports usage to Google, which would change the Play data-safety answers |
| **CameraX view** | The camera picture on the screen | Little: the rest of CameraX is in the app for the face check |
| **QR drawing** on the pages | Shows the code | About 100 lines of our own, so that the backend stays without dependencies |
| **Codes in the backend** | A request without a customer until someone scans | One route for the app; the pages' routes stay. In memory: a restart ends the codes on screen |
| **The shop page** | The new scenario | One page. One staging deploy for all |

## What it changes in safety
- **Better:** with a code nobody can send a request to another customer's phone. Typing an ID, the backup, still can.
- **The risk that stays:** someone can send a customer a picture of a sign-in code. The phone then says to approve only if that page is in front of you. A code ends after 3 minutes, but nothing proves where it was scanned.
- The app opens only its own backend's codes and says so for any other.

## The home page
The owner asked on 2026-12-24 for one page with all scenarios, instead of remembering the links. `/` lists them with the app's download, and every page has the same bar at the top that leads back to it. The bar stays on the screen at every step, so nobody has to look for a link at the bottom. It costs one plain page and a staging update, and no app release. It names every scenario, also one whose template an organisation has not set up.

## Steps

| Step | Content | Needs from the owner |
|---|---|---|
| Q1 | Backend, pages, app, tests | Nothing (done) |
| Q2 | Merge, update the demo backend on staging | **Go-ahead** (done) |
| Q3 | Release Demo app 18 | **Go-ahead** (done) |
| Q4 | Scan all three on the phone, and one code that is not ours | The phone (done) |

Demo app 17 keeps working after Q2 with the typed customer ID. It has no scanner.
