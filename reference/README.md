# 12iD reference integration

A complete, small example of what an organisation builds to use 12iD: **a backend** and **an Android app**. It uses only what every customer gets: the platform API with an API key, signed webhooks, the console, and the published SDK.

- `backend/`: about 1,400 lines of TypeScript and a few plain web pages with no dependencies. Run it as it is, or read it and write the same five calls in your own language.
- `android/`: an app that holds the user's credential in the 12iD wallet SDK and approves actions with it.

Guides and the API reference: <https://docs.12id.com>.

## What it does

A bank's app, in two flows that start in the app, and the same approval for requests that start somewhere else.

**1. The user signs in and gets a card.**

```
app                         backend                          12iD
 │ POST /session             │                                │
 │ POST /wallet-token ──────▶│ POST /v1/wallets ─────────────▶│   one wallet per installation
 │ (the SDK opens the wallet with that token)                 │
 │ POST /enrol ─────────────▶│ POST /v1/connections/invitations
 │◀──────── invitationUrl ───│                                │
 │ connect(invitationUrl), expectMessages()  ────────────────▶│
 │                           │◀─ webhook connection completed ─│
 │                           │ POST /v1/credentials/offer ───▶│
 │◀──────────────────────────── the offer ────────────────────│
 │ acceptOffer()  → the card is stored on the phone            │
```

**2. The user sends money and approves it with the card.**

```
 │ POST /actions ───────────▶│ POST /v1/proofs/request ──────▶│
 │ expectMessages()          │                                │
 │◀──────────────────────────── the proof request ────────────│
 │ respondToProofRequest()  ─────────────────────────────────▶│   12iD checks the proof
 │                           │◀─ webhook proof done, verified ─│
 │ GET /actions/:id ────────▶│ "approved"                     │
```

No code is sent by SMS and nothing is typed: the phone proves it holds the card the bank issued, and reveals only what the request names.

**3. Something outside the app asks, and the phone approves.** The bank's website (`/bank`: sign in, then a payment), a staff page (`/staff`: a call centre or a branch confirms who a customer is), a pretend cash machine (`/atm`: cash without a bank card) and a pretend shop (`/shop`: pay at the checkout). Except on the staff page, the customer scans a QR code; typing the customer ID is the backup. The home page (`/`) lists them all.

```
page                        backend                          12iD
 │ POST /web/sign-in ───────▶│ a code, for the QR code         │
app                          │                                │
 │ POST /actions/scan ──────▶│ POST /v1/proofs/request ──────▶│
 │◀── what to ask ───────────│                                │
 │ expectMessages(), respondToProofRequest() ────────────────▶│
 │                           │◀─ webhook proof done, verified ─│
page                         │                                │
 │ GET /web/requests/:id ───▶│ "approved": the page goes on    │
```

With a typed customer ID the backend sends the proof request at once, and the app finds it with `GET /actions/pending`.

## Where to look

| You want to see | File |
|---|---|
| The calls to the 12iD API | `backend/src/platform.ts` |
| Checking a webhook's signature, and what to do on each event | `backend/src/webhooks.ts` |
| The routes an app needs from its backend | `backend/src/server.ts` |
| Requests that start on a web page: the QR code, the time limit, the page's token, the browser session | `backend/src/web.ts`, the pages in `backend/web/` |
| What a backend must remember | `backend/src/store.ts` |
| Deleting a user's account (the app's "Delete my account", or a request by email) | `backend/src/account.ts`, `backend/src/delete-user.ts` |
| The privacy policy and account-deletion pages an app store asks for | `backend/src/pages.ts` (`/privacy`, `/delete-account`) |
| Every SDK call the app makes | `android/app/src/main/java/com/onetwoid/reference/Wallet.kt` |
| The two flows, step by step | `android/app/src/main/java/com/onetwoid/reference/MainViewModel.kt` |
| Adding the SDK to an app | `android/settings.gradle`, `android/app/build.gradle` |

## Things worth copying

- **The app never holds an API key.** It asks its backend; the backend asks 12iD.
- **Everything is asynchronous.** A command returns at once; the result arrives as a webhook. Pass your own id as `externalId` and it comes back on every event (`webhooks.ts`).
- **Webhooks can arrive twice and out of order.** Every handler is safe to repeat, and every command that must not run twice carries an `Idempotency-Key`.
- **Tell the wallet when to look.** The wallet does not poll. When the app asks its backend for something that makes 12iD send a message, it calls `expectMessages()` at the same moment (`Wallet.kt`).
- **A refused request keeps its key.** 12iD remembers the answer to an `Idempotency-Key` for 24 hours, refusals (4xx) included, and the same key with a different body is refused too. Derive the key from what you send, so a corrected request gets a new one (`offerCredential` in `webhooks.ts`).
- **Check your settings against the catalogue at start.** An offer must carry exactly the schema's attributes; a mismatch is otherwise only visible as a card that never arrives (`tenant-check.ts`).
- **Keep the wallet token you were given.** `POST /v1/wallets` shows it once, so call it once per installation and keep the wallet id and token. When the SDK says the token was rejected, `POST /v1/wallets/{id}/token` issues a new one for the same wallet; only a revoked wallet is replaced by a new one (`walletToken()` in `server.ts`).
- **Keep the app's session out of backups, like the wallet.** The wallet cannot be restored (its key is in the phone's Keystore), so anything that names it must not be restored either: here the session token and the installation id (`res/xml/backup_rules.xml`, `data_extraction_rules.xml`). Otherwise a reinstalled app comes back signed in, with an empty wallet.
- **Deleting an account reaches 12id too.** `DELETE /v1/wallets/{id}` revokes the wallet and `POST /v1/connections/{id}/erase` erases the person's exchanges; then delete your own copies (`account.ts`). App stores require an in-app way and a web page.
- **Trust `verified`, nothing else.** An action is approved only by a `proof.state_changed` event with `state: done` and `verified: true`.
- **A QR code names a request, never a customer** (`web.ts`). It holds a random code that works once and for 3 minutes. The customer is whoever scans it with the signed-in app, and the app opens only its own backend's codes (`Backend.kt`).
- **A request from outside needs more care than one the app started** (`web.ts`). Anyone can type someone else's customer ID or send them a picture of a QR code, so one request is open at a time, it ends after 3 minutes, only the page that asked can read the result, and the phone says where the request comes from. The user must still decline what they did not start. Consider a number shown on both screens for your own app: it makes a stranger's request easier to spot.
- **Every wait ends.** A message may never arrive; the app gives up after a time and lets the user try again.

## With a face check

An organisation can require a face check before a card is issued or before a proof is accepted (console, **Biometrics**: per credential definition and per proof template). The user looks at the camera; 12iD checks that a live person is there and that the face matches the photo the organisation holds.

```
app                         backend                          12iD
 │ POST /photo (first sign-in) │  keeps the photo on file      │
 │ POST /enrol, connect …      │ POST /v1/credentials/offer    │
 │                             │   + biometric.referenceImage ▶│
 │◀──────────────────────────── the offer, "face check needed" │
 │ verifyFace()  → the camera screen → passed                  │
 │ acceptOffer() → the card is issued                          │
```

- **Backend:** set `"photoOnFile": true` in `tenant.json`. The backend then sends the user's photo as `biometric.referenceImage` with every offer and proof request (`faceReference` in `webhooks.ts`). 12iD uses it only where the policy requires a check and deletes it once the check is decided.
- **App:** add the face-check add-on for your organisation's vendor next to the SDK and register it once (`build.gradle`, `Wallet.kt`). This app's organisation uses AWS Rekognition, so it carries `holder-sdk-android-biometrics-aws`; each vendor has its own add-on, and the platform tells the SDK which one a check needs. When an offer or a proof request says a check is needed, call `verifyFace` before accepting (`faceCheck` in `MainViewModel.kt`).
- **The photo matters.** The provider compares the live face with the photo on file. A recent, sharp, front-facing photo (this app's first sign-in takes one) works best; a small ID-card photo may not match.
- **Nothing else changes.** The decision is made by 12iD from the provider's result, not by the app: an app that skips the check gets no card and no approval.
- A later sign-in does not issue again: the wallet already holds the card.

### Only for some requests (for example large transfers)

A proof template can require the face check only when a rule holds: console, **Proof templates**, the face-check button, "Require a face check when…", for example `amount ≥ 5000`. The rule lives in the console. The backend does not decide anything; it reports the facts with every request:

```json
"actions": { "transfer": { "proofTemplateId": "…", "faceCheckParams": ["amount"] } }
```

- `faceCheckParams` names the details of the action that the rule is decided from. The backend sends them as numbers in `biometric.params` (`startAction` in `server.ts`), together with the photo, for small and large amounts alike. 12iD applies the rule: a transfer of 1000 is approved without the camera, one of 5000 asks for the face check.
- The parameter names are yours. A rule can use several (`amount ≥ 5000` or `riskScore > 70`); send a yes/no fact as 1 or 0.
- 12iD refuses a request that lacks a number the rule names, so a mistake cannot quietly skip the check. The backend's start-up check (`npm run tenant`) says which names are missing from `faceCheckParams`.
- To change the threshold, change the rule in the console. Nothing is deployed.

## What is a stand-in

Replace these with your own:

- **Sign-in.** `POST /session` takes a name and a shared access code. Yours authenticates a real user.
- **The photo on file.** Where face checks are on, the app takes a photo at the first sign-in (`POST /photo`). You already hold one from your own customer onboarding.
- **The website, the staff page and the cash machine.** They stand for your own channels. The staff page opens with a demo staff ID that it shows itself; your staff sign in as themselves. An unknown customer ID gets an honest error here; a real bank gives the same answer for every number, so that nobody can try them out.
- **The store.** One JSON file. Yours is your database.
- **Push.** While the app is on the screen it asks this backend every 3 seconds whether a request from the website or the staff waits (`checkForAsk` in `MainViewModel.kt`); a closed app finds it when it is opened. Yours should make the phone ring: your backend sends a push when it receives `wallet.sync_requested`, and the app calls the SDK's `sync()` (the SDK guide has the code).

## Run it for your own organisation

### 1. In the 12iD console

1. **Catalogue → Publish schema.** Name it (for example `member-card`, version `1.0`) with the attributes `fullName`, `memberId`, `level`, `birthDate`. The console adds `expiresOn`.
   - The app shows the attributes its skin names (`Skin.kt`); with other names it works, but the card shows them unlabelled or not at all.
   - Do not name an attribute `id`: some wallets cannot store such a credential, and a published schema cannot be changed.
2. **Catalogue → Credential definitions → Publish** for that schema.
3. **Proof templates → New.** One group that uses the schema; disclose `memberId`; add the predicate `level >= 1`. The template's name is what the user's phone shows.
4. **API keys → Create.** Copy the key; it is shown once.
   - For the web pages, three more, each disclosing `memberId` and with `level >= 1`: "Sign in to the website", "Confirm it is you" and "Withdraw cash". For the staff's face-check choice, give the second one the rule "Require a face check when `faceCheck` ≥ 1" (button on the template).
5. **Webhooks → Set endpoint** to `https://<your backend>/webhooks/12id`. Copy the secret; it is shown once.

### 2. The backend

```bash
cd backend
cp env.example .env          # the API key, the webhook secret, an access code of your choice
npm run tenant               # prints your credential definition and template ids
cp tenant.example.json tenant.json   # and put those ids in it
docker compose up -d         # or: npm start  (Node 22.18 or newer; nothing to install)
```

It listens on `127.0.0.1:3700`. Put your HTTPS reverse proxy in front: the app and 12iD's webhooks both need https.

`tenant.json` holds everything tied to the organisation's catalogue:

```json
{
  "credentialDefinitionId": "…",
  "credential": { "validDays": 365, "attributes": { "fullName": "{name}", "memberId": "{memberId}", "level": "2", "birthDate": "19900101" } },
  "photoOnFile": false,
  "actions": { "transfer": { "proofTemplateId": "…" } }
}
```

- `photoOnFile`: `true` when the organisation uses face checks (see "With a face check").
- `actions.<name>.faceCheckParams` (optional): the details a conditional face-check rule is decided from, e.g. `["amount"]` (see "Only for some requests").
- `actions.webSignIn`, `actions.staffCheck` and `actions.cashWithdrawal` (optional) switch on `/bank`, `/staff` and `/atm`. Without them the pages answer 404.
  ```json
  "webSignIn": { "proofTemplateId": "…" },
  "staffCheck": { "proofTemplateId": "…", "faceCheckParams": ["faceCheck"] },
  "cashWithdrawal": { "proofTemplateId": "…", "faceCheckParams": ["amount"] }
  ```
- One attribute per schema attribute, except `expiresOn`, which is computed from `validDays`.
- `{name}` and `{memberId}` come from the signed-in user; anything else is issued as written. A real backend takes every value from its own records.
- **To point the backend at another organisation:** replace `tenant.json`, `PLATFORM_API_KEY` and `WEBHOOK_SECRET`, then `docker compose up -d --force-recreate`.

### 3. The app

```bash
cd android
./gradlew :app:assembleDebug -PbackendUrl=https://<your backend> -PplatformApiUrl=https://api.<your 12id domain> \
  -PgenesisPublicKey=<that environment's genesis key>
```

- Without these three settings the app uses our production, `12id.com`, and its demo. Pass all three together: a wallet accepts only the ledger file signed with the key it was given. A build for staging:
  ```bash
  ./gradlew :app:assembleDebug -PbackendUrl=https://demo.12id.naziharitsolution.com -PplatformApiUrl=https://api.12id.naziharitsolution.com \
    -PgenesisPublicKey="$(tail -1 ../../infra/env/staging/genesis-signing.pub)"
  ```
- A build with another backend, installed over an older one, starts again at sign-in and deletes the old wallet (`Backend.init`, `Wallet.open`): a wallet belongs to one 12id environment.
- The SDK version is one line in `android/gradle.properties`.
- The bank's name, the card's labels and the action's wording are one entry in `Skin.kt`; the screens are `Jubilee.kt`.
- `-PdemoAccessCode=<code>` prints the access code as a hint on the sign-in screens, for a public demo whose users are not told the code. Without it (the default) no hint is shown; the release workflow takes it from the Actions variable `DEMO_ACCESS_CODE`.

### The look

The app is **12iD Demo** (`com.onetwoid.demo`): the screens of **Jubilee Islami Digital Bank**, a made-up bank designed for this demo (`Jubilee.kt`). Sign-in takes the name and the access code; the first sign-in goes on to the photo and the card (with the face check where the organisation uses it). Home shows the balance card, Send money and the other quick actions, and recent transactions; until the card is on the phone, Send money and Pay bills open a "Verify your identity" sheet. **Send money** (recent recipients, quick amounts) is approved on its own screen, then shows the result. Profile has the card, Log out and "Delete my account". The balance, transactions and recent recipients are fixed demo figures; the account number shown is the last four digits of the member ID. A request from the website or the staff opens its own approval screen over Home, with the number both sides show. Controls outside these flows say "Not part of this demo".

Another client's look is another `Skin` entry and one file of screens; `MainViewModel`, `Wallet.kt` and `Backend.kt` stay as they are.

## Checks

```bash
cd backend && npm ci && npm run typecheck && npm test
cd android && ./gradlew :app:assembleDebug
```
