# Prism as a face-check provider (MTB theme D): plan

**Update (2026-12-14): Prism 0.8.6** (build `e44b0a5`): Android SDK **`0.6.2`** (`com.12id:prism-sdk-android:0.8.6-e44b0a5`),
no code change and no platform change (Prism's public API is identical; 0.8.3–0.8.6 change only the phone's prompts,
exposure and upload retries). Phone smoke 12/12 on staging; Prism refused the photo attack, but that run failed 8/10 on
staging's network and the owner accepted the evidence. Findings 31, "Prism 0.8.6".

**Update (2026-12-08): Prism 0.8.2** (build `34ccec0`, at Prism's request): Android SDK **`0.6.1`**
(`com.12id:prism-sdk-android:0.8.2-34ccec0`), no code change and no platform change (Prism's public API is identical;
its new reasons and the 3 scans per session need nothing from the adapter). Both phone smokes passed 12/12 on staging
`0.14.1-rc.2` (findings 31, "Prism 0.8.2"). New for Prism: its 0.8.1 "follow the moves" rule refused or retried
genuine scans (F11).

**Update (2026-11-29): Prism 0.8.0** (build `c400cc3`; Prism restarted its numbering after 1.7.0): platform **`v0.14.1`**
(recommended match 70, Prism's own line since 28 November; `test_mode` recorded, not refused, owner) and Android SDK
**`0.6.0`** (`com.12id:prism-sdk-android:0.8.0-c400cc3`, `PrismFaceTheme` for the app's colours), after both phone
smokes passed 12/12 on staging `0.14.1-rc.2` (findings 31, "Prism 0.8.0"). Staging tenants prism-check and MTB at
70/75. Reference app v7 passes each skin's colours and font to Prism. New for F10: 4 of the owner's 10 genuine scans
on 2026-11-29 were held for review on Prism's passive liveness.

**Status (2026-11-21):** **released** as platform `v0.14.0` (the rc.4 commit `32d9dcb`, rc.4's digests) and Android SDK
**`0.5.1`** (`holder-sdk-android-biometrics-prism`, with `com.12id:prism-sdk-android:1.6.0-4af5f57`), after staging ran
`0.14.0-rc.4` and the phone checks passed with Prism 1.6.0 (findings 31). SDK `0.5.0` (released the same day) crashed
minified apps when Prism's camera started; 0.5.1 fixes its R8 rules. The reference demo runs on it (app v6), and
staging tenant MTB uses Prism (60/75). Decision 1 taken as recommended (owner,
2026-11-18). Open: the follow-ups below; the message for Prism's team is `prism/message-to-prism-2026-11-21.md`.

The first version of this plan (2026-11-02) was blocked: Prism's SDK opened the session from the phone with
the API key and the phone's own reference photo, so it could not be a security gate. Prism 1.5 removed that
block. This version replaces the old plan.

## Context
MTB's only Mandatory row, 6.30 ("everything on the bank's premises"), waits only on theme D. Today the one
real face-check provider is AWS Rekognition, so the face video and the reference photo leave the bank. Rows
2.12, 2.42, 4.1 and 6.9–6.11 depend on the same piece.

**Prism is our own separate product (owner, 2026-11-18).** It is self-hosted on the bank's premises next to
12iD. Inside 12iD it is the provider `prism`, named as ours. Its open points (on-premises package, deletion,
retention, distribution) are Prism's team's work and are listed under "Follow-up", not as blockers.

The vendor port was built for this (15-phase-6-biometric.md "Port"): a new vendor is one adapter in
biometric-service plus one Android add-on. platform-api and the console are provider-generic: they read the
provider catalogue and render the configuration form from the adapter's JSON Schema.

## What Prism 1.5.1 offers (read and tested 2026-11-18)
Downloads portal: `https://ekyc-rust.feedquix.com/portal/downloads/` (basic auth; credentials in
`../../prism/messages.txt`). Copies of the documents, checksums verified: `../../prism/portal-1.5.1/`
(`partner-quickstart.md`, `prismid-as-a-service.md`, `INTEGRATION.md`, `CHANGES-1.5.md`). The AAR:
`../../prism/bankvision-sdk-9cf7c2d.aar`.

- **Credential:** an OAuth2 client. `POST /api/v1/oauth2/token` (client credentials, form body) returns a
  bearer token for 10 minutes with `sessions:write sessions:read`. Ours on the UAT server: `client_id` =
  `12iD-v2`, the secret in `messages.txt`. Tested: the token is issued; the old `12iD` partner key is revoked.
- **Open a session (server):** `POST /api/v1/verify/session` with `mode: reference_match`,
  `device_handoff: true`, `user_ref`, and the reference photo (base64, multipart or a presigned link; JPEG or
  PNG, at most 10 MB). Returns `session_id`, `session_token` (30 minutes), `challenge_sequence`,
  `flash_sequence`. Tested: no photo → `400 reference_image_missing`.
- **Phone:** `BankVisionSDK.createIntent(activity, BankVisionSession(sessionToken, baseUrl, locale))`. The SDK
  joins (`POST /verify/session/join`), runs the challenge, uploads and returns. Every call carries
  `x-session-token` only (checked in the AAR's bytecode). The phone never holds a partner credential or the
  reference photo. Prism chooses the challenge and the flash colours; the phone's own account of its result
  does not count.
- **Result (server):** `GET /api/v1/verify/session/{id}` returns `status` (`pending`, `processing`, `passed`,
  `review`, `rejected`, `expired`), `decision` (`pass`/`review`/`reject`), and the `prismid.result.v1`
  document: `user_ref`, `mode`, `score`, `liveness` (`outcome`, `passive_score`, `active_score`),
  `face_match` (`outcome`, `similarity`), `step_up`, `reason_codes`, `flags`, `attempts`. No image and no
  personal data beyond `user_ref`. A session another credential opened answers 404 (tested).
- **Prism's advice:** act on `decision`, not on our own line over `score`; Prism's thresholds may change.
  `review` is not a pass.
- **The SDK as a library:** a raw AAR (3.8 MB, MediaPipe model inside), 15 runtime dependencies listed in
  `INTEGRATION.md` §1, minSdk 24, compileSdk 34, Java 17. No verdict screen of its own. It has its own
  "scan again" screens inside one session.
- **Limits:** opening sessions, a burst of 10 then one every 6 s per credential; per source address, a burst
  of 100 then one a second. `429` when limited.

## Design
biometric-service opens the Prism session and reads the result; the phone only captures. This is the gate's
rule (Biometrics.kt): the add-on only captures, the platform fetches the vendor's result and decides.

```
platform-api ─▶ biometric-service ── token (client id + secret) ──────────────────────▶ Prism
                     │              ── POST /verify/session (reference_match, handoff,
                     │                 reference photo, user_ref = 12id:<checkId>:<attempt>) ─▶
                     │◀── session_id, session_token
 phone ◀── clientConfig {baseUrl: deviceBaseUrl, sessionToken, locale}
 phone ── join, scan, upload (x-session-token only) ─────────────────────────────────▶ Prism
 phone ── complete ─▶ platform-api ─▶ biometric-service ── GET /verify/session/{id} ─▶ Prism
                                         checks user_ref and mode; maps; decides
```

- **The result:**
  - `pending`, `processing` → `pending` (the SDK already retries `result_not_ready` for 15 s);
  - `expired` → `vendor_expired`;
  - `rejected`, `review` → `vendor_failed` (Prism's `review` waits for a person at Prism; our gate does not
    wait);
  - `passed` with `decision: pass` → `ready`, `livenessScore = score × 100`,
    `matchScore = face_match.similarity × 100` (null when `face_match.outcome` is a "no face" outcome).
  - Any other combination, a different `user_ref`, or a `mode` other than `reference_match` → `vendor_failed`
    with the mismatch in `raw`.
  - Our thresholds then apply as for any provider (decision 1).
- **`user_ref` = `12id:<checkId>:<attempt>`.** It binds the Prism session to one attempt of one check, and
  tells Prism nothing about the person.
- **No `notify` contact.** Prism's step-up code needs one. Without it, a scan Prism wants to step up stays at
  `review` and fails our check. We send no phone number or email to Prism.
- **Two base URLs.** `baseUrl` is where biometric-service reaches Prism (on premises, an internal address).
  `deviceBaseUrl` is where phones reach it (the bank's public edge); it defaults to `baseUrl`. On premises the
  phone must reach Prism's join, upload and step-up endpoints, so the bank exposes them as it exposes 12iD's.
- **What we keep:** `raw` holds Prism's `status`, `decision`, `score`, the outcome names, `reason_codes`,
  `flags`, `attempts` and `build`. No image is ever returned to us. `eraseCheck` clears `raw` as it does today.

## Owner decision
1. **Thresholds** (taken as recommended, 2026-11-18). Our default policy is 90/90 (`platform-api/src/biometric/policy.ts`). A Prism pass needs
   only a composite of 0.75 and a match of 0.50, so a tenant on Prism with our defaults would fail many people
   Prism passed. **Recommended:**
   - the adapter declares recommended thresholds (liveness 75, match 60: Prism's face-match line since
     19 November 2026);
   - the console shows them on the policy form and offers "Use the recommended values" when Prism is the
     provider;
   - Prism's `decision: pass` is always required too. A tenant may set stricter thresholds, never looser ones
     than Prism's own decision.

## Work

### P1. biometric-service: the `prism` adapter (~2 d)
- **`src/providers/prism.ts`:**
  - **Configuration:**
    - `baseUrl` (https, or http only to a private address, for on premises);
    - `deviceBaseUrl` (https, optional);
    - `clientId`;
    - `clientSecret` (secret);
    - `locale` (`en`/`bn`).
    - `connectionKeys: ['baseUrl', 'clientId', 'clientSecret']`. `publicConfig` shows `clientSecret` only as
      its last four characters.
  - **Token:** client credentials, cached per tenant and client until 60 s before it expires. A `401` on a
    call clears the cache and retries once.
  - **`testConnection`:**
    - the token, with `sessions:write` and `sessions:read` in its scope;
    - then `GET /verify/session/<random uuid>`, expecting `404`.
    - Opens no session.
  - **`createSession`:** as the design. `clientConfig` = `{ baseUrl: deviceBaseUrl ?? baseUrl, sessionToken,
    locale }`. Never the client secret.
  - **`completeSession`:** as the design.
  - **`matchFaces`:** not used: Prism matches in the session.
  - **Errors:** `429` → `ProviderError('vendor_busy')`; `401`/`403` after the retry → `access_denied`; others
    → `vendor_error`. Prism's message goes to our logs, not to the phone.
- **Port changes (`types.ts`, `biometric.ts`), small:**
  - `createSession` receives the decrypted reference photo. `startSession` opens it and zeroes the buffer after
    the call. AWS and mock ignore it.
  - `probeImage` becomes optional on `ready`. Prism returns no image, so `probeSha256` stays null.
- **Secret fields, kept on edit:** a field marked secret in the schema (`meta({ secret: true })`) may be sent
  empty when the provider stays the same; `putTenantProvider` and `putPendingProvider` then keep the stored
  value. Today no provider has a secret, so this is new.
- **`registry.ts`:** `prism` offered when `BIOMETRIC_ENABLE_PRISM=true` (`config.ts`). The client secret is
  per tenant, so there is no deployment secret.
- **Catalogue:** an optional `recommendedThresholds` on the catalogue entry (`biometric-contract.ts`), set by
  the Prism adapter (decision 1).
- *(built)* `EDGE_CA_FILE` did **not** reach biometric-service: 28 review point 1 wired it into the platform
  stack only. `compose.biometric.yml` now mounts it and sets `NODE_EXTRA_CA_CERTS` the same way.
- *(built)* No transforms in the configuration schema: the console's form is its JSON Schema, which cannot
  represent them (the catalogue would fail). URLs are trimmed where they are used.
- *(built)* `completeSession` also receives `checkId` and `attempt`, for the `user_ref` check.
- *(built)* A secret sent as the masked value `publicConfig` shows (`••••` + last four) also keeps the stored one.
- **Tests:** `test/prism.test.ts` against a fake Prism server (a small HTTP server in the test):
  - the token: issued, cached, refreshed on `401`;
  - the session request: mode, handoff, `user_ref`, the photo, no `notify`;
  - each status and decision mapping, and the ×100 scale;
  - a wrong `user_ref` or mode refused;
  - `429` mapped;
  - the secret never in `publicConfig`, `clientConfig` or the logs;
  - a secret sent empty keeps the stored one.

### P2. Console (~1 d)
- The provider form renders a secret field as a password input, empty on edit, with "leave empty to keep
  the current secret".
- The AWS setup block (external id, role permissions) only when the provider is `aws-rekognition`.
- The policy form shows the provider's recommended thresholds and the "use" button (decision 1).
- Playwright: configure Prism against a fake (the mock-provider pattern), edit without retyping the secret.

### P3. Android: `com.12id:prism-sdk-android` and the add-on (~2–3 d)
- **`com.12id:prism-sdk-android:1.6.0-4af5f57`** *(built: the build in the version; 1.6.0 since 2026-11-21, findings 31)*: Prism's AAR republished
  unchanged, with a POM listing its 15 dependencies, in a Maven layout under
  `sdk-android/third_party/prism/repo` (read by `settings.gradle` for that one module). Android's build cannot
  place a local `.aar` inside a library, so the add-on depends on it by coordinates. The add-on's publish copies
  it into the same repository (`maven.12id.com`); `verifyPrismAar` checks the SHA-256 against Prism's
  `SHA256SUMS` before every build.
- **New module `sdk-android/biometrics-prism`:** `com.12id:holder-sdk-android-biometrics-prism`,
  `PrismFaceCapture : BiometricCapture` (`provider = "prism"`, `version = 1`).
  - It parses `clientConfig` and launches `BankVisionSDK.createIntent(activity, BankVisionSession(...))`
    through a small trampoline activity of its own. `capture` is a suspend call, as in the AWS add-on. The
    token stays in memory, never in an intent extra or saved state.
  - **Results:**
    - `Success`, `LivenessFailed` → `CaptureOutput("{}")`: the platform reads the verdict from Prism;
    - `Cancelled` → `BiometricCancelled`;
    - `Error` → `OneTwoIdException.Internal` with Prism's message;
    - `NeedsIdUpload` cannot happen in `reference_match` → `Internal`.
  - *(built)* **The removal moved to the app's manifest.** A `tools:node="remove"` in the add-on's manifest
    rejects Prism's entries but leaves a bare `<provider>` in the app (no `grantUriPermissions`), which
    crashes the app at start; a `tools:selector` does the same even in the app. The app's own manifest,
    without a selector, removes `LayerBenchActivity` and the dataset `FileProvider` cleanly, and marks the back
    camera not required (Prism declares it required). The integration guide gives the three lines; the sample
    carries them. F9 asks Prism to fix it at the source.
- **Build:**
  - Java 17 target for this module (the AAR's level); the other modules are unchanged;
  - consumer ProGuard rules keeping `com.bankvision.sdk` (the AAR ships none), and *(built)* `-dontwarn` for
    `javax.lang.model`, which MediaPipe's bundled AutoValue processor refers to (R8 fails without it);
  - dependency alignment with the core SDK (okhttp 4.12.0 is the same; coroutines resolves to ours, 1.10.2).
- **APK size** *(built)*: about 17 MB on arm64 release (MediaPipe's library 14 MB, stored uncompressed, and
  Prism's 3.3 MB face model). MediaPipe has no x86_64 library: the scan does not run on x86_64 emulators.
- **Sample:** registers it next to the AWS and mock captures.

### P4. Docs (~½ d)
- `sdk-android/docs/integration.md`: the Prism add-on, its dependencies, size, and camera permission.
- `infra/runbooks/biometric-service.md`: enabling Prism, a tenant's client secret, and the device base URL on
  premises.
- `self-host.md`: Prism next to 12iD on the bank's premises; what the bank exposes to phones.
- `data-protection.md`: what Prism keeps (from Prism's team; see Follow-up).

### P5. Release (~½ d)
- Platform `v0.14.0` (adapter, port, contract, console).
- Android SDK `0.5.0`: the new add-on and `prism-sdk-android` `1.6.0-4af5f57`; `0.5.1` the same day for the add-on's R8 rules. The core SDK is unchanged: the
  `BiometricCapture` port already fits.

## Verification
1. **Unit:** P1 tests; the existing biometric-service, platform-api and SDK tests unchanged; `apiCheck`.
2. **Staging** with a test tenant on Prism's UAT server (`ekyc-rust.feedquix.com`, client `12iD-v2`):
   - console: configure, connection test, recommended thresholds, edit without retyping the secret;
   - on the phone with the sample:
     - the same person passes;
     - another person fails the match;
     - a printed photo and a screen replay fail;
     - cancel;
     - attempts used up → locked;
   - the server refuses a Prism session from another attempt (`user_ref`), by a direct call to
     biometric-service;
   - the client secret appears in no log (`docker logs`, platform-api audit).
3. **Regression:** `smoke:biometric-credo` 30/30 (mock), the AWS phone smoke, `e2e:staging`.
4. **Reference app:** register the Prism capture in the MTB skin and check one enrolment on the phone. *(Done: app v6,
   card and transfer passed on the phone, findings 31.)*

## Follow-up (not in this version)
- **F1. One scan per Prism session, before a bank goes live.** Prism allows up to 10 scans in one session
  (`attempts.liveness_allowed`), with its own "scan again" screen. Our attempt limit and lock count sessions,
  so 3 attempts can mean 30 scans. Ask Prism's team for a per-session limit in `POST /verify/session` (we
  would send 1), or count Prism's `attempts.liveness_used` into ours. Until then `raw` records the count.
- **F2. Prism beside 12iD on premises.** Prism is a self-hostable service (owner, 2026-11-21): the bank runs it
  beside 12iD, so no face data leaves the bank. Left to show: the two together on a bank-style host with no internet
  (the theme Q rehearsal with Prism added: biometric-service at Prism's internal URL, phones at its public one,
  the bank's CA), Prism's hardware needs (GPU or not) and upgrade path, and creating the OAuth client at install
  time so the bank's operators do not need Prism's own console. MTB rows 2.12, 2.42, 4.1 and 6.30 become Have
  once this is shown.
- **F3. Deletion and retention.** A delete per Prism session, called from `eraseCheck`, and Prism's retention
  period for the reference photo and capture (owner: Prism's team will add these).
- **F4. Signed callbacks.** Prism can call us when a session is decided. Not needed: we read the result when
  the phone completes. Worth it only if the 15-second result wait proves too short.
- **F5. Hosted web capture.** Prism's page (`/portal/start#token=…`) would let a browser do the face check.
  12iD has no web holder today.
- **F6. iOS.** Prism's iOS SDK has no capture yet; our iOS SDK waits for W6.
- **F7. Production rate limits.** About 10 new sessions a minute per credential on the UAT server. A bank's
  own Prism sets its own; size it with the bank's peak.
- **F8. Step-up codes.** If a tenant wants Prism's step-up, we would send the contact from the issuer's records
  as `notify`. It also becomes Prism's recovery contact, so it needs a decision on data sharing first.
- **F9. Prism's AAR for release apps.** Ask Prism's team for a release AAR without `LayerBenchActivity` and the
  dataset `FileProvider`, or with a `FileProvider` subclass of its own: the bare `androidx.core.content.FileProvider`
  collides with an app's own provider of that class, and today each app removes both in its manifest. Also
  `android.hardware.camera` declared not required (the scan uses the front camera).
- **F10. Prism's `review` when no step-up is possible** (staging, 2026-11-18). Prism holds a flagged scan for
  a step-up code; 12iD sends no contact, so the step-up is `unavailable`, the decision stays `review`, and 12iD
  fails the attempt. On the Xiaomi 2109119DI all 10 scans were flagged `illumination_weak`, the colour-flash
  response 0 to 0.07 in 9 of them (implement/31). Ask Prism's team (a) why the flash reads so low on this phone
  (the session list is in `prism/message-to-prism-2026-11-18.md`), and (b) for a session option that decides pass or reject without a step-up.
  Also to F9: the AAR needs `androidx.databinding:viewbinding`, missing from INTEGRATION.md, and flags arrive as
  `{type, detail}`, not the strings the documents show.
- **F11. Prism's "follow the moves" rule on genuine scans** (Prism 0.8.1, staging, 2026-12-08). Of the owner's 6
  genuine attempts on the Xiaomi, 3 needed a second scan inside Prism's session and 1 was rejected after all 3
  scans for `moves_not_followed_on_device` (implement/31, "Prism 0.8.2"). Ask Prism's team to look at those
  sessions and whether the 4 s per position suits customers who turn slowly.
- **Asked 2026-12-12.** F1, F2, F3, F9 and F11 went to Prism in one message (findings 31, "Release and reference app
  v9 on the phone"); waiting for the answer.

## Size
About 1.5 weeks for one engineer: P1 2 d, P2 1 d, P3 2–3 d, P4 ½ d, staging, phone and release 2 d.
