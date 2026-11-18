# Prism Android SDK, republished as `com.12id:prism-sdk-android`

Prism's capture SDK (`com.bankvision.sdk`), unchanged, in a Maven layout under `repo/`, so the
`biometrics-prism` add-on can depend on it by coordinates (implement/30-prism-biometric.md P3). Android's
build cannot put a local `.aar` inside a library, and a raw AAR carries no dependency list; the POM here
lists the 15 runtime dependencies from Prism's `INTEGRATION.md` §1.

- Version `1.5.1-9cf7c2d`: Prism 1.5.1, build `9cf7c2d` (Prism's downloads page, 2026-11-18).
- `SHA256SUMS.prism-1.5.1` is Prism's own checksum list; the AAR here is byte-identical
  (`a9bbace9…7f83d2`). `biometrics-prism` checks it before every build (`verifyPrismAar`).
- `settings.gradle` reads `repo/` for this one module. The SDK release copies it to maven.12id.com
  (`release-sdk-android.yml`), next to the add-on that depends on it.

A new Prism build: add a new version directory (never replace one), with the checksum files
(`md5`, `sha1`, `sha256`, `sha512` of the AAR and the POM), update `maven-metadata.xml`, the version in
`biometrics-prism/build.gradle` and the expected SHA-256 there.
