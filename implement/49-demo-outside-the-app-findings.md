# Demo scenarios that start outside the app: findings

Plan: [`48-demo-outside-the-app.md`](48-demo-outside-the-app.md). The first sections are what the plan was checked against on 2026-12-23, by reading the code on `master` (`0cee12e`). Only the backend's tests were run: typecheck clean, 21/21.

## What the plan rests on

| Fact | Where |
|---|---|
| A proof request needs only a connection and a template; nothing ties it to an app that asked | `POST /v1/proofs/request`, `services/platform-api/src/http/routes/exchanges.ts` |
| The app shows a request only on its own "waiting" screen, and declines leftovers when a transfer starts | `refresh()` and `startAction()`, `MainViewModel.kt` |
| The wallet collects messages when the app comes to the foreground, and does not poll while it stays open | `DeliveryScheduler.onForeground()`; `idlePollInterval = null` in `Wallet.kt` |
| `expectMessages()` makes it look at once, so the app can call it when the backend says something waits | `OneTwoId.kt`; plan 20 measured 1 to 2 s |
| The request carries the template's name but not the amount or our id. The app must get the details from the backend | `ProofRequest`, `Models.kt` |
| A face-check rule can use any number the backend sends; yes/no goes as 1 or 0 | `faceCheckParams`, `reference/README.md` |
| The backend already refuses to start when a template or a rule's number is missing | `tenant-check.ts` |
| `/bank` and `/staff` need no change at the edge: the whole `demo.` host goes to this backend | `infra/env/staging/caddy/staging.caddy` |
| A template can only name the organisation's own credential definitions | `expandTemplate`, `services/platform-api/src/templates.ts` |

## Points to handle when building
1. **Requests never end in the backend today.** An action stays `pending` until the wallet answers. The 3-minute limit is new.
2. **Two payments look the same to the wallet,** because both use "Approve transfer". An old request could appear beside new details. The limits in the plan make that harmless: an ended request can no longer be approved, and the app declines older ones and shows the newest.
3. **`POST /actions` accepts every action in `tenant.json`.** Once website and staff actions are listed there, the app's route must accept only transfers.
4. **A card that cannot answer leaves the request open.** `approveRequest()` shows "Your card cannot answer this request." and sends nothing back. It must decline.
5. **The face check runs before that test,** so a suspended card with an amount from 5,000 asks for the camera first.

## Scenario 4: what is already proven
- The demo bank's credential definition is revocable (`21-reference-integration.md`, "The Jubilee tenant on staging").
- On the owner's phone with the SDK's sample app (`33-credential-revocation-findings.md`, step 5b, SDK 0.4.0): suspension was in force within 5 s, the wallet then offered no card for a request, and after reinstating a proof was verified.
- **Not found:** a record of the same with the Demo app. That is step O1.

## O2 to O4: built (2026-12-23), not on staging or a phone yet

| Part | Where |
|---|---|
| Requests from a page: time limit, number, one at a time, browser and staff sessions | `reference/backend/src/web.ts` |
| The website and the staff page | `reference/backend/web/` |
| Finding, showing and answering such a request | `checkForAsk()` in `MainViewModel.kt`; the screens in `Jubilee.kt`; the wording in `Skin.kt` |

**Checked**
- Backend: typecheck clean, 28/28 tests, 7 of them new (`test/web.test.ts`): approved, declined, cancelled, invalid, another customer's card, too late, a second request, a wrong browser, an unknown customer, the staff ID, both face-check choices, payments below and above 5,000, and pages that are switched off.
- Pages: all three scenarios clicked through in Chromium against the real backend code with a stand-in for 12iD. Reloading a page in the middle of a request frees the phone at once.
- App: the debug and release builds compile against SDK 0.6.5. Its new screens were drawn on the build machine and looked at.

**Not checked:** the app's new steps against a real wallet (that is O6), and scenario 4 on the Demo app (O1).

**Found while building**
1. **Two requests at once could have been mixed up.** A website payment that arrives while the customer approves a transfer in the app would have shown the transfer's details over the payment's request, because the wallet does not show amounts. The backend now refuses the second one, starting a transfer in the app cancels a waiting website request, and the app keeps the first request it shows.
2. **The app never told the backend that a user gave up.** It does now (`POST /actions/:id/cancel`), otherwise a website request would be refused after a cancelled transfer. App 15 does not, so there an unfinished transfer blocks website requests for up to 10 minutes.
3. **A face check that was asked for but not done is shown as such.** If the rule is missing in the console, 12iD does no face check. The staff page then says "Confirmed without a face check" instead of green.
4. **A stopped card is refused before the camera opens,** not after it (point 5 above).

## O5: on staging (2026-12-23)
- The backend with the website went to staging from GitHub (run 51340444355). Both templates exist, and `tenant.json` has both actions. `/bank` and `/staff` answer 200 from outside.
- "Sign in to the website" uses the organisation's default for the face check ("inherit"). That default asks for none (O6).
- The staff page first had a random code in the VM's `.env`. Reading it took a command before every demo, so the owner chose a fixed staff ID that the page shows. The old setting may stay in `.env`: nothing reads it any more.

## O1 and O6: on the owner's phone with Demo app 16 (2026-12-23 and 24)
The app was released before the test, because only a release has the signature that updates the installed app and keeps its card. The owner ran each scenario and reported it done or working. "In the records" is what the demo backend still holds of it.

| Scenario | Owner | In the records (24 December) |
|---|---|---|
| 1. Website sign-in | Worked | Approved, without a face check |
| 2. Staff check without a face check | Done | Approved |
| 2. Staff check with a face check | Done, and repeated on the 24th | None left of the first; the repeat was not looked up |
| 3. Payment of 50,000 | Done | Approved, face check passed; one declined 20 s before it |
| 3. Payment of 1,000 | Done | None left |
| 4. Card suspended, then reinstated | Worked | Two staff checks declined, the next one approved |

The records of the 23rd are gone. Deleting the account in the app removes them, but whether that happened was not checked. So the face check on the staff page rests on the owner's two reports. In scenario 4 the staff page's face check was not ticked, so "refused before the camera opens" was not seen either.

**The console does not show whose card it is.** Exchanges lists our user id, not the customer ID or name. The way to a customer's card is from their newest request: Proof exchanges → Customer activity (now in the runbook).
