# Prism ID as a face-check provider (MTB theme D): plan

**Status (2026-11-02):** planned, not started. Waits on the owner decisions below, and the
server-session mode needs changes from the Prism team. Evidence will go in `31-prism-biometric-findings.md`.

## Context
MTB's only Mandatory row, 6.30 ("everything on the bank's premises"), waits only on theme D: today the one
real face-check provider is AWS Rekognition, so the face video and the reference photo leave the bank. Rows
2.12, 2.42, 4.1 and 6.9–6.11 depend on the same piece.

Prism ID (Android SDK `com.bankvision.sdk`, version 1.2, backend `ekyc-rust.feedquix.com`) does liveness and a
1:1 match against a reference photo, decided on its server. What we received is in `../../prism/`: the AAR,
`INTEGRATION.md`, `README.md`, the HTML API guide and two demo APKs.

The vendor port was built for this (15-phase-6-biometric.md "Port"): a new vendor is one adapter in
biometric-service plus one Android add-on. platform-api and the console are provider-generic: they read
`GET /internal/providers` and render the configuration form from the adapter's JSON Schema.

## What Prism offers (read 2026-11-02)
- **API:**
  - `POST /api/v1/verify/session` (`x-api-key`): `user_ref`, `mode` (`liveness_only`, `reference_match`, `nid_match`, `full`), `challenge_mode`, `reference_image_base64`, `device_fingerprint`. Returns `session_id`, `session_token` (30 min), `challenge_sequence`.
  - `POST /api/v1/verify/liveness` (`x-session-token`): the frame bundle. Returns the verdict to the caller.
  - `GET /api/v1/verify/session/{id}`: "backend polling and audit reconciliation". Returns `status`, `decision` (`pass`/`review`/`reject`), `score`, `fraud_flags`, timestamps.
- **Scores:** a composite of 0–1 (`pass` above 0.75), and a face match of 0–1 (`pass` at 0.50 or more). `review` is "not a pass".
- **The Android SDK (javap of the AAR):**
  - `BankVisionConfig(apiKey, baseUrl, mode, challengeMode, locale, debugLogging, referenceImageBase64, nidNumber, dob)`.
  - The SDK itself calls `POST /verify/session` with `x-api-key` and, in `REFERENCE_MATCH`, `reference_image_base64` from the phone. It then posts the frames with the session token.
  - **No way to start from a session created elsewhere.**
  - minSdk 24, compileSdk 34, Java 17. Not on any Maven repository (a raw AAR, 3.8 MB, with 15 declared dependencies, MediaPipe among them).

## The problem with using the SDK as delivered
Our gate's rule (Biometrics.kt): **the add-on only captures; the platform fetches the result from the vendor
and decides. An add-on cannot report a pass.** With the SDK as delivered:
1. **The phone chooses the reference photo.** In `REFERENCE_MATCH` the photo travels from the app to Prism. Someone holding the phone can send their own photo and pass the match. `GET /verify/session/{id}` does not say which photo was used, so the server cannot detect it.
2. **The phone chooses the session.** The server would learn the Prism session id from the phone. A passed session from another attempt, or another person, could be presented. `user_ref` would bind it, but the GET does not return `user_ref` or `mode`.
3. **The bank's Prism API key ships in every app.** Prism calls it a published identifier. It would still let anyone open sessions on the bank's account.
4. **The bank's reference photo reaches the phone.** Today it stays in biometric-service, encrypted per tenant, and is wiped when the check is decided.

So the SDK as delivered cannot be a security gate. `liveness_only` avoids 1 and 4, but the gate requires a
face match, and Prism returns no face image for us to match ourselves.

## Design: server-created Prism sessions
biometric-service opens the Prism session, as it does for AWS; the phone only captures.

```
platform-api ─▶ biometric-service ── POST /verify/session (x-api-key, reference_match,
                     │                 reference photo, user_ref = our session id) ──▶ Prism
                     │◀── session_id, session_token, challenge_sequence
 phone ◀── clientConfig {baseUrl, sessionId, sessionToken, challengeSequence, locale}
 phone ── frames (x-session-token only) ──────────────────────────────────────────▶ Prism
 phone ── complete ─▶ platform-api ─▶ biometric-service ── GET /verify/session/{id} ─▶ Prism
                                         checks user_ref, mode; maps the scores; decides
```

**Needed from Prism (vendor asks):**
1. **SDK:** start from an existing session: `sessionId`, `sessionToken`, `challengeSequence`, `baseUrl`, and no API key. For example, a `BankVisionConfig.forSession(…)` or a `VerificationMode.SERVER_SESSION`.
2. **API:** `POST /verify/liveness` accepts the session token alone (today the SDK also sends `x-api-key`).
3. **API:** `GET /verify/session/{id}` also returns `mode`, `user_ref`, the composite `score`, `face_match.similarity` and `face_detected`, `liveness_passed`, and an `expired` status. And it answers only for the key that created the session.
4. **SDK:** an option to skip Prism's own result screen. The verdict shown to the person must be ours: our thresholds, attempts and lock.
5. **Data:** what Prism keeps per session (frames, reference photo, face embeddings; "duplicate face enrolled" implies embeddings), for how long, and a delete per session for our erasure (Phase 7 H1, `eraseCheck`).
6. **On-premises:** Prism's backend installable on the bank's servers with no internet (needed for 6.30), its hardware (GPU?), and its own release and upgrade path.
7. **Distribution:** the AAR on a Maven repository with a POM, or permission for us to host it on `maven.12id.com` and in the offline kit.

## Owner decisions
1. **Do we ask Prism for server-created sessions (vendor asks 1–4)?** Recommended. Without them Prism cannot be a gate (above).
2. **Thresholds.** Our default policy is 90/90 on AWS's scale (`platform-api/src/biometric/policy.ts`). Prism scores linearly ×100 would pass at liveness 75 and match 50, so a tenant on Prism with the defaults fails nearly everyone. Proposed: the adapter declares recommended thresholds, the console shows them and fills them in when the provider is chosen. Our thresholds then apply on top of Prism's own decision: `review` and `reject` always fail.
3. **Where the AAR is hosted** (vendor ask 7).

## Work

### D1. biometric-service: the `prism` adapter (~2 d)
- `src/providers/prism.ts`:
  - **Configuration:** `baseUrl` (https; an internal host for on-premises), `apiKey` (secret, never in `publicConfig`, which shows its last four characters), `challengeMode` (`default`/`simple`), `locale` (`en`/`bn`). `connectionKeys: ['baseUrl', 'apiKey']`.
  - **`testConnection`:** `GET /health`, then a call with the key that proves the key is accepted (agree which with Prism).
  - **`createSession`:** `POST /verify/session` with `mode: reference_match`, `user_ref` = `12id:<checkId>:<attempt>`, the reference photo. `clientConfig`: `baseUrl`, `sessionId`, `sessionToken`, `challengeSequence`, `challengeMode`, `locale`. No API key.
  - **`completeSession`:**
    - `GET /verify/session/{id}`, then check `mode` and `user_ref`;
    - not finished → `pending`; `expired` → `vendor_expired`; `review`/`reject` or any fraud flag → `vendor_failed`;
    - `pass` → `ready` with `livenessScore = score × 100` and `matchScore = similarity × 100` (null when no face).
  - **`matchFaces`:** not used: Prism matches in the same call.
- **Port changes (`types.ts`, `biometric.ts`), small:**
  - `createSession` receives the decrypted reference photo. AWS and mock ignore it; the buffer is zeroed after the call.
  - `probeImage` becomes optional on `ready`: Prism returns no image, so `probeSha256` stays null.
- `registry.ts`: offered when `BIOMETRIC_ENABLE_PRISM=true`. The key is per tenant, so there is no deployment secret.
- **Recommended thresholds** in the catalogue entry (`recommendedThresholds: { minLivenessScore: 75, minMatchScore: 50 }`, owner decision 2).
- `EDGE_CA_FILE` already covers a Prism host behind the bank's own certificate authority (28 review point 1).
- **Tests:** `test/prism.test.ts` against a fake Prism server. Cover a session created with the reference, the user_ref and mode checks, each decision and status, the scale, a key that never appears in logs or `publicConfig`, and a wrong `user_ref` refused.

### D2. Android add-on `holder-sdk-android-biometrics-prism` (~2–3 d)
- New module `sdk-android/biometrics-prism`: `PrismFaceCapture : BiometricCapture` (`provider = "prism"`, `version = 1`).
- It parses `clientConfig` and launches the Prism activity through a small trampoline activity of its own: `BiometricCapture.capture` is a suspend call, as in the AWS add-on, and keeps the token in memory only.
- **Results:**
  - `Success`, `LivenessFailed` → `CaptureOutput("{}")`: the platform reads the verdict from Prism;
  - `Cancelled` → `BiometricCancelled`;
  - `Error` (camera permission, network, challenge timeout) → `OneTwoIdException.Internal` with Prism's message.
- **Build:** Java 17 target for this module (the AAR's level), Prism's dependency list pinned, consumer ProGuard rules for `com.bankvision.sdk`.
- **APK size:** MediaPipe's native libraries. The guide gives the size per ABI (the demo APK: 25 MB arm64, 55 MB universal).
- **Sample:** registers it next to the AWS and mock captures.

### D3. Console and docs (~1 d)
- Console: the provider form comes from the JSON Schema already. Changes:
  - the `apiKey` field as a password field;
  - the recommended thresholds hint;
  - the AWS external-id block only for `aws-rekognition`.
- `sdk-android/docs/integration.md`: the Prism add-on, its dependencies and size.
- `infra/runbooks/biometric-service.md`: enabling Prism, rotating a tenant's key.
- `data-protection.md`: Prism as a sub-processor, or none when on the bank's premises (from vendor ask 5).
- `self-host.md`: the face check on premises.

### D4. Release (~½ d)
- Platform `v0.12.0` (adapter and port) and SDK add-on `holder-sdk-android-biometrics-prism` 0.1.0.
- The core SDK is unchanged: the `BiometricCapture` port already fits.

## Verification
1. **Unit:** D1 tests; existing biometric-service, platform-api and SDK tests unchanged; `apiCheck`.
2. **Staging** with a test tenant on Prism (Prism's staging key):
   - console: configure, connection test, policy with the recommended thresholds;
   - on the phone with the sample: the same person passes; another person fails the match; a printed photo and a screen replay fail liveness; cancel, and attempts used up → locked;
   - the server refuses a session id from another attempt (`user_ref`).
3. **Regression:** `smoke:biometric-credo` 30/30 (mock), the AWS phone smoke, `e2e:staging`.
4. **On-premises** (if vendor ask 6 is met): the offline rehearsal host from 29, with Prism's backend on the private network and no internet.

## Not in this plan
- `nid_match` (the national ID registry photo) and `full` (document capture): useful for onboarding, but our gate matches against the reference photo the organisation provides. A later option.
- The `face-match-api` service on `123.176.58.163` (`../../prism/messages.txt`): a separate 1:1 comparison by image URL, not needed when Prism matches in the session.
- iOS (W6).

## Size
About 1.5 weeks for one engineer once Prism's server-session mode exists: D1 2 d, D2 2–3 d, D3 1 d,
staging, phone and release 2 d. Without it, only D1 can be built and tested, against a fake Prism server.
