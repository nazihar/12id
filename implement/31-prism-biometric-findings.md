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

### Not yet done
- Staging (release images from an rc tag), the console against Prism's UAT server, the phone checks of plan
  §Verification 2, the regression smokes, the reference app, and the release (P5).
