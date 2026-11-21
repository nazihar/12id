# Prism Android SDK, republished as `com.12id:prism-sdk-android`

Prism's capture SDK, PrismID 3D eKYC (`com.prismid.sdk`; `com.bankvision.sdk` before 1.6.0), unchanged, in a Maven layout under `repo/`, so the
`biometrics-prism` add-on can depend on it by coordinates (implement/30-prism-biometric.md P3). Android's
build cannot put a local `.aar` inside a library, and a raw AAR carries no dependency list; the POM here
lists the 16 runtime dependencies from Prism's `INTEGRATION.md` §1 (view binding since 1.6.0).

- Version `1.6.0-4af5f57`: Prism 1.6.0, build `4af5f57` (Prism's downloads page, 2026-11-21). 1.5.1-9cf7c2d
  was never published and was replaced.
- `SHA256SUMS.prism-1.6.0` is Prism's own checksum list; the AAR here is byte-identical
  (`440d5808…59bc2`). `biometrics-prism` checks it before every build (`verifyPrismAar`).
- `settings.gradle` reads `repo/` for this one module. The SDK release copies it to maven.12id.com
  (`release-sdk-android.yml`), next to the add-on that depends on it.

A new Prism build: add a new version directory (never replace one), with the checksum files
(`md5`, `sha1`, `sha256`, `sha512` of the AAR and the POM), update `maven-metadata.xml`, the version in
`biometrics-prism/build.gradle` and the expected SHA-256 there.
