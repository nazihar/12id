# The reference integration on staging (`demo.12id.naziharitsolution.com`)

What it is: `reference/` (a stand-in customer backend and an Android app), described for customers in [`reference/README.md`](../../reference/README.md) and for us in [`implement/21-reference-integration.md`](../../implement/21-reference-integration.md). It is a customer of the platform, not part of it: it is not in the release bundle, is not deployed by `deploy.sh`, and holds no platform secret.

On the VM it lives in `/opt/12id-reference/backend`, with three files that exist only there: `.env`, `tenant.json` and `data/store.json`.

**On production** (`demo.12id.com`, since 2026-12-31) it is set up the same way, with three differences: the site file is
`infra/env/production/caddy/demo.caddy`, `BANK_NAME=Demo Corp` in `.env` (the tenant's name there, chosen by Nazihar), and
`PLATFORM_API_URL=https://api.12id.com`. The deploy user is `12id` with
uid 1002, and the container runs as uid 1000: `sudo install -d -o 1000 -g 1000 -m 0700 data`. The nightly backup leaves this folder out. Its address and login are not in this repository.

## First deployment

1. **The tenant, in the console** (as a customer would; `reference/README.md` "In the 12iD console"):
   - operator: create the tenant (its name is what a wallet sees as the organisation, e.g. `Acme Bank`) and its organisation with an owner;
   - owner: publish the schema and credential definition, create the proof template, create an API key, and set the webhook endpoint to `https://demo.12id.naziharitsolution.com/webhooks/12id`. Keep the key and the secret for step 3.
2. **The code**, from the dev PC (`core.autocrlf=false`: a plain `git archive` on Windows writes CRLF):
   ```bash
   git -c core.autocrlf=false archive HEAD reference/backend | ssh ubuntu@123.176.58.72 \
     'sudo install -d -o ubuntu -g ubuntu /opt/12id-reference && tar -x -C /opt/12id-reference --strip-components=1'
   ```
   The archive holds neither `.env` nor `tenant.json` (both git-ignored), so a later sync never overwrites the VM's.
3. **The settings**, on the VM:
   ```bash
   cd /opt/12id-reference/backend
   install -m 600 env.example .env && nano .env      # PLATFORM_API_URL, APP_DOWNLOAD_URL, CONTACT_EMAIL, BANK_NAME
   ./set-env.sh PLATFORM_API_KEY WEBHOOK_SECRET ACCESS_CODE   # hidden, one by one
   docker run --rm --env-file .env -v "$PWD":/app:ro -w /app node:22.20.0-bookworm-slim node src/tenant-info.ts   # prints the ids
   cp tenant.example.json tenant.json && nano tenant.json
   mkdir -p data && docker compose up -d
   curl -s http://127.0.0.1:3700/healthz             # {"ok":true}
   ```
   - `APP_DOWNLOAD_URL` on production: `https://github.com/nazihar/12id-maven/releases/latest/download/12id-demo.apk`.
     On staging: `https://github.com/nazihar/12id-maven/releases/download/reference-app-v20/12id-demo.apk`, the last
     version that uses staging. From version 21 the app uses production.
   - `data/` must be writable by uid 1000 (`ubuntu` on this VM).
4. **The edge.** The site is in `infra/env/staging/caddy/staging.caddy`. Copy that file to the VM, then validate and reload inside the running container. The site files are a directory mount, so a reload reads the new file and nothing restarts:
   ```bash
   docker exec edge-caddy-1 caddy validate --config /etc/caddy/Caddyfile
   docker exec edge-caddy-1 caddy reload --config /etc/caddy/Caddyfile
   curl -s https://demo.12id.naziharitsolution.com/healthz
   ```

## Checking it end to end without a phone

From `infra/` on the dev PC; a Credo holder stands in for the app. No tunnel is needed.

```bash
REFERENCE_ACCESS_CODE=<the access code> node smoke/reference-credo.ts
```

Each run leaves one user, wallet and connection in the tenant.

## The website, the staff page, the cash machine and the shop

`/bank` (sign-in and payments), `/staff` (customer check) and `/atm` (cash without a bank card) stay off until their templates are set. Once per tenant:

1. In the console, as the tenant's owner, **Proof templates → New**, three times. All use the customer card, disclose `memberId` and require `level >= 1`:
   - "Sign in to the website": no face check;
   - "Confirm it is you": the face-check button, "Require a face check when…", `faceCheck` ≥ 1;
   - "Withdraw cash": the same button, `amount` ≥ 5000.
2. On the VM, in `/opt/12id-reference/backend`: `docker compose run --rm backend node src/tenant-info.ts` prints the new ids. Add them to `actions` in `tenant.json`:
   ```json
   "webSignIn": { "proofTemplateId": "…" },
   "staffCheck": { "proofTemplateId": "…", "faceCheckParams": ["faceCheck"] },
   "cashWithdrawal": { "proofTemplateId": "…", "faceCheckParams": ["amount"] }
   ```
3. Run step 2's command again: it must end with "fits this catalogue". Then `docker compose up -d --force-recreate`.

`/shop` needs nothing of its own: a payment there is a `transfer`.

Do this after the new backend code is on the VM; the old code ignores the extra actions but has no pages.

## Changing the access code

Edit `ACCESS_CODE` in `/opt/12id-reference/backend/.env`, then `docker compose up -d --force-recreate`. People already signed in stay signed in.

## Updating the backend

From GitHub: [`staging-from-github.md`](staging-from-github.md). By hand: run step 2 again, then `docker compose up -d --force-recreate` in `/opt/12id-reference/backend`. Users and their connections are in `data/store.json` and survive.

## Pointing it at another tenant

Replace `tenant.json`, and `PLATFORM_API_KEY` and `WEBHOOK_SECRET` in `.env`; move `data/store.json` aside (its users belong to the old tenant); `docker compose up -d --force-recreate`. Phones use "Delete my account" (Profile) and sign in again.

Before restarting, check the file:

```bash
docker compose run --rm backend node src/tenant-info.ts
```

It lists each credential definition with its schema's attributes and each template, and ends with "tenant.json fits this catalogue" or the list of what does not fit. `credential.attributes` must name exactly the schema's attributes (without `expiresOn`), with no comma after the last one. The backend runs the same check when it starts and refuses to start on a mismatch; `docker compose logs backend` shows the reason in one line.

## Privacy policy and account deletion

Google Play needs both pages; the backend serves them: `https://demo.12id.naziharitsolution.com/privacy` and `/delete-account`. Set `CONTACT_EMAIL` in `.env` (then `docker compose up -d --force-recreate`): the pages give it for questions and for deletion requests from people who no longer have the app. The text is in `reference/backend/src/pages.ts`; change it together with the code.

**In the app**, Profile → "Delete my account" deletes the user here (record, actions, photo), revokes their wallet and erases their connection at 12id, then deletes the wallet on the phone.

**A request by email** (answer within 7 days, as the page promises). The running backend keeps the store in memory, so stop it first:
```bash
cd /opt/12id-reference/backend
docker compose stop backend
docker compose run --rm backend node src/delete-user.ts <customer ID or name>
docker compose start backend
```
A name shared by several users is refused with their customer IDs: ask the person for theirs. Reply when it is done.

A refusal at 12id (an exchange still running answers 409) is logged and does not stop the deletion; the tenant's retention period (90 days by default, console → Data protection) erases what is left.

## Face checks

1. In the console, as the tenant's owner: **Biometrics** → configure the provider (AWS Rekognition: region and role ARN; the tenant's external id must be in the role's trust policy), pass the connection test, switch the gate on.
2. Set the policy to "always require" on the **active** credential definition and on the proof template the backend uses. `docker compose run --rm backend node src/tenant-info.ts` prints the policy of both.
3. In `tenant.json` set `"photoOnFile": true`, then `docker compose up -d --force-recreate`.
4. On a phone that already has a card: "Delete my account" (Profile), then sign in. The app asks for a photo, then for the face check before it adds the card, and again before it approves a transfer.

User photos are in `data/photos/` on the VM (mode 600). Delete a file to make that user take a new one.

**Only for some transfers.** To show a face check that depends on the amount:
1. In `tenant.json`, add `"faceCheckParams": ["amount"]` to the `transfer` action, then `docker compose up -d --force-recreate`. Do this first: once the template has a rule, a request without the number is refused.
2. In the console, on the proof template: the face-check button → "Require a face check when…" → `amount ≥ 5000`.
3. `docker compose run --rm backend node src/tenant-info.ts` prints "conditional, decided from amount" and "fits this catalogue".

A transfer under 5000 is then approved without the camera, and the console's Exchanges list shows "not required" for it. Since 2026-10-11 the demo tenant is set up this way; to go back, set the template to "Always require a face check".

## Releasing the app

One-time: a signing keystore, kept offline, and two Actions secrets in `nazihar/12id`.

```bash
keytool -genkeypair -v -keystore reference-app.jks -alias reference -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=12iD reference app" -storepass "<password>" -keypass "<password>"
base64 -w0 reference-app.jks      # → secret REFERENCE_KEYSTORE_B64; the password → REFERENCE_KEYSTORE_PASSWORD
```

Losing the keystore means phones must uninstall the app before a newer build installs.

Each release: tag `reference-app-vN` on `master` (N = the next whole number) and push the tag. `release-reference-app.yml` builds, signs and attaches `12id-demo.apk` (ARM phones, 64- and 32-bit) and `12id-demo.aab` (the Google Play upload) to a release in `nazihar/12id-maven`. `https://demo.12id.naziharitsolution.com/app` then downloads the APK.

- **The app is 12iD Demo, `com.onetwoid.demo`, since v13** (Jubilee skin only, AWS face checks only). Builds up to v12 were `com.onetwoid.reference` with three skins: a phone that has one keeps it beside the new app; uninstall it.
- **Google Play:** upload `12id-demo.aab`. The reference keystore is the Play upload key; Google Play holds the key the installed app is signed with, so the Play app and the APK from GitHub are signed differently and do not update each other.

- **An SDK update:** change `sdkVersion` in `reference/android/gradle.properties`, then release.
- **From 0.3.0 on,** the SDK checks the genesis signature: add staging's key to the config in `Wallet.kt` (`genesisPublicKeys`), or onboarding fails on staging.

## Running a demo

`https://demo.12id.naziharitsolution.com` lists every scenario with its link, and the app's download. Share that one link.

1. Phone: open `https://demo.12id.naziharitsolution.com/app`, install, sign in with any name and the access code. The card arrives in about 10 seconds.
2. Second screen: the console, signed in as the tenant's owner, on **Exchanges**. Each step on the phone appears there.
3. "Send money" on the phone, approve; the console shows the proof as verified with what was disclosed.
4. **Sign in to internet banking:** on the laptop open `https://demo.12id.naziharitsolution.com/bank` and scan its code with **Scan** in the app (Demo app 18 or newer); approve. The laptop opens the account.
5. **Pay from internet banking:** on that page, "New payment", BDT 50,000. The phone shows the amount and the name, checks the face, and the laptop shows "Payment approved".
6. **Branch or customer care verification:** `https://demo.12id.naziharitsolution.com/staff` with the staff ID shown on the page (`STAFF-1001`). Type the customer ID, ask with or without a face check. The page turns green with the customer's name once they approve.
7. **ATM cash-out:** `https://demo.12id.naziharitsolution.com/atm`. Choose 10,000 and scan the code. The phone shows the amount and checks the face; the page pays out. Under 5,000 there is no face check.
8. **Pay in a shop:** `https://demo.12id.naziharitsolution.com/shop`. Type an amount, scan the code, approve; the checkout shows "Paid". From 5,000 the phone checks the face.
9. **Block a card:** console → Exchanges → **Proof exchanges** → the customer's newest request → **Customer activity** → their credential → **Suspend credential** (never Revoke: it is final). The lists show no name or customer ID, so make a request first and keep this page open. The next approval fails, on the phone and on the pages. **Reinstate** brings it back.
10. To start clean for the next client: "Delete my account" (Profile) on the phone; it also deletes that demo user and photo on the backend.

If the camera does not work, 4, 7 and 8 also take the customer ID (the app's Profile shows it); the request then comes to the open app within a few seconds.

## When something is wrong

| Symptom | Look at |
|---|---|
| `/bank`, `/staff` or `/atm` answers 404 | its action is not in `tenant.json` |
| The page waits and the phone shows nothing | the app must be open, signed in, on Home or a result screen, and version 16 or later |
| "Another request is waiting on this phone" | answer or cancel it in the app; one the app started and never finished clears after 10 minutes |
| "Confirmed without a face check" on the staff page | the template lacks the rule `faceCheck` ≥ 1 |
| Sign-in fails with "access code" | `ACCESS_CODE` in `.env` |
| "Your card did not arrive" | `docker compose logs backend` (a refused platform call is logged there); console → Webhooks → Deliveries for failed deliveries to `demo.` |
| Webhooks answer 401 | `WEBHOOK_SECRET` does not match the endpoint's current secret (rotating it in the console needs the new value here) |
| The backend does not start | its log names the missing setting or the unfilled `tenant.json` |
