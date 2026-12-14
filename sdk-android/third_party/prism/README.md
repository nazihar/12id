# Prism Android SDK, republished as `com.12id:prism-sdk-android`

Prism's capture SDK, PrismID 3D eKYC (`com.prismid.sdk`; `com.bankvision.sdk` before 1.6.0), unchanged, in a Maven layout under `repo/`, so the
`biometrics-prism` add-on can depend on it by coordinates (implement/30-prism-biometric.md P3). Android's
build cannot put a local `.aar` inside a library, and a raw AAR carries no dependency list; the POM here
lists the 16 runtime dependencies from Prism's `INTEGRATION.md` §1 (view binding since 1.6.0).

- Version `0.8.6-e44b0a5` (SDK 0.6.2 onward): Prism 0.8.6, build `e44b0a5` (Prism's downloads page, 2026-12-14),
  checked against `SHA256SUMS.prism-0.8.6` (`344df2a8…2662b5`). Public API identical to 0.8.2 (javap; only
  `com.prismid.sdk.internal` and the view bindings changed); manifest, ProGuard rules and dependencies unchanged.
- Version `0.8.2-34ccec0` (SDK 0.6.1): Prism 0.8.2, build `34ccec0` (Prism's downloads page, 2026-12-08),
  checked against `SHA256SUMS.prism-0.8.2` (`0b2c6b05…f72c38`). Public API identical to 0.8.0 (javap); manifest
  and dependencies unchanged.
- Version `0.8.0-c400cc3` (SDK 0.6.0): Prism 0.8.0, build `c400cc3` (Prism's downloads page, 2026-11-28).
  Prism restarted its numbering after 1.7.0, so 0.8.0 is newer than 1.6.0 although Gradle ranks it lower;
  the add-on pins it exactly. `SHA256SUMS.prism-0.8.0` is Prism's own checksum list; the AAR here is
  byte-identical (`3a8e1968…c2d66`). `biometrics-prism` checks it before every build (`verifyPrismAar`).
- Version `1.6.0-4af5f57` (SDK 0.5.x): Prism 1.6.0, build `4af5f57` (2026-11-21), checked against
  `SHA256SUMS.prism-1.6.0` (`440d5808…59bc2`). 1.5.1-9cf7c2d was never published and was replaced.
- `settings.gradle` reads `repo/` for this one module. The SDK release copies it to maven.12id.com
  (`release-sdk-android.yml`), next to the add-on that depends on it.

A new Prism build: add a new version directory (never replace one), with the checksum files
(`md5`, `sha1`, `sha256`, `sha512` of the AAR and the POM), update `maven-metadata.xml`, the version in
`biometrics-prism/build.gradle` and the expected SHA-256 there. The SDK release refuses a change to a version
already on maven.12id.com; only `maven-metadata.xml` may change.
