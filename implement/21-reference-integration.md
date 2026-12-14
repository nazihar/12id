# Reference integration: one client backend, one app (plan and status)

**Status (2026-10-10):** the backend is **live on staging at `https://demo.12id.naziharitsolution.com`** (owner go-ahead the same day), with its own tenant, and `smoke:reference-credo` **PASSED** against it. The app is **released as `reference-app-v1`**, downloads from `https://demo.12id.naziharitsolution.com/app`, and **ran the whole flow on the phone** the same day (below). Nothing in the platform or the SDK changed.

| Part | State |
|---|---|
| Backend (`reference/backend`) | built; `tsc` clean, 10/10 tests; **deployed on staging**, healthy |
| Tenant `Acme Bank` on staging | created 2026-10-10: schema `member-card 1.0`, credential definition `9V8saypYnfJrnSodDatDGw:3:CL:2602:default`, template `Approve transfer`, one API key, webhook to `demo.` |
| End to end (`infra/smoke/reference-credo.ts`) | **PASSED** on staging (below) |
| App (`reference/android`) | built; debug and minified release compile against the released SDK 0.2.1 from maven.12id.com; arm64 release 20.8 MB, signed with the reference keystore. **Not run on a phone yet** |
| CI (`ci-reference.yml`) | green on commit `7d1b183` (backend typecheck and tests, app debug build) |
| App release (`release-reference-app.yml`) | **`reference-app-v1` released 2026-10-10**: `/app` redirects to the release in `nazihar/12id-maven` and downloads a 20.8 MB APK, `com.onetwoid.reference` version 1, arm64, signed `CN=12iD reference app` |
| Staging edge site `demo.` | live (Caddy reloaded, certificate issued; the other hosts kept answering) |
| Client README, runbook | `reference/README.md`, `infra/runbooks/reference-demo.md` |

## Why

A client demo needed a stand-in backend on the dev PC behind an SSH tunnel, hand-typed API calls, and a sample app built from source and installed over adb. It was fragile, and nothing shown was code a client could start from.

**Owner decisions (2026-10-10):**
- One backend for a single tenant, simple to point at another tenant.
- One app with a plain use of the SDK; flows start in the app.
- Skins per client later, perhaps with a chooser.
- Kept in this repository under the demo subdomain; moved out later if needed.
- Not mixed into the product: it doubles as the code reference we hand to clients.

## What it is

- **`reference/` is self-contained.** It imports nothing from `services/`, `sdk-android/` or `infra/`, and uses only what a customer gets: the public API with an API key, signed webhooks, the console for setup, and `com.12id:holder-sdk-android` from maven.12id.com.
- **Backend:** Node 22, TypeScript run directly, no dependencies (so no advisories to follow). About 550 lines: `platform.ts` (the 12iD calls), `webhooks.ts` (signature check and what each event does), `server.ts` (routes), `store.ts` (one JSON file), `tenant-info.ts` (prints the ids `tenant.json` needs).
  - Changing the tenant = `tenant.json` (credential definition id, attribute values, a proof template per action) plus the API key and the webhook secret.
  - Routes: `POST /session`, `POST /wallet-token`, `POST /enrol`, `POST /actions`, `GET /actions/:id`, `GET /me`, `POST /webhooks/12id`, `GET /app` (redirect to the APK), `GET /healthz`.
  - The access code at sign-in is the only demo-only part: the app is installable by anyone.
- **App:** `com.onetwoid.reference`, about 730 lines. `Wallet.kt` holds every SDK call; `MainViewModel.kt` the two flows; `Skin.kt` the bank skin as data; `Backend.kt` the calls to our backend.
  - Sign in → the card is offered and accepted → "Send money" → approve → "Transfer approved".
  - Offers and proof requests are shown as dialogs; every wait has a timeout.
- **Hosting:** its own `compose.yml` on the staging VM (`/opt/12id-reference/backend`, the pinned `node:22` base, source mounted read-only), behind one Caddy site. Not in the release bundle, not deployed by `deploy.sh`, no SOPS: its three local files are `.env`, `tenant.json` and `data/store.json`.
- **The organisation's side of a demo is the console** (Exchanges), not a demo page.

## Found while building

1. **A wallet token cannot be re-issued after 24 hours.** `POST /v1/wallets` returns the same wallet with a new token for the same `Idempotency-Key` only while the key is kept (24 h, `docs/api.md`); after that the same call creates a second wallet. The SDK asks the app for the token on every process start, so a backend that follows the guide literally ("always fetch the latest one") creates a new, never-connected wallet each day a phone is used; the hourly sweep revokes them after 7 days. The reference keeps the token it was given and asks again only when the SDK reports a rejection. **Open (platform, owner):** a route that issues a new token for an existing wallet, and a line in the SDK guide. **Released 2026-10-13 as platform `v0.7.0` (staging on `0.7.0-rc.1`):** `POST /v1/wallets/{id}/token`; the guides say to keep the token; the backend's refresh now calls the route (`19-phase-9-production-findings.md`, "v0.7.0").
2. **`.gitignore` ignores `.env*`,** so the backend's template is `env.example`, not `.env.example`.
3. **A sync must never carry the tenant settings** (trap 45 again): `tenant.json` is git-ignored like `.env`; the committed file is `tenant.example.json`, and the backend refuses to start while an id still says `REPLACE`.

4. **A tenant file with a mistake crash-looped the backend with a stack trace** (2026-10-10, the owner's first tenant swap: a comma after the last attribute, and a placeholder `{id}` the backend does not know). `loadTenant` now refuses invalid JSON and unknown placeholders with one line that says what to fix, and `main.ts` prints that line instead of a stack. Tests 11/11.
5. **An attribute named `id` cannot be stored by a Credo-based wallet** (2026-10-10, the owner's new tenant: schema `customer 1.0` with `id` and `expiresOn`).
   - `smoke:reference-credo` failed on that tenant at the point where the holder stores the issued credential (`Error handling message … issue-credential`); the platform had issued it (`credential-issued`). The same check had passed an hour earlier on the `member-card` schema, and the schema is the only difference.
   - Source read, `@credo-ts/core` 0.7.0 `W3cCredentialSubject`: `const { id, ...claims } = options.claims`. Credo keeps AnonCreds credentials in W3C form and takes `id` out of the claims as the subject's identifier.
   - **Not established:** whether the Android SDK (the Kotlin holder) stores such a credential; no phone was attached.
   - **Open (platform, owner):** the schema routes accept `id` as an attribute name. Refusing it at publication, or at least a line in `credential-model.md`, would keep a tenant from publishing a schema some wallets cannot hold. A published schema cannot be changed.
   - **Released 2026-10-13 as platform `v0.7.0` (staging on `0.7.0-rc.1`):** `id` is refused by agent-service, platform-api and the console form, and `credential-model.md` says so.

6. **A tenant file that does not fit the catalogue showed up only as "Your card did not arrive"** (2026-10-10, the owner's swap to schema `customer 3.0`: the new credential definition id with the old schema's attribute).
   - The platform refused every offer (`400 missing attributes: memberId`), the backend answered the connection webhook with 502, and the app waited out its 60 s.
   - **The refusal would have outlived the fix.** The platform keeps a 4xx answer for an `Idempotency-Key` for 24 hours, and the same key with a changed body answers 422. The backend's key was `offer:<user>:<connection>`, so the corrected offer could not be sent under it. The key now covers the offer's content and the attempt number (`offerCredential` in `webhooks.ts`).
   - `POST /enrol` now offers again whenever a connected user has no card on the way (it did so only after `abandoned`), so "Get my card" recovers.
   - **The backend now checks `tenant.json` against the catalogue when it starts** (`tenant-check.ts`: the credential definition exists and is published, the attribute names are exactly the schema's, each template exists) and refuses to start with one line per problem. `npm run tenant` prints the same verdict. If the platform cannot be reached, it starts anyway.
   - After the fix on staging: the platform's webhook retry sent the offer, the phone collected it on its next foreground and shows the card; `smoke:reference-credo` PASSED on the new tenant (which also fits finding 5: the same tenant fails with `id` and passes with `memberId`). Tests 13/13.

## Face check extension (2026-10-10)

**Owner's request:** the first sign-in issues the card after a face check; a later sign-in issues nothing; the proof inside the app is face-checked as well.

- **Tenant MTB on staging** (`24b4ee16-d4c3-4bf0-af74-364a2a191ab9`, the one the backend points at): the owner configured AWS Rekognition (`ap-south-1`, role `12id-biometric-spike-tenant`, connection test `ok`) and set the template `transaction` to required. The active credential definition (`customer 3.0`) was still `inherit`; the requirement had been put on the deprecated `customer 1.0`. It was set to required through the console scope (match 90, liveness 90, 3 attempts), at the owner's request that issuance be checked.
- **Backend:**
  - `tenant.json` gains `photoOnFile`. When true, a user needs a photo before enrolling (`POST /photo`, a JPEG or PNG up to 1 MB, kept in `data/photos/<user>.jpg`, mode 600), and the photo is sent as `biometric.referenceImage` with every offer and proof request. The platform ignores it where no check is required.
  - `GET /me` and sign-in say `photoRequired`; `POST /enrol` answers 409 `photo_required` without a photo; a proof request the platform refuses with 422 `biometric_reference_required` becomes 409 `photo_required` for the app.
  - `biometric.check_completed` is logged with its scores.
  - The start-up check reads the face-check policy of the ids `tenant.json` uses (API key) and refuses to start when one is `required` and `photoOnFile` is not set. `inherit` cannot be judged with an API key (the organisation's default is console only).
  - Tests 16/16 (`test/face-check.test.ts` new).
- **App (version 2):** the AWS add-on `com.12id:holder-sdk-android-biometrics-aws:0.2.1`, registered in `Wallet.kt`; a photo step at the first sign-in (`Photo.kt`: the phone's camera app through a `FileProvider`, the picture turned upright and scaled to 1080 px); the offer and approval dialogs run `verifyFace` first when the SDK reports a pending check. arm64 release 28.1 MB (20.8 MB before the add-on).
- **`smoke:reference-credo`** stops with "SKIPPED" on a backend that uses face checks: a scripted wallet cannot pass one.
- **Released:** `reference-app-v2` (CI green; `/app` serves 29.5 MB).
- **Run on the phone (2026-10-10, Xiaomi, Android 14, mobile data, app version 2 signed with the reference key, real AWS):**

  | Step | Result |
  |---|---|
  | Update over version 1 | installed; the existing card was still there and nothing was issued again |
  | Reset, sign in | the photo step appeared; the camera permission prompt, then the phone's camera app |
  | Photo | saved at the backend (128 KB) |
  | Card | offered with the face check pending; **liveness 99.63, match 99.99997, passed on the first attempt**; issued (`gate_created > session_started > attempt_completed:passed > hold_reached > issued`) |
  | "Send money" | proof request with the face check pending; **liveness 99.63, match 99.99993, passed**; `verified`, action `approved`, only `memberId` disclosed |
  | Time | 58 s from the card offer to the approved transfer, both face checks and the typing included |

  The reset, the sign-in and the permission tap were driven over adb; the photo and both face checks were done by the owner at the phone.
- **Found by that run:** the backend's log line for `biometric.check_completed` printed `undefined`. The event is `{ recordType, recordId, threadId, attempt: { decision, livenessScore, matchScore, … } | null, biometric: { status, attemptsRemaining, … } }`, not a flat object as `docs/api.md` suggests ("with the scores and the decision"). The log line is fixed; **open (docs):** `api.md` should show this event's shape.
- **Not checked:** a failed face check (another person), the locked case after three failures, and the photo step on other phones (the system camera opened on the app's hint, which camera apps may ignore). Both checks reported the same liveness score to six decimals in two separate sessions; not investigated.

## Skins and MTB Neo (2026-10-15, app version 3)

**Owner's request:** the current look stays as the default skin; a second skin copies MTB's own app, MTB Neo, from two screenshots (`mtb/mtb neo/1.webp` log-in, `2.webp` home), with the same flows: the card is issued at log-in, a transfer is approved with it; at the first install the app asks for the skin once and keeps it, so a client never sees the other skins.

- **Up-to-date check first:** the backend needed nothing (no public API change since v0.7.0; the VM's `src/*.ts` have the same hashes as `HEAD`). The app moved from SDK 0.2.1 to **0.2.2** (the AWS add-on follows the tenant's liveness options).
- **Owner's decisions:** the MTB logo is `mtb/mtb neo/neo.webp`; the rest is rebuilt (colour wave drawn in Compose, Material icons, the free font Outfit, the "MTB Neo™" wordmark as text); the card's flower is a simple stand-in. The masked parts are filled with the signed-in user's details: the User ID as the name, the member ID as the account number (`1301 0000 xxxx xxxx`), the face-check photo as the avatar.
- **App:**
  - `Skin.style` selects the screens: `Standard` (`MainActivity.kt`, unchanged) or `MtbNeo` (`MtbNeo.kt`, new). Both drive the same `MainViewModel`, `Wallet.kt` and `Backend.kt`.
  - The choice is in its own preferences file (`skin`), which "Reset this app" leaves alone.
  - The log-out icon ends the session and keeps the installation (`Backend.signOut`), so the next log-in is the same user and nothing is issued again.
  - Sizes and colours were measured from the screenshots (pixel sampling; text scaled by width because Outfit is wider than MTB's font). On the phone the log-in screen lines up with `1.webp` within a few pixels.
- **Found on the phone: Android restored the app's own preferences from cloud backup after a reinstall.** The wallet is excluded from backup, but `reference.xml` (session token, installation id) was not. A reinstalled app therefore came back signed in as the old user with an empty wallet, and waited for a card that was offered on the old wallet's connection (v2 has the same defect). The backup and device-transfer rules now also exclude `reference.xml`, `skin.xml`, `mtb-neo.xml` and `avatar.jpg`, so a reinstall starts clean and asks for the skin again.
- **Run on the phone (Xiaomi, Android 14, release build signed with the reference key, tenant MTB, real AWS):**

  | Step | Result |
  |---|---|
  | Fresh install | the chooser; MTB Neo chosen; the log-in screen |
  | First log-in | photo step, then the card offer with the face check: **liveness 99.63, match 99.9999, passed**; card issued |
  | Home | the user's name, photo and account number; the wave blurred as in the screenshot |
  | MTB Transfer 1000 | no camera (template rule `amount ≥ 5000`); approved; MTB received only the Customer ID |
  | MTB Transfer 5000 | face check: **liveness 99.54, match 99.9999, passed**; approved |
  | Log out, log in | Home at once; the backend logged no new offer |
  | Cold restart | MTB Neo again, no chooser; the Profile tab shows the card (valid until 15 Oct 2027) |

  The owner took the photo and did both face checks; the rest was driven over adb. The default skin was checked on an emulator (chooser → 12iD reference → the old sign-in screen, kept after a restart). Not run on the phone: "Reset this app" (it would delete the demo card).
- **Released:** `reference-app-v3`.

## eJanata skin (2026-11-08)

**Owner's request:** a third skin for Janata Bank, from two screenshots of its app eJanata (`janata/login.webp`, `janata/home.webp`) and its logo (`janata/Janata_Bank_Logo.svg.webp`); the flows stay as in the other skins, only the look changes, as in the screenshots.

- **App:** `SkinStyle.Janata` and `Janata.kt`, built like `MtbNeo.kt` on the same `MainViewModel`, `Wallet.kt` and `Backend.kt`. The logo is `res/drawable-nodpi/janata_logo.webp` (cropped in Compose, as the file has a wide margin); the font is the system's Roboto, as in eJanata; the ribbons at the foot of the log-in screen are drawn in Compose. `detailRows` and `taka` moved from `MtbNeo.kt` to `Skin.kt`, shared by both client skins.
  - Colours and sizes were measured from the screenshots (pixel sampling through Windows' WIC decoder; 1080 px = 392 dp).
  - Log-in: User ID as the name, password as the access code; BN, Signup, Forgot Password and the footer links show "Not part of this demo".
  - Home: the masked parts are filled with the signed-in user: the name in the greeting and as the account title, the member ID as the account number (`01000xxxxxxxx`). "Tap Here" (balance) is not part of the demo. The Transfers tab (not in the screenshots) lists **Janata Bank Transfer**, the demo action, with three other transfer types that are not; the More tab (not in the screenshots) holds the card, log-out and "Reset this app".
  - eJanata stores nothing of its own, so the backup rules need no new entry.
- **Checked on the emulator** (`mtb28`, 1080×2400 at 440 dpi, debug build): the chooser shows eJanata; the log-in screen lines up with `login.webp`; Home, Transfers and More were seen in a throwaway local build that opened on Home with a sample user.
- **Found on the phone: MIUI replaces the system font and drops Medium and Bold** (the wordmark, the tagline, Signup and Forgot Password came out regular). Roboto 2.138 (Regular, Medium, Bold; `res/font/roboto_*.ttf`, about 1 MB; Apache 2.0, `app/Apache-Roboto.txt`) is now bundled, as MTB Neo bundles Outfit.
- **Run on the phone (Xiaomi, Android 14, tenant MTB, real AWS), 2026-11-08:** a debug build installed beside the released v3 app under the id `com.onetwoid.reference.janatatest` (a one-off Gradle init script set `applicationIdSuffix`; nothing in the repo), so the MTB demo card on the phone stayed untouched; uninstalled afterwards.

  | Step | Result |
  |---|---|
  | Fresh install | the chooser; eJanata chosen; the log-in screen as in `login.webp` |
  | First log-in (`Janata Test`) | photo step, then the card offer with the face check: **liveness 99.90, match 99.99998, passed**; card issued (Customer ID 24156325, valid until 8 Nov 2027) |
  | Home | as in `home.webp`, with the user's name and account number `0100024156325` |
  | Janata Bank Transfer 1000 | no camera; approved |
  | Janata Bank Transfer 5000 | face check: **passed** (the same scores to every decimal as the card's check, as seen before with MTB Neo); approved |

  The owner typed the access code, took the photo and did both face checks; evidence from logcat (`12id-sdk`) and the backend's log on the VM.
- **Released:** `reference-app-v4`.

## Not done yet

- **Done 2026-10-10 (owner):** the access code is set on the VM, and the keystore's two Actions secrets are in `nazihar/12id`. The owner's code is four digits, which a stranger with the app could guess within the edge's rate limit in about half an hour; acceptable for staging, to be replaced before the link is handed out widely.
- **Owner, in the operator console:** create the console organisation and an owner account for tenant `Acme Bank`. Without it only operators see the tenant, and operators see personal data masked.
- **Done 2026-10-10:** the first phone run (above). **Still owed:** a relaunch on the next day (still one wallet in the console), and the tenant swap drill.
- **Extensions, each on its own:** the face check (done, version 2); a second skin and a chooser (done, version 3); a flow that starts outside the app (web login by QR, a counter check).
- **Not covered:** a verifier that is a different organisation from the issuer (proof templates resolve only the tenant's own catalogue, `services/platform-api/src/templates.ts`); iOS; push.

## On staging (2026-10-10)

- **Tenant** `eb72d74b-0633-4b00-bf32-8c133b0927c3` (`Acme Bank`), created through the admin route and the console scope inside the platform container. The API key and the webhook secret went straight into the VM's `.env` and were never printed.
- **Backend:** `/opt/12id-reference/backend`, compose project `12id-reference`, `127.0.0.1:3700`, healthy. `.env` and `data/store.json` are mode 600.
- **Edge:** the `demo.` site was added with `caddy validate`, then `caddy reload`, inside the running container. The site files are a directory mount, so a reload reads the new file and nothing restarts. From outside: `/healthz` 200, a webhook without a signature 401, `/app` 302 to the release link, HSTS present; `api.`, `mediator.` and the console still answered.
- **`smoke:reference-credo` PASSED** (a Credo holder stands in for the app; no tunnel, no phone):

  | Check | Result |
  |---|---|
  | Wrong access code | 401 |
  | Two wallet-token requests | one wallet, the same token |
  | Enrol → card | `done` 18.3 s after enrol (the Credo holder's poll cycle, not the SDK's) |
  | Enrol again | already connected, no new invitation |
  | Action | `approved` 6.2 s after the request |
  | Disclosed | only `memberId`, equal to the user's |

  The backend's log shows the three webhooks it acted on: `wallet.sync_requested`, connection completed → offer, proof → approved.
- **Left on staging by the check:** one user, one wallet and one connection in tenant `Acme Bank`.

## On the phone (2026-10-10)

Xiaomi 2109119DI, Android 14, on mobile data; the released `reference-app-v1` APK, downloaded on the phone through `/app` and installed. The owner tapped through the flow; the evidence is the app's log, the backend's log and its store.

| Step | Result |
|---|---|
| Sign in (name and access code) | accepted |
| Wallet | created and mediated; `wallet ready` |
| Card | the offer reached the wallet 5.3 s after `wallet ready`; accepted; the backend shows the credential `done` |
| "Send money" (5000 to Rahim), approve | "Transfer approved"; the backend shows the action `approved` with only `memberId` disclosed, equal to the user's |
| Whole flow | about 35 s from the offer to the approval, taps and typing included |

- The SDK made 24 mediator pickups in the session, all inside its expect windows or on a foreground.
- **The download link:** the owner's first download in the phone's browser hung. It did not reproduce: the phone fetched the APK with curl in 8.6 s (21.8 MB), and Chrome on the phone downloaded it in under 12 s when opened again. Cause not established. Chrome leaves a blank tab after the download starts, which can look like a hang.
- **Not checked yet:** a relaunch on the next day (still one wallet), and the tenant swap drill.

## Verification so far

- Backend: `npm run typecheck`, `npm test` **10/10**: the full flow against a fake platform (sign-in, one wallet for repeated token requests, enrol, one offer for a repeated webhook, action, approval), declined and invalid proofs, a re-offer after an abandoned one, token refresh and a revoked wallet, webhook signatures (wrong secret, old timestamp, two signatures after a rotation), the store after a restart, and the real HTTP client's headers.
- App: `:app:assembleDebug` and `:app:assembleRelease` (R8) build.
- `tenant-info.ts` against staging with an invalid key answers 401 as expected (a read, nothing changed).

## 12iD Demo for Google Play (2026-12-14)

**Owner's decision:** one app, one skin, one backend, one tenant. The app becomes **12iD Demo** (`com.onetwoid.demo`) on Google Play: the Jubilee Islami Digital Bank skin only (a made-up bank), AWS Rekognition face checks only. The MTB Neo and eJanata skins (copies of real banks' apps, which Google Play refuses as impersonation), the skin chooser, the unused plain screens and the Prism add-on are removed; a new client's skin can come back from git or be built fresh. The backend stays one instance, pointed at a new Jubilee tenant on AWS (next step).

**Why these changes, from the Play readiness check (2026-12-13):**
- Prism's SDK brings `com.google.mediapipe:tasks-vision:0.10.14`, whose arm64 library is 4 KB-aligned; Google Play requires 16 KB on 64-bit ABIs for apps targeting Android 15+.
- Google Play takes an AAB. The APK-per-ABI `splits` block made `bundleRelease` fail ("Please disable building multiple APKs when building an Android app bundle"), so it is gone; `ndk.abiFilters` keeps arm64-v8a and armeabi-v7a. Without the filter the SDK's JNA 5.7.0 adds armeabi, x86, x86_64, mips and mips64, and its x86_64 `libjnidispatch.so` is 4 KB-aligned.
- The release workflow attaches `12id-demo.apk` (one APK for ARM phones) and `12id-demo.aab` (the Play upload; the reference keystore is the upload key).

**Still open for Play:** account deletion in the app and at a web link (Reset clears only the phone; the backend keeps the user and the photo), a privacy policy page, the Jubilee tenant on AWS, the Play Console forms.

**Account deletion and the privacy pages (2026-12-14):**
- Backend `DELETE /me` (`account.ts`): `DELETE /v1/wallets/{id}`, `POST /v1/connections/{id}/erase`, then the user's record, actions and photo. A refusal at 12id (409 while an exchange runs, or the platform unreachable) is logged and does not stop it; the tenant's retention period erases the rest. `delete-user.ts` does the same for a request by email (with the backend stopped: the store lives in memory).
- `GET /privacy` and `GET /delete-account` (`pages.ts`), with `CONTACT_EMAIL` from `.env`.
- App: Profile's "Reset this app" became "Delete my account" (backend first, then the SDK's `reset()`; nothing is deleted when the backend cannot be reached; `not_signed_in` counts as already deleted).
- Checked: backend typecheck, tests 21/21 (deletion with a refused erasure, late webhooks after it, both pages, the client's DELETE); app debug and release build. Not deployed, not phone-tested.

**The Jubilee tenant on staging (2026-12-14):** the backend on the VM now serves tenant **Jubilee Islami Digital Bank** `7fea2206-d462-4e09-ae99-6866fc9eeb3e` (DID `7dSxezrLRA2AMuwwTWMNGj`), created with the admin token and the console scope (actor `claude-setup`) inside `platform-platform-api-1`:
- schema `customer 1.0` (`fullName`, `memberId`, `level`, `expiresOn`); credential definition `8e5474a9-4fb3-4fba-a392-26f30da71b7a`, revocable, face check **required**;
- proof template "Approve transfer" `b1b6a507-5ba3-4ed9-94d4-0174c5e5d017`: discloses `memberId`, proves `level >= 1`, face check **conditional** on `amount >= 5000` (`tenant.json` sends `faceCheckParams: ["amount"]`);
- AWS Rekognition (`ap-south-1`, role `12id-biometric-spike-tenant`, `FaceMovementAndLightChallenge`, start screen skipped, front camera); the owner added the tenant's external id `12id-5c7f4478-022d-4c40-91fe-674e47b9852f` to the role's trust policy; connection test `ok`; biometrics on (default policy 90/90, 3 attempts);
- retention: the platform default, 90 days;
- API key "demo backend" and the webhook to `demo.`, written into the VM's `.env` without being printed. `tenant-info.ts`: "tenant.json fits this catalogue".
- The MTB setup is kept on the VM as `.env.mtb-20261214`, `tenant.json.mtb-20261214`, `data/store.mtb-20261214.json`, `data/photos.mtb-20261214/`. MTB's webhook endpoint was removed (owner's go-ahead), so its events no longer reach the demo backend.
- **Owner, in the operator console:** the console organisation for the tenant, owner `onetwoidadmin+demo@gmail.com`.

**Phone test of v13 (2026-12-14, owner's phone, released APK from `/app`, Jubilee tenant):**

| Step | Result |
|---|---|
| Sign in, photo, card | connected and offered 12:14:30; face check passed 12:14:46 (liveness 99.47, match 99.9998); card `done` |
| Send money 1000 | approved without a face check, 12.7 s; disclosed only `memberId` |
| Send money 5000 | face check passed (liveness 98.23, match 99.9996), approved, 23 s |
| Delete my account | the backend's user, actions and photo deleted; at 12iD the connection, the credential and both proofs erased (`GET /v1/erasures`). **Wallet revocation failed:** the client sent DELETE with `content-type: application/json` and no body, which the platform refuses (400). Fixed in `1133b42` (no content type without a body; the client test checks it), deployed; that wallet was revoked by hand. |
