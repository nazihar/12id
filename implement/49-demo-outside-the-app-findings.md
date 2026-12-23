# Demo scenarios that start outside the app: findings

Plan: [`48-demo-outside-the-app.md`](48-demo-outside-the-app.md). Nothing is built yet. This is what the plan was checked against on 2026-12-23, by reading the code on `master` (`0cee12e`). Only the backend's tests were run: typecheck clean, 21/21.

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
6. **The staff code goes into the backend's `.env` on the VM,** like the access code. `set-secret.sh` does not cover it: it writes the platform stacks' encrypted files.

## Scenario 4: what is already proven
- The demo bank's credential definition is revocable (`21-reference-integration.md`, "The Jubilee tenant on staging").
- On the owner's phone with the SDK's sample app (`33-credential-revocation-findings.md`, step 5b, SDK 0.4.0): suspension was in force within 5 s, the wallet then offered no card for a request, and after reinstating a proof was verified.
- **Not found:** a record of the same with the Demo app. That is step O1.
