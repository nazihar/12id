# sdk-android — fork record

`ariesframework/` is a vendored fork of
[`LF-Decentralized-Trust-labs/aries-framework-kotlin`](https://github.com/LF-Decentralized-Trust-labs/aries-framework-kotlin).

| | |
|---|---|
| Upstream base | `e1efb7a` ("issue credential 2.0 (#37)") |
| Vendored on | 2026-09-15, from the Phase 0 clone `phase0/android` |
| Upstream sample `app/` | removed; replaced by `sample/` |
| Published as | inside `com.12id:holder-sdk-android`: its sources compile into `:sdk` (Phase 9 W3, 4-init §12.16). `com.12id:aries-framework-kotlin` (Phase 5) is no longer published |

## Changes against upstream

Every change is marked in the source with a `fork change` comment (`Phase 0 fork change` for F1–F2, `12id fork change` after that). Keep this table in step.

| # | File | Change | Why |
|---|---|---|---|
| F1 | `oob/messages/OutOfBandInvitation.kt` | `label` defaults to `""` | RFC 0434 makes it optional; the mediator's invitation omits it, and parsing failed (4-init §2.7.4) |
| F2 | `connection/models/didauth/DidDoc.kt` | `@context` is `https://www.w3.org/ns/did/v1` | The Credo 0.6 mediator rejects `https://w3id.org/did/v1`; unnecessary once the mediator is on 0.7 |
| T1 | `build.gradle`, `ariesframework/build.gradle`, `gradle/wrapper` | Gradle 8.0 → 8.14.5 (checksum pinned), AGP 8.0.2 → 8.13.2, Kotlin 1.8 → 2.2.21, compileSdk 33 → 36, library `targetSdk` removed, `kotlinOptions` → `kotlin.compilerOptions`, ktlint plugin 11.4.2 → 13.1.0. No source changes were needed | compileSdk 36 for current customer apps (Phase 5 plan) |
| F3 | `routing/MediationRecipient.kt` | public `startPickup()` / `stopPickup()`; `close()` delegates to `stopPickup()`; the polling timer is never started twice | Phase 5: the SDK paused polling in the background and resumed it in the foreground; upstream could only stop it for good. Since F9 the SDK runs no timer and no longer calls them |
| F4 | `agent/AgentEvents.kt`, `routing/MediationRecipient.kt` | `AgentEvents.PickupEvent(messageCount)` published after every pickup batch | `sync()` needs to know when the mediator's queue is drained |
| F5 | `ariesframework/build.gradle` | `logback-classic` is test-only | A library must not force a logging backend |
| F6 | `ariesframework/consumer-rules.pro` | R8 keep rules for the framework's serializable models, the UniFFI bindings and JNA | Apps that minify would otherwise strip classes resolved by name at runtime (verified by the sample's minified release build) |
| F7 | `ariesframework/build.gradle` | The UniFFI wrappers come from `:native` (rebuilt, `native/README.md`) instead of the `org.hyperledger` artifacts; `java-multibase` is vendored (`third_party/java-multibase`) instead of resolved from JitPack; androidx core/appcompat and Material dropped (unused); no publication of its own | Phase 9 W3: one repository for consumers, and x86_64 libraries that load |
| F8 | `agent/IsrgTrust.kt` (new), `agent/OutboundTransport.kt`, `oob/InvitationUrlParser.kt` | The Let's Encrypt roots (ISRG X1, X2, YE, YR) as a fallback after the system trust store, on the framework's HTTP/WebSocket client and the invitation short-URL fetch; the SDK's `PlatformClient` uses it too | minSdk 24: Android 7.0 predates ISRG Root X1 and could not validate any Let's Encrypt certificate (Phase 9 W3) |
| F9 | `routing/MediationRecipient.kt` | `mediatorPollingInterval <= 0` starts no pickup timer after mediation (`pollingPeriodMillis`, `PollingPeriodTest`); `pickupMessages()` is unchanged | On-demand delivery (2026-10-05, `implement/20-on-demand-delivery.md`): the SDK decides when to poll (windows, foreground drain, sync) and sets the interval to 0. F3 stays for apps that set an interval |
| F10 | `agent/RetryAfterInterceptor.kt` (new), `agent/OutboundTransport.kt`, `agent/HttpOutboundTransport.kt` | A request answered with 429 is sent again after its `Retry-After` (2 s when absent; twice at most; a wait over 10 s is not waited for), on the framework's HTTP/WebSocket client; the SDK's `PlatformClient` uses it too. A DIDComm POST answered outside 2xx is a failed send (`postEnvelope`, `HttpStatusException`, one Warn line); upstream parsed an error page as a message and took an empty refusal for delivered (`RetryAfterInterceptorTest`) | The edge limits requests per address (platform `v0.2.2`) and phones share addresses; a refused reply left an offer or proof request spent on the device with nothing sent (`implement/19-phase-9-production-findings.md`, "The SDK on a refused request") |
| F11 | `anoncreds/AnoncredsService.kt` | Each restriction of a requested attribute or predicate is one clause of the wallet query and several are joined with `$or` (`credentialQuery`, `CredentialQueryTest`); upstream wrote them all into one tag map, so each overwrote the one before and only the last counted | A proof template over every version of a schema lists several credential definitions; a credential of any but the newest was never offered, and the proof request found "no selection" (found 2026-10-27 by `smoke:sdk-biometric-android` with an older `CRED_DEF_ID`; `implement/29-on-prem-delivery-findings.md`) |
| F12 | `proofs/TailsFile.kt` (new), `proofs/RevocationService.kt`, `proofs/ProofService.kt` | A revocation registry's tails file is fetched with the framework's client (`AgentHttpClient`: F8 roots, F10 retry), refused over 50 MB, checked against the registry's `tailsHash` (base58 SHA-256) and written to a temporary file before it is renamed; a cached file that does not match is fetched again (`TailsFileTest`). `autoSelectCredentialsForProofRequest` takes a non-revoked attribute candidate (upstream filtered them, then took the first anyway) | Revocation (`implement/32-credential-revocation.md` R5): upstream used `URL.readBytes()`, so Android 7.0 could not fetch from a Let's Encrypt host, and a corrupted file made every proof fail at the verifier without an error on the phone (`implement/33`, R0 Q7) |
| F13 | `credentials/v1/CredentialService.kt`, `CredentialsCommand.kt`, `proofs/ProofService.kt`, `ProofCommand.kt`, `agent/MessageSender.kt`, the two automatic-accept handlers and the four answer messages (credential request, presentation, both declines) | An offer or proof request moves on only after its answer is sent (`markAnswered`), and never over a state that a reply has set meanwhile. A credential request is kept and the same one is sent again; a presentation is built again. The answers no longer ask for their reply on the same connection (`requestResponse() = false`), so it comes through the mediator. An acknowledgement settles a request whose presentation seemed lost. A failed send throws `MessageUndeliverableException` with its cause, and cancellation is passed on (`AnswerMessagesTest`, `LostAnswerTest`) | Upstream marked the item answered first, so a failed send lost it. When the connection dropped after the agent had the request, the credential went into the dead connection and was lost for good (`implement/40-android-lost-replies.md`, `41-…`). v1 only: the SDK does not use v2 |
| F14 | `ledger/LedgerUnreachableException.kt` (new), `ledger/LedgerService.kt`, `proofs/TailsFile.kt` | A ledger read that gets no answer (`Connection`, `PoolTimeout`, `PoolNoConsensus`), or a tails file that cannot be fetched, throws `LedgerUnreachableException`; the SDK reports it as `NetworkUnavailable`. A failed pool refresh at the start is logged, not thrown into a scope nobody watches (`LedgerUnreachableTest`, `TailsFileTest`) | An answer reads the ledger before it is sent. Without a network that ended in `Internal` ("Pool timeout"), so an app could not tell the user to try again (found 2026-12-22 with the 12iD Demo app; `implement/41-android-lost-replies-findings.md`) |

The slf4j binding that makes the framework's logs visible lives in the SDK (`sdk/src/main/java/org/slf4j/impl/`), not in the fork.

No further changes are planned; add a row for anything a smoke run forces.

## Updating from upstream

Diff upstream `main` against `e1efb7a`, re-apply the table above, rerun `:ariesframework:test` and `smoke:sdk-android`, then update the base commit here and in `services/VERSIONS.md`.
