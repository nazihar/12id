# Prism as a face-check provider: findings

Evidence for `30-prism-biometric.md`. Prism 1.5.1, build `9cf7c2d`.

## 2026-11-18: Prism 1.5.1 checked, P1–P4 built locally

### Prism, read and tried
- **Downloads portal** (basic auth, credentials in `../../prism/messages.txt`): the four documents and the AAR
  downloaded into `../../prism/portal-1.5.1/`; every SHA-256 matched Prism's `SHA256SUMS`.
- **The AAR's bytecode** (javap): `BankVisionSession(sessionToken, baseUrl, locale, debugLogging)`; on that path
  every call carries `x-session-token` only. Java 17 bytecode (class version 61), Kotlin metadata 1.9, no
  ProGuard rules. Its manifest declares `LayerBenchActivity`, a dataset `FileProvider` with the bare androidx
  class, and `android.hardware.camera` required. The only branded screen text is `bv_flow_brand`,
  `bv_footer_title` and `bv_prism_mark` (moot: Prism is our own product, owner).
- **UAT server, live:**

  | Call | Answer |
  |---|---|
  | `GET /health` | 200, `readiness: ready` |
  | `POST /api/v1/oauth2/token`, `client_id=12iD-v2` and the secret | 200, `expires_in: 600`, `scope: sessions:write sessions:read` |
  | the same with `12id-v2` or `12iD` | 401 `invalid_client` |
  | `GET /api/v1/verify/session/<random uuid>` with the token | 404 `Session not found` |
  | `POST /api/v1/verify/session`, `reference_match` with no photo | 400 `reference_image_missing` |
  | `POST /api/v1/verify/session` with a wrong `x-api-key` | 401 |

  No session was opened.

### P1 biometric-service
- `src/providers/prism.ts`; port changes in `types.ts` and `biometric.ts` (reference photo to `createSession`,
  optional `probeImage`, `checkId`/`attempt` to `completeSession`, `secretKeys`, `recommendedThresholds`);
  `BIOMETRIC_ENABLE_PRISM`; catalogue and contract carry `recommendedThresholds`; platform-api passes it through
  (`openapi.console.json` regenerated, console client types regenerated).
- **Tests:** `test/prism.test.ts`, 23, against a fake Prism server on 127.0.0.1: configuration rules, masked
  secret, JSON Schema, connection test (token + 404, no session), session request body (exactly
  `user_ref`/`mode`/`device_handoff`/`reference_image_base64`), device URL, token reuse and one renewal on 401,
  429 → `vendor_busy`, unreachable, every status and decision, the ×100 scale, another attempt's or another
  mode's session refused, no face → null match, a secret kept when sent empty or masked (also through an
  approval), refused when nothing is stored, an end-to-end check with the reference reaching Prism, our
  thresholds on top of a Prism pass, a pending result left open. Whole service: **64/64** (local Postgres
  `12id-p2-postgres`). platform-api and credo-base typecheck.
- **Found while building:**
  - zod cannot turn a `.transform()` into JSON Schema; the first schema would have broken
    `GET /internal/providers` as soon as Prism was enabled. The schema has no transforms now, and a test checks
    the JSON Schema.
  - biometric-service did not get `EDGE_CA_FILE` (28 wired the platform stack only). Added to
    `compose.biometric.yml`; `docker compose config` renders `NODE_EXTRA_CA_CERTS: ""` with `/dev/null` when
    unset and `/etc/12id-ca/ca.pem` when set, like the platform stack.
- `BIOMETRIC_ENABLE_PRISM`: staging `true`, production and the template `false`.

### P2 console
- The provider form: a `writeOnly` field is a password input, empty on edit ("Leave empty to keep the current
  secret"); required fields come from the schema's `required` list less those with a default; an empty
  optional field passes; an empty field after switching provider takes its default. The AWS setup block shows
  only for AWS. The policy form offers the provider's recommended thresholds with "Use the recommended values".
- `providerForm` moved to `biometrics.schemas.ts` (client-safe) and is unit-tested
  (`test/biometric-provider-form.test.ts`, 7). Console unit tests **116/116**, typecheck clean.
- **Trap (local only):** vitest fails every file with `Cannot read properties of undefined (reading 'config')`
  when the shell's drive letter is lowercase (`e:\`), because vitest resolves `E:/` and loads two copies of
  itself. Run it from `E:\…`. CI (Linux) is unaffected.

### P3 Android
- `third_party/prism/repo`: `com.12id:prism-sdk-android:1.5.1-9cf7c2d`, the AAR byte-identical (`a9bbace9…`),
  a POM with Prism's 15 dependencies, checksums; `settings.gradle` reads it for that module only.
- `biometrics-prism`: `PrismFaceCapture` (`prism@1`), a screenless `PrismCaptureActivity` (camera permission,
  then Prism's intent; a recreated activity does not launch twice), `PrismOutcome`; `verifyPrismAar` before every
  build; the publish copies the Prism SDK alongside. Unit tests 5/5. `:sdk:apiCheck` and the AWS add-on's tests
  pass.
- **The sample** (`:sample:assembleDebug :sample:assembleRelease`, from the published artifacts): builds.
  - R8 failed on `javax.lang.model.*` (MediaPipe ships AutoValue's processor); the add-on's consumer rules now
    carry the `-dontwarn` lines.
  - **`tools:node="remove"` in the add-on's manifest left a bare `<provider android:name="androidx.core.content.FileProvider" android:authorities="….bankvision.datasets"/>` in the packaged manifest** (the merger
    rejects Prism's element but keeps the marker without its tools attributes). With no
    `grantUriPermissions`, FileProvider throws at start: the app would crash on launch. The same happens with
    `tools:selector` in the app's manifest. Without a selector, in the app's manifest, both entries are gone
    from the packaged debug and release manifests. So the removal is the app's (integration guide, three
    lines; the sample carries them), and F9 asks Prism to fix it at the source.
  - **Size:** arm64 release 54.9 MB, of which MediaPipe's `libmediapipe_tasks_vision_jni.so` 14.0 MB (stored)
    and `face_landmarker.task` 3.3 MB compressed: about 17 MB for Prism. The x86_64 split has no MediaPipe
    library.
- CI: `ci-sdk-android.yml` runs the add-on's tests and build; `release-sdk-android.yml` publishes the add-on and
  refuses to change an already-published `prism-sdk-android` version.

### P4 docs
- `sdk-android/docs/integration.md` ("Prism"), `infra/runbooks/biometric-service.md` (Prism section and
  troubleshooting), `infra/self-host.md` §10 (Prism on premises, what phones must reach),
  `services/platform-api/docs/data-protection.md` (what Prism receives and keeps).

## Staging, `0.14.0-rc.1` (2026-11-18)
- **Commit `fe7591d`, tag `v0.14.0-rc.1`.** release-images built `SERVICES_DIGEST sha256:335d3073…` and
  `CONSOLE_DIGEST sha256:7b377306…`. ci-sdk-android, ci-infra and docs green.
  - **ci-services failed on two tests that are not this change:** `health.test.ts` hard-coded 2026-10-12, and
    resolved alerts older than 30 days are deleted on every notify, so it broke on 2026-11-11; `approvals.test.ts`
    read the console audit right after `inject()`, but the audit is written in an `onResponse` hook (a race).
    Both fixed in `91ef5c7` (yesterday's date; wait for the audit row).
  - **ci-console failed on `npm audit`:** GHSA-fc5q-39xc-vjpf, picomatch (every version, none fixed), through
    Vite and TanStack's build plugins. Not this change. **Waiting on the owner** (accept with a review date, as
    services does, or wait for a fix).
- **Before the deploy:** backup `20261118T055639Z`. `BIOMETRIC_ENABLE_PRISM=true` added to the VM's own
  `infra/env/staging.env` (the rc script keeps the VM's `infra/env`). The VM and the biometric-service container
  reach `https://ekyc-rust.feedquix.com/health` (200).
- **Installed** with `/tmp/deploy-rc.sh 0.14.0-rc.1 20261118-v0140rc1` over `0.13.0-rc.1` (rollback tree
  `/opt/12id/infra.prev-20261118-v0140rc1`, `release.env.prev-0.13.0-rc.1`). Every container healthy,
  `check-inspect-clean` 0/33 in 36 containers, `readyz` with `biometric: true`, console health 200.
- **The catalogue** offers `aws-rekognition`, `prism` (recommended 75/50) and `mock`.
- **Tenant `prism-check`** (`1a62d959-9e24-40a1-9802-bea57b3e430f`, created through the admin routes inside the
  platform container; its API key in the git-ignored `infra/smoke/.prism-check.env`). `biometric-setup.sh
  <tenant> prism @/tmp/prism-cfg.json` (the configuration on stdin from a 0600 file, deleted afterwards):
  **connection test `ok` against Prism's UAT server** with client `12iD-v2`; gate on, policy 75/50.
  - The client secret is in none of the biometric-service, platform-api and console logs and in no
    `console_audit` row; `GET /v1/biometrics` shows `clientSecret: ••••13d9`.
- **One Prism session from staging, no phone** (a one-off script in the platform container): a check with a
  16×16 PNG, then a session: 201, attempt 1, capture `prism@1`, `clientConfig` holds exactly `baseUrl`, `locale`,
  `sessionToken` (36 characters), Prism's session id a UUID. Completing before any scan: `409 result_not_ready`
  (Prism's real answer for an unfinished session parsed and mapped to pending). The check was cancelled.
- **Console, `staging-prism.spec.ts`** (new; runs only with `STAGING_PRISM_TENANT=prism-check`): the operator
  gave the tenant an organization with the acme test owner; the operator page shows `prism`, `ok`,
  `clientSecret=••••…`, 50/75. The owner sees "Prism face verification", the masked secret, no AWS setup, the
  recommended line with the button appearing once a value differs and restoring 50; the provider dialog with
  the secret as an empty password input and "Leave empty to keep the current secret"; the language changed to
  Bangla and back without the secret, "Face checks use the new options" both times, and the connection test
  still passes. **Passed.**
- **Regression:** `console-feedback-check` 36/36, `approvals-check` 19/19, console `e2e:staging` 4/4.

- **With the tunnel (owner's go-ahead):** `smoke:biometric-credo` (mock) **30/30**, `smoke:platform-credo` **passed**.
- **Console CI:** the picomatch advisory accepted by the owner until 2026-12-18 (`console/audit-allowlist.json`,
  the services check reused; `f01344a`).

## Phone, Prism scan (2026-11-18)
`smoke:sdk-biometric-android` with `PROVIDER=prism`, tenant prism-check, the Xiaomi 2109119DI (Android 14), the
sample debug build (SDK 0.5.0), reference `prism/nid-image.png` (the owner's).
- **Run 1: the app crashed when Prism's screen opened:** `NoClassDefFoundError: androidx.viewbinding.ViewBinding`.
  Prism's AAR is built with view binding, and its INTEGRATION.md dependency list leaves it out. Our POM of
  `prism-sdk-android 1.5.1-9cf7c2d` (not yet published) now adds `androidx.databinding:viewbinding:8.13.2`. The
  release build had not caught it because the add-on's `-dontwarn com.bankvision.sdk.**` also hid R8's
  missing-class report; removed. Every other package the AAR refers to is brought by its listed dependencies.
- **Run 2:** Prism's start screen waited for "Open camera" for 15 minutes (nobody was told to tap it); timed out.
  Attempt 1 of that offer was used, as designed.
- **Run 3: the scan reached Prism; completing gave 500** `reading the result: Prism answered in an unexpected
  shape`. Prism sends `flags` and `fraud_flags` as `{type, detail}` objects; its documents show strings. Fixed in
  `b1bbc3a` (both forms; the name kept, the detail not), with a test built from the real answer;
  biometric-service 66/66. **`v0.14.0-rc.2`** built (`SERVICES_DIGEST sha256:273c59b9…`, `CONSOLE_DIGEST
  sha256:3329d046…`) and installed over rc.1 (rollback `infra.prev-20261118-v0140rc2`); all healthy, 0/33.
- **Run 4 on rc.2: read and decided correctly, but failed:** `vendor_failed`, attempts left 2. Prism's answer
  (session `6b40e355-92b0-45e9-9f98-fef3e45ea6e6`; run 3's was `0ad507d2-f775-4d15-93d0-464016d725c9`):
  liveness `passed` (passive 0.81, active 1.0), face `matched` (0.58), score 0.89, **but `decision: review`**:
  flag `illumination_weak` with detail **"active illumination: illumination 0 < 0.42 despite passed challenges"**,
  reason `step_up_not_cleared`, step-up `unavailable` (12iD sends no contact). Both scans read the colour-flash
  response as exactly 0, in two lighting set-ups: more likely a capture problem on this phone with SDK 1.5.1 than
  the room. With no contact, every flagged scan ends at `review`, which 12iD fails.
- **Correction (2026-11-19, after checking every session):** staging has **10 completed Prism scans**, not 4:
  after each smoke run stopped, more attempts were made from the app, and "the latest session" sometimes named a
  different scan from the one described. All 10: liveness `passed`, face `matched` (0.55–0.70), `illumination_weak`,
  decision `review`. Illumination 0 in 6, under 0.08 in 3, 0.3917 once (`803783d5…`). In the run with brightness at
  maximum the three scans read 0, 0.39 and 0, and **Prism's SDK already sets full window brightness**
  (`FlashDisplay.fullBrightness`, javap). So the earlier conclusion, "the phone's brightness drives the flash
  check", was **wrong** and is withdrawn. Step-up `unavailable` in 8; in 2 (`cfb84e1c…`, `6e1c609b…`) `not_required`
  yet reasons `score_not_cleared` + `step_up_not_cleared` (scores 0.83, 0.81): inconsistent on Prism's side. The
  message for Prism's team (`prism/message-to-prism-2026-11-18.md`) was rewritten from these values only.
- **Waiting on the owner and Prism's team** (see the plan's follow-up F10).

## Prism 1.6.0 (2026-11-21)
Prism's team sent a new build (`prism/messages.txt`, 20 November). Downloaded to `prism/portal-1.6.0/`; every
SHA-256 matched (`prismid-sdk-4af5f57.aar` `440d5808…`).
- **What changed (CHANGES-1.5.md):**
  - the SDK is renamed PrismID 3D eKYC: `com.prismid.sdk`, `PrismIdSDK`, `PrismIdSession`, `PrismIdResult`; nothing
    else in the SDK or the API changed;
  - INTEGRATION.md now lists `androidx.databinding:viewbinding:8.5.2`; flags are documented as `{type, detail}`;
  - **server, 19 November: the face-match lines moved.** Before, 0.50–0.70 passed the face check and then asked for
    a step-up code: all 10 of our scans (0.55–0.70) fell there, and with no contact they stayed at `review`. Now
    0.60 and over passes with no code, 0.50–0.60 is `review`. The docs also say a flag holds the decision only when
    `reason_codes` has `fraud_flags_not_cleared`; none of our 10 had it. So the review came from the face-match
    step-up, **not from `illumination_weak`**, which the 2026-11-19 analysis (and the message to Prism) blamed.
- **Not changed, against the changelog:** the AAR's `proguard.txt` is still empty (the changelog says its consumer
  rules name `com.prismid.sdk`); the manifest still has `LayerBenchActivity`, the dataset `FileProvider`
  (authority now `${applicationId}.prismid.datasets`) and `android.hardware.camera` required.
- **Our changes:** `com.12id:prism-sdk-android:1.6.0-4af5f57` (POM with viewbinding 8.5.2, 16 dependencies)
  replaces the never-published 1.5.1-9cf7c2d; the add-on, its R8 rules, the sample's manifest removals and the
  integration guide use the new names; Prism's recommended match threshold is 60 (was 50), its own line now.
- **Local checks:** biometric-service 66/66, console unit 116/116 and typecheck, the add-on's tests, the sample in
  debug and release: packaged manifests without the bench and the dataset provider, camera not required, Prism's
  activity `com.prismid.sdk.internal.LivenessActivity`, view binding in the debug dex, no R8 missing class.

### Staging, `0.14.0-rc.3` and the phone (2026-11-21)
- **Commit `c853a03`, tag `v0.14.0-rc.3`**: `SERVICES_DIGEST sha256:79089d61…`, `CONSOLE_DIGEST sha256:1b4ffc05…`;
  installed over rc.2 (rollback `infra.prev-20261121-v0140rc3`); all healthy, `check-inspect-clean` 0/33.
  prism-check's policy set to the new recommended 75/60.
- **Phone (sample with SDK 1.6.0):** Prism's screen opens as `com.prismid.sdk.internal.LivenessActivity`, no crash.
  Steps 1–3 passed (ready, connected, offer gated, accept refused). Prism's answers:

  | Session | Flags | Liveness | Face match | Score | Decision, reasons |
  |---|---|---|---|---|---|
  | `e0aa7214…` | none | passed (passive 0.70) | weak_match 0.567 | 0.8501 | review: face_match_not_cleared, step_up_not_cleared |
  | `bbaaa98f…` | none | passed (passive 0.68) | weak_match 0.536 | 0.8404 | review: score_not_cleared, face_match_not_cleared, step_up_not_cleared |
  | `352b7fe7…` | none | failed (active 0) | not measured | — | pending (scan not finished) |

  - **No `illumination_weak` any more.** The only blocker now is the face match: under 0.60 is `weak_match`
    and `review` since 19 November. Against `prism/nid-image.png` (247×285, an ID-style photo) the owner scored
    0.54–0.57 today, 0.55–0.70 before. Next: a recent, larger reference photo.
  - Prism's composite line looks like about 0.85 (0.8501 cleared, 0.8404 did not); our recommended liveness 75 is
    below it, which is harmless because Prism's own pass is required too.

### Phone with a new reference photo: passed (2026-11-21)
`prism/selfie.jpeg` (958×1280 JPEG, recent, front-facing) as the reference. The owner did all three scans.

| Prism session | Prism | Face match | Score | Flags | 12iD (liveness / match) |
|---|---|---|---|---|---|
| `11bd02f1…` | passed, pass | matched 0.801 | 0.8519 | illumination_weak | passed (85.19 / 80.06) |
| `4bfd4755…` | passed, pass | matched 0.840 | 0.9042 | illumination_weak | passed (90.42 / 83.96) |
| `8eae7845…` | passed, pass | matched 0.813 | 0.8712 | none | passed (87.12 / 81.32) |

- `smoke:sdk-biometric-android` (prism) **10/12**: steps 1–3 (offer gated, accept refused, **face check passed, credential
  issued**), 5 (gated proof, **face check passed, verified, disclosed released**) and 6 (the attempt in the biometric
  log) passed. The two step-4 checks expect a different person to fail; the owner scanned, so it passed, as it should.
- Step-up `not_required` and no reason codes on all three; `illumination_weak` sat on two passes without holding them
  (no `fraud_flags_not_cleared`), as Prism's 1.6.0 docs say.
- Each session's `user_ref` is `12id:<checkId>:1`, the check it was opened for.
- **The cause of the earlier reviews was the reference photo**: the small ID-style `nid-image.png` matched at 0.54–0.57
  (weak under Prism's new 0.60 line); a recent selfie matches at 0.80–0.84.
- **Still to run on the phone:** a different person (must fail), a printed photo or screen (must fail), cancel, and the
  lock after the last attempt.

### Phone, a different person (2026-11-21)
| # | Who | Prism session | Prism | 12iD |
|---|---|---|---|---|
| 1 | owner | `8522eca2…` | passed, pass, match 0.810 | passed (86.22 / 80.98), credential issued |
| 2 | another person | `df94b8c8…` | liveness **failed**, session left `pending` (Prism allows another scan) | no decision: the app showed "network unavailable" |
| 3 | owner (confirmed), same offer | `397efe16…` | review: liveness `held`, match 0.792, score 0.7325 (`score_not_cleared`, `liveness_gate_not_cleared`, `step_up_not_cleared`) | none: the offer had been declined |

- **Defect, fixed:** after a failed scan Prism keeps the session `pending` for another scan in the same session; our
  adapter read it as "not finished", the SDK gave up after its 15 s of `result_not_ready`, and the app showed
  `NetworkUnavailable`. The attempt stayed open. Now a `pending` session whose `liveness.outcome` is `failed` is
  this attempt's `vendor_failed` (12iD counts one scan per attempt, F1); a test from Prism's real answer.
  biometric-service 67/67.
- The different person never reached a face match (liveness failed first), so the "other person fails the match"
  check is still to be shown.

### Staging `0.14.0-rc.4` and the phone: `smoke:sdk-biometric-android` (prism) PASSED 12/12 (2026-11-21)
- **rc.4** (`32d9dcb`, `SERVICES_DIGEST sha256:83bcdc74…`) installed over rc.3 (rollback `infra.prev-20261121-v0140rc4`);
  all healthy, 0/33.
- Reference `prism/selfie.jpeg`:

  | # | Who | Prism session | Prism | 12iD |
  |---|---|---|---|---|
  | 1 | owner | `95a89a98…` | passed, pass, matched 0.767, score 0.9432 | passed (94.32 / 76.66), credential issued |
  | 2 | another person | `e3fa67f2…` | **rejected, reject: `different_people` 0.027**, liveness passed, `face_match_not_cleared` | **failed, `vendor_failed`, 2 attempts left**, offer still pending |
  | 3 | owner | `f5590c79…` | passed, pass, matched 0.773, score 0.9245 | passed (92.45 / 77.32), proof verified, disclosed released |

- So a live face of another person is refused on the match, and the failure reaches the app as `Failed
  (attemptsRemaining=2)` (rc.4's fix in place; no "network unavailable").
- Prism's server reports build `d01ddf3` in the result (the SDK is 4af5f57).
- The two attempts of the run before it (07:48–07:50) were both the owner (passed 78.49 and 76.78 match); that run
  was stopped and restarted.
- The lock after the last attempt and cancel are provider-independent and covered by `smoke:biometric-credo` (mock) 30/30.

### Photo attack: `smoke:sdk-biometric-android` (prism, `ATTACK=1`) PASSED 12/12 (2026-11-21)
| # | What | Prism session | Prism | 12iD |
|---|---|---|---|---|
| 1 | owner | `3dabfce8…` | passed, pass, matched 0.802, score 0.9116 | passed, credential issued |
| 2 | **the owner's photo held to the camera** | `b0ae370f…` | liveness **failed**, flag **`spoof_detected`**, passive 0.19, active 0, match not measured; session left `pending` | **failed, `vendor_failed`, 2 attempts left**, offer pending |
| 3 | owner | `7f08fcb6…` | passed, pass, matched 0.804, score 0.8977 | passed (89.77 / 80.37), proof verified, disclosed released |

Prism refuses the photo on liveness before any match; rc.4's mapping (a failed scan in an open session fails the
attempt) turns it into a clean `Failed(attemptsRemaining=2)` on the phone. **Plan §Verification 2 is complete on
the phone:** the same person passes, another person fails the match, a photo fails liveness.

## Release (2026-11-21)
- **Platform `v0.14.0`** tagged on `32d9dcb`, the rc.4 commit; release-images re-tagged rc.4's digests
  (`SERVICES_DIGEST sha256:83bcdc74…`, identical to `release-0.14.0-rc.4.env`). Staging keeps running `0.14.0-rc.4`,
  the same images. Production deploys `release-0.14.0.env` and the 0.14.0 bundle; new setting
  `BIOMETRIC_ENABLE_PRISM` (default false), no new secret, no migration.
- **Android SDK `0.5.0`** (tag `sdk-android-v0.5.0` on `9d6b8cf`): release-sdk-android passed and published
  `holder-sdk-android`, the AWS and mock add-ons, `holder-sdk-android-biometrics-prism` 0.5.0 and
  `prism-sdk-android` 1.6.0-4af5f57 to maven.12id.com (all answer 200; the AAR served is byte-identical to Prism's,
  `440d5808…`). The guide shows 0.5.0 and has "Upgrading from 0.4.x".
- The reverse tunnel was closed. The message for Prism's team with the points still open:
  `prism/message-to-prism-2026-11-21.md` (the 2026-11-18 one is marked superseded).
- **Not done:** the reference app (verification 4) still registers only the AWS and mock captures.

## Reference demo on Prism (2026-11-21)
- **Reference app v5** (`7d51f31`, tag `reference-app-v5`): SDK 0.5.0 with both capture add-ons (AWS and Prism) registered;
  the manifest removes Prism's bench and dataset provider and marks the back camera not required; the app's own
  photo FileProvider is now `PhotoFileProvider` (a subclass), so it does not collide with Prism's plain
  `androidx.core.content.FileProvider` (the integration guide's advice, met by a real app). Local debug and release
  builds clean; packaged manifests as intended. CI released it (`12id-demo.apk` 49.3 MB, was about 21 MB: Prism's
  MediaPipe); `https://demo.12id.naziharitsolution.com/app` serves it; ci-reference green. The backend is
  unchanged: it already sends the photo on file with each offer and proof request.
- **Tenant MTB** (`24b4ee16…`, the demo backend's) switched to Prism with the owner's go-ahead, through the console
  scope inside the platform container (a one-off script; the Prism configuration on stdin, deleted after):
  - provider `aws-rekognition` → `prism` (UAT, client `12iD-v2`), connection test `ok`;
  - default policy, the card definition (`f903e10d…`, required) and the `transfer` template (`98a3b898…`,
    conditional `amount ≥ 5000`) from 90/90 to Prism's recommended **60 match / 75 liveness**, 3 attempts kept.
  - Nothing was held for a second person.
  - **To switch back:** provider `aws-rekognition` with `{"region":"ap-south-1","roleArn":"arn:aws:iam::329166137306:role/12id-biometric-spike-tenant","challenge":"FaceMovementAndLightChallenge","startScreen":"skip","camera":"front"}`, then the three policies back to 90/90.
- An app older than v5 has no Prism capture: its face checks now fail with `BiometricCaptureUnavailable` until
  the phone installs v5.

## SDK 0.5.1: the Prism add-on in minified apps (2026-11-21)
- **Defect in 0.5.0, found by the owner on the demo app v5** (a minified release): Prism's screen opened, but tapping
  start crashed the app (twice in the log), and it reopened on the face-check screen. `ExceptionInInitializerError` in
  `com.google.mediapipe.framework.Graph.<clinit>`, caused by `IllegalStateException: no caller found on the stack
  for: vd.c`; the R8 mapping has `com.google.common.flogger.FluentLogger -> vd.c`. MediaPipe logs through Flogger,
  which finds its caller by class name; R8 renamed it. The add-on kept `com.google.mediapipe.**` but not Flogger.
  Our phone runs used the sample's debug build (not minified), so they missed it.
- **Fix:** the add-on's consumer rules keep `com.google.common.flogger.**` and protobuf-lite's fields (MediaPipe's
  task options are serialised from them by reflection).
- **Proved on the phone before the release:** the demo app's minified release built with those rules under a
  separate id (`com.onetwoid.reference.prismtest`, a Gradle init script; installed from Downloads, since MIUI
  cancels `adb install` without its prompt). The owner signed in as a new user: no crash; the card's face check
  passed (MTB on Prism: liveness 86.65, match 94.39), and a transfer passed on the second attempt (88.14 / 89.68).
- **Released:** Android SDK **0.5.1** (`8065f74`, tag `sdk-android-v0.5.1`; the add-on's `proguard.txt` on maven.12id.com
  carries the Flogger rules) and the reference app **v6** on it (`e688890`, tag `reference-app-v6`; `/app` serves
  `12id-demo.apk` 49.3 MB, `FluentLogger` kept by name in its dex; ci-reference green).
- **The owner's phone on v6** (MTB on Prism; the demo app had disappeared from the phone before v6 was installed,
  cause not established, so the old wallet and card were gone; signed in again):

  | UTC | Check | Prism | 12iD |
  |---|---|---|---|
  | 10:50 | card, try 1 (`63642993…`) | liveness failed (passive 0.31, active not graded) | failed |
  | 10:51 | card, try 2 (`33a26566…`) | liveness failed (passive 0.49) | failed |
  | 10:52 | card, try 3 (`fc56c8ec…`) | liveness failed, `spoof_detected` (passive 0.26) | failed; check closed after 3 |
  | 10:53 | card, a new check (`52a38de1…`) | pass, matched 0.876, score 0.8919 | passed (89.19 / 87.61), card issued |
  | 10:54 | transfer ≥ 5000 (`8be42f65…`) | pass, matched 0.903, score 0.9091 | passed (90.91 / 90.27), approved |

  No crash on v6. The three liveness failures were Prism's own decisions on a real face (one flagged as a spoof):
  worth a line to Prism's team if it recurs.

## Prism 0.8.0 (build `c400cc3`): platform 0.14.1, SDK 0.6.0 (2026-11-28/29)
**Prism's release** (downloads page, 28 Nov; copies with checksums verified in `prism/portal-c400cc3/`):
1.7.0 sends the frames during the scan (same endpoints; falls back to the end upload); 0.8.0, the release after
1.7.0 (Prism restarted its numbering), has unbranded screens with `PrismIdTheme`, live hints, a light meter, the
camera permission asked by the SDK, Bangla for `bn` and `bn-BD`. Server: the face-match pass line moved to
**0.70** (0.30–0.70 is review) on 28 Nov, and results carry `test_mode` (a credential in Prism's test mode).

**Checked against our build before changing anything:** manifest and `proguard.txt` unchanged; no library the
POM lacks (material and vectordrawable come through it); `PrismIdSession` and `PrismIdConfig` gained two
constructor parameters, so source compiles unchanged but a 0.5.x add-on cannot run the new AAR (rebuild
required); our result parser ignores unknown fields.

**Changes** (`f957ebf`, `dcae9ba`):
- `com.12id:prism-sdk-android:0.8.0-c400cc3`, byte-identical (`3a8e1968…c2d66`). Gradle ranks it below
  `1.6.0-4af5f57`; the add-on pins it exactly, and the guide says not to declare it directly.
- Add-on: `PrismFaceTheme` (Prism's nine colours, corner radius, font) as `PrismFaceCapture(theme)` or the
  `theme` property, read when each scan starts. SDK **0.6.0**.
- `release-sdk-android`: the "never replace a published Prism version" guard now lets `maven-metadata.xml`
  change (proved on a throwaway repository: a metadata change passes, a replaced AAR is refused).
- biometric-service: recommended match **70**. rc.1 refused `test_mode` sessions; the first phone scan showed
  **staging's client `12iD-v2` is in Prism's test mode** (a Prism pass, match 0.81, refused only for it), so the
  owner chose record only: rc.2 keeps `testMode` in the attempt's raw result and decides as before.
- Tests: biometric-service 68/68 (with the database), console form test, add-on 7/7, sample debug and minified
  release with the new AAR, reference app release against the local 0.6.0 (resolved `0.8.0-c400cc3`).

**Staging:** backup `20261129T054410Z`; `0.14.1-rc.1` then `0.14.1-rc.2` installed (rollback trees
`infra.prev-20261129-v0141rc1`/`rc2`), all healthy, `check-inspect-clean` 0/33. Stored thresholds of 60 raised
to 70 through the console scope: prism-check default; MTB default, card definition `f903e10d…`, `transaction`
template (all 200, nothing held). Console `e2e:staging` **5/5** including `staging-prism.spec` (recommended 70).
The Credo smokes were not run: the only server change is in the Prism adapter.

**Phone** (Xiaomi 2109119DI, sample debug with SDK 0.6.0, uploads as `android-sdk/0.8.0`; Prism server build
`4c5b557`; every session `testMode: true`; reference `prism/selfie.jpeg`):

| UTC | Who | Prism | score | match | passive | 12iD |
|---|---|---|---|---|---|---|
| 06:10 | owner | pass | 0.892 | 0.810 | 0.81 | refused for test mode (rc.1) |
| 06:40 | owner | **review** `score_not_cleared` | 0.804 | 0.778 | 0.58 | failed (run stopped) |
| 06:42 | owner | pass | 0.923 | 0.787 | 0.89 | passed, credential issued |
| 06:44 | other person | liveness failed (pending) | | not measured | 0.95 | failed, 2 left |
| 06:45 | owner | pass | 0.891 | 0.767 | 0.80 | passed, proof verified |
| 06:47 | owner | **review** `score_not_cleared` | 0.793 | 0.806 | 0.55 | failed (run stopped) |
| 06:49 | owner | pass | 0.960 | 0.783 | 0.98 | passed, credential issued |
| 06:50 | **photo on a screen** | liveness failed: `spoof_detected`, `depth_flat` | | not measured | 0.05 | failed, 2 left |
| 06:51 | owner | pass | 0.930 | 0.757 | 0.91 | passed, proof verified |

- `smoke:sdk-biometric-android` (prism) **PASSED 12/12** (06:42–06:45) and with `ATTACK=1` **PASSED 12/12**
  (06:49–06:51). The other person failed on liveness this time, not the match (21 Nov: `different_people` 0.03).
- Prism's own "Let's try that again" screen held the other person's scan until it was closed (F1).
- **Demo app with the MTB Neo skin** (debug, id suffix `.themetest`, beside the owner's v6): Prism's screens carry
  MTB's teal and the Outfit font, no Prism name; the capture and processing screens stay dark with light text
  (Prism's capture look). The card's check: review 0.847 (match 0.944, passive 0.69), review 0.753 (match 0.952,
  passive 0.45), then pass 0.871 (match 0.942, passive 0.75): card issued on the third and last attempt.
- **Finding for Prism (F10):** 4 of the owner's 10 genuine scans were held for review, each on the composite
  score with passive liveness 0.45–0.69 while the face matched (0.78–0.95); the line lies between 0.85 and 0.87.
  With no step-up (we send no contact) a held scan fails the attempt; with 3 attempts a genuine customer can be
  locked. Every genuine scan was also flagged `illumination_weak`. Message: `prism/message-to-prism-2026-11-29.md`.

## Prism 0.8.2 (build `34ccec0`): SDK 0.6.1 (2026-12-08)
**Prism's release** (downloads page, 8 Dec; Prism's team asked us to move from 0.8.0; copies with checksums verified
in `prism/portal-34ccec0/`): 0.8.1 makes each head move a requirement (a position not reached within 4 s ends the
step; reason `moves_not_followed_on_device`, another scan asked for, never a pass), holds the scan while sunglasses or
a hat are seen (continuing anyway goes to review, `face_covered_on_device`) and plays the moves in the session's order;
on 29 Nov sessions were cut to **3** liveness scans for 12iD (was 10); 0.8.2 reads the blink against the customer's own
eye and coaches a shallow one. Only the AAR and `CHANGES-1.5.md` changed; `INTEGRATION.md` and the server documents
are identical.

**Checked against our build before changing anything:** public API identical to 0.8.0 (`javap -public` of every
`com.prismid.sdk` class, no difference); manifest unchanged; only internal classes and strings added; string
`bv_move_blink` removed (we never overrode it). The adapter keeps unknown reasons and flags as data and decides on
`status`/`decision`, and one Prism session is one 12iD attempt, so the server needs no change.

**Changes:** `com.12id:prism-sdk-android:0.8.2-34ccec0`, byte-identical (`0b2c6b05…f72c38`; 0.8.0 kept); the add-on
pins it with that SHA-256; SDK **0.6.1**; guide "Upgrading from 0.6.0". Add-on tests 7/7; sample debug and minified
release build against it.

**Phone** (Xiaomi 2109119DI, sample debug with SDK 0.6.1, staging `0.14.1-rc.2`, tenant prism-check, reference
`prism/selfie.jpeg`, Prism server build `f033d58`, every session `testMode: true`):

| Run | # | Who | Prism | scans | match | passive | 12iD |
|---|---|---|---|---|---|---|---|
| smoke | 1 | owner | pass 0.962 | 1 | 0.734 | 0.99 | passed, credential issued |
| smoke | 2 | other person | liveness failed (pending): `moves_not_followed_on_device`/`_on_server`, `depth_flat` | 1 | not measured | 1.00 | failed, 2 left |
| smoke | 3 | owner | pass 0.962 | 2 | 0.717 | 0.99 | passed, proof verified |
| attack, try 2 | 1 | owner | **rejected**: `moves_not_followed_on_device`/`_on_server` | 3 of 3 | not measured | 1.00 | failed (run stopped) |
| attack, try 3 | 1 | owner | pass 0.908 | 2 | 0.785 | 0.85 | finished after the smoke's 3-min wait |
| attack | 1 | owner | pass | 1 | 0.804 | 0.87 | passed, credential issued |
| attack | 2 | **photo on another screen** | liveness failed: `spoof_detected`, `depth_flat` (+ moves flags) | 1 | not measured | 0.15 | failed, 2 left |
| attack | 3 | owner | pass | 2 | 0.798 | 0.97 | passed, proof verified |

- `smoke:sdk-biometric-android` (prism) **PASSED 12/12** (09:24–09:28 UTC) and with `ATTACK=1` **PASSED 12/12**
  (09:54–09:56). The first attack try lost the phone's USB connection; the third switched the test phone to another
  app during the scan. With Prism ≥ 0.8.1 run the smoke with `FACE_TIMEOUT_MS=360000`: retries inside Prism's
  session outlast the 3-minute default.
- **Finding for Prism (F11):** of the owner's 6 genuine attempts, 3 needed a second scan inside Prism's session and 1
  was rejected after all 3 scans for `moves_not_followed`. Prism counts its 3 scans inside one 12iD attempt, so this
  does not use 12iD attempts by itself, but a rejected session fails the attempt. `illumination_weak` no longer on
  every genuine scan (3 of 5 passes).

### Release and reference app v9 on the phone (2026-12-08, checked 2026-12-12)
**Released 2026-12-08:** Android SDK `0.6.1` (tag `sdk-android-v0.6.1` on `598504e`; maven.12id.com has
`holder-sdk-android:0.6.1`, the add-on on `prism-sdk-android:0.8.2-34ccec0`) and reference app v9 (tag
`reference-app-v9` on `8c88f5e`; `12id-demo.apk` and `12id-demo-armv7.apk` on the nazihar/12id-maven release). No
platform change; staging stays on `0.14.1-rc.2`.

**Reference app v9 on the owner's phone (2026-12-12),** Xiaomi 2109119DI, Android 14:
- The installed app is the released one: the APK pulled from the phone and `12id-demo.apk` have the same SHA-256
  (`260f4c29…d962fc0`). Installed over v8 on 8 December; the Jubilee Islami card from v8 is still there (valid until
  29 Nov 2027). No crash since (crash buffer empty).
- Jubilee Islami, Send money, BDT 5,000 to a recent recipient: the transfer template asks for a face check from 5,000
  (MTB tenant on Prism). "Check my face and approve" opened Prism's screens in the minified release app (where SDK
  0.5.0 crashed, see "SDK 0.5.1"); the owner passed and the transfer was approved.
- Prism session `57cc5225-9081-41c9-b86e-9479498bbb12` (server build `f033d58`): `pass`, score 0.92, liveness passed
  (active 1.0, passive 0.89), match 0.766, **2 of 3 scans**, flag `illumination_weak`. The reference backend logged the
  proof's face check as passed (liveness 92.22, match 76.6) and the action approved (07:05–07:06 UTC). One more genuine
  attempt that needed a second scan (F11).
- **`testMode` is now `false`** for client `12iD-v2` (it was `true` on 8 December; Prism's test mode lasts up to 30
  days). Prism's counts of repeated sessions now apply to our test scans; if staging smokes get held for repeats, ask
  Prism to start test mode again for this client.
- The release app keeps the skin chosen at first launch (`Skins.chosen`); trying another skin on the same install
  means clearing the app's data, which loses the card.

**Message to Prism sent 2026-12-12** (`prism/message-to-prism-2026-12-12.md`): F11 with the session ids above and of
8 December, F2 (install package for a host without internet, hardware, upgrades, the first OAuth client at install),
F3 (delete per session, retention), F1 (`liveness_allowed` chosen per session), F9 (release AAR), the missing
`SDK-API.md`. Waiting for Prism's answer.

## Prism 0.8.6 (build `e44b0a5`): SDK 0.6.2 (2026-12-14)
**Prism's release** (downloads page, 14 Dec, Prism's message "a new sdk has been deployed 0.8.6"; copies with checksums
verified in `prism/portal-e44b0a5/`): app version `0.8.6-uat`. Only the AAR changed in substance; `CHANGES-1.5.md` is
now `CHANGES.md` (0.8.3 to 0.8.6 added), `INTEGRATION.md` differs by that file name only, the two server documents are
identical. What 0.8.3 to 0.8.6 change, all on the phone:
- 0.8.3: a head still swinging from the last move is not judged "the wrong way"; the circle step ends when its 240
  frames are spent (`frames_spent`, treated as `timed_out`) and asks for two blinks; every face reading is uploaded.
- 0.8.4: the camera meters exposure on the face; "light behind you" reads the ring round the head.
- 0.8.5: three bars on the side to turn to, a light meter, every framing warning shown as a chip; the processing
  screen shows the upload's progress and says when the connection is slow.
- 0.8.6: prompts stay up long enough to read (1.5 s before new words, 1 s for a blink ask); the lead-in asks for the
  moves and two blinks up front; the blink ask has its own pill; a stalled upload (5 s with no byte) is given up and
  the bundle sent again on a fresh connection, retried for up to 90 s.
- Not changed: what is captured and scored, the decision values, `prismid.result.v1`, callbacks, rate limits.

**Checked against our build before changing anything:** `javap -public` of every class outside
`com.prismid.sdk.internal` and `com.prismid.sdk.databinding` is identical to 0.8.2 (742 lines); the add-on uses only
`PrismIdSDK`, `PrismIdSession`, `PrismIdResult`, `PrismIdTheme`. Manifest and `proguard.txt` unchanged;
`diag.LayerBenchActivity` (removed by the sample's and the reference app's manifests) still there. Strings removed:
`bv_cue_get_ready`, `bv_framing_dot`, `bv_hint_next_dot`, `bv_move_keep_going`, `bv_move_good`, `bv_check_centred`,
`bv_check_distance` (we override none); added `bv_hint_blink_again`, `bv_lead_in_detail`, `bv_proc_sent_of`,
`bv_processing_slow`. The adapter reads `status`/`decision` and keeps reasons as data, so the server needs no change.

**Changes:** `com.12id:prism-sdk-android:0.8.6-e44b0a5`, byte-identical (`344df2a8…2662b5`; older versions kept); the
add-on pins it with that SHA-256; SDK **0.6.2**; guide "Upgrading from 0.6.1".

**Build:** add-on tests 7/7, `verifyPrismAar` passed; sample debug and minified release (R8) built against it.

**Phone** (Xiaomi 2109119DI, sample debug with SDK 0.6.2, staging, tenant prism-check, reference `prism/selfie.jpeg`,
Prism server build `56d73bf`, `testMode: false`): `smoke:sdk-biometric-android` (prism, `FACE_TIMEOUT_MS=360000`)
**PASSED 12/12** (run 3, 05:59–06:12 UTC; log `infra/smoke/sdk-biometric-android-prism-086.log`).

| # | Who | Prism | score | scans | match | passive | 12iD |
|---|---|---|---|---|---|---|---|
| run 1 | owner | pass | 0.874 | 1 | 0.787 | 0.76 | passed, credential stored (run stopped: tunnel) |
| 3 | owner | pass | 0.894 | 1 | 0.779 | 0.81 | passed, credential issued |
| 4 | other person | reject: `different_people`, `score_not_cleared`; flag `illumination_weak` | 0.830 | 1 | 0.154 | 0.65 | failed, 2 left |
| 5 | owner | pass | 0.866 | 2 | 0.787 | 0.74 | passed, proof verified (12iD liveness 86.6, match 78.69) |

- Runs 1 and 2 failed on the network, not on the SDK: the reverse tunnel was reset every 1–2 min (05:47–05:56 UTC)
  and webhooks came late (run 1 timed out waiting for `done`, though the phone had stored the credential); in run 2
  the platform answered 500 because staging could not reach Prism ("Prism did not answer … fetch failed"; the VM's
  other outbound traffic slowed at the same moment). Logs kept as `-run1` / `-run2`. The phone also dropped off USB
  once during run 3; the run carried on.
- Trap: after a dropped `-R 3200` tunnel the VM's sshd keeps listening on 3200 and a new tunnel fails with "remote
  port forwarding failed"; kill that stale `sshd: ubuntu` process (`sudo ss -ltnp 'sport = :3200'`) first.
- Genuine scans: 3 of 3 passed, one needed a second scan inside Prism's session (F11 still seen, less often than on
  0.8.2); no moves-rule rejection.

**`ATTACK=1`, 2026-12-14 (log `infra/smoke/sdk-biometric-android-prism-086-attack.log`, FAILED 8/10 on the network):**
attack run 1 never reached the phone's wallet (token request through the dropped tunnel, `initialize failed: timeout`).
Attack run 2, Prism sessions:

| started | check | Who | Prism | score | scans | match | passive / active | flags |
|---|---|---|---|---|---|---|---|---|
| 06:19 | issue (step 3) | owner | pass | 0.938 | 1 | 0.785 | 0.93 / 1 | `illumination_weak` |
| 06:21:54, 06:21:56 | issue (step 4) | — | sessions opened at Prism, never shown: platform 500 "Prism did not answer … fetch failed" | | | | | |
| 06:22 | proof (step 5, attempt 1) | **photo on another device** | liveness failed (`pending`) | — | 1 | not measured | 0.56 / 0 | `moves_not_followed_on_device`/`_on_server`, `depth_flat` |
| 06:25 | proof (step 5, attempt 2) | owner | pass | 0.872 | 1 | 0.810 | 0.76 / 1 | `illumination_weak` |

Step 4's face screen never opened, so the owner's photo went into step 5's first attempt: refused (as wanted), but
the smoke counts it as step 5 failing, and the proof's second (passing) attempt came after the smoke stopped
waiting. Prism refused the photo and passed both genuine scans; the failure is the staging network. From the VM,
Prism's server answers in under 1 ms (same network), yet 1 of 30 HTTPS requests failed at 06:27 and the tunnel was
still reset every few minutes.

**Owner, 2026-12-14:** evidence accepted without a clean `ATTACK=1` log (genuine scans 5/5 passed, the other person
and the photo refused); release SDK 0.6.2 and the reference app on it.

**Released 2026-12-14:** Android SDK `0.6.2` (tag `sdk-android-v0.6.2` on `64357ac`; maven.12id.com has
`holder-sdk-android:0.6.2`, the add-on on `prism-sdk-android:0.8.6-e44b0a5`, AAR SHA-256 matches Prism's) and reference
app v12 (tag `reference-app-v12`; debug and minified release built against maven.12id.com, not phone-checked as an app).
No platform change.

**Reference app v12 on the owner's phone (2026-12-14):** installed and checked by the owner, reported OK.
