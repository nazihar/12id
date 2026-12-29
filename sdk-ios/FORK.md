# sdk-ios: fork record

`Sources/AriesFramework` is a vendored fork of
[`LF-Decentralized-Trust-labs/aries-framework-swift`](https://github.com/LF-Decentralized-Trust-labs/aries-framework-swift) (Apache-2.0, `LICENSE`).

| | |
|---|---|
| Upstream base | `42639b25e16f9a93d9e5c500e1169f29aa63fb38` |
| Vendored on | 2026-12-22 |
| Not taken over | The sample app, `AgentTest`, `LedgerServiceTest` and the JavaScript test agents (they need servers or a ledger on the developer's machine) |

## Changes against upstream

Changes are marked in the source with `12id fork change (I…)`, except removals. Keep this table in step.

| # | File | Change | Why |
|---|---|---|---|
| I1 | `oob/messages/OutOfBandInvitation.swift`, `connection/messages/ConnectionInvitationMessage.swift` | `label` defaults to `""` | RFC 0434 makes it optional and our mediator's invitation has none (Android F1) |
| I2 | `connection/models/didauth/DidDoc.swift` | `@context` is `https://www.w3.org/ns/did/v1`, and is sent | Upstream sent none; Credo's check wants it (Android F2) |
| I3 | `routing/MediationRecipient.swift`, `agent/AgentDelegate.swift`, `agent/Agent.swift`, `agent/transport/HttpOutboundTransport.swift` | An interval of 0 or less starts no polling, and no pickup after an empty HTTP answer; `onPickupCompleted(messageCount:)`; `Agent.pickupMessages()` | The SDK decides when to poll and must know when the queue is empty (Android F4, F9) |
| I4 | `agent/transport/AgentHttpClient.swift` (new), `HttpOutboundTransport.swift`, `oob/util/InvitationUrlParser.swift` | A status outside 2xx is a failed send; a 429 is sent again after its `Retry-After`, twice at most | Upstream counted a refusal as delivered (Android F10) |
| I5 | `anoncreds/AnoncredsService.swift` | Several restrictions are joined with `$or` | Only the last one counted (Android F11) |
| I6 | `proofs/TailsFile.swift` (new), `proofs/RevocationService.swift` | Tails files are limited to 50 MB, checked against `tailsHash`, and renamed into place | A corrupted file made every proof fail without an error (Android F12) |
| I7 | `credentials/CredentialsCommand.swift`, `credentials/CredentialService.swift`, `proofs/ProofCommand.swift`, `proofs/ProofService.swift`, `agent/AnswerGuard.swift` (new), `agent/MessageSender.swift`, `agent/AgentMessage.swift` | An offer or request counts as answered once the answer is sent (accept, present and decline), one answer at a time. A retry sends the same credential request, and builds a new presentation. An answer that arrives for a pending item settles it. Credential requests, presentations and problem reports no longer ask for the answer on the same connection when our mediator can take it | Upstream marked it answered first, so a failed send, or iOS stopping the app, lost it. After a timeout the other side may already have the request: a second, different one would make its credential unusable, and a credential written into the dropped connection never arrives (`implement/41`) |
| I8 | `routing/MessageInbox.swift`, `routing/PickupTracker.swift`, `routing/repository/InboundMessageRecord.swift` (new), `agent/MessageReceiver.swift`, `credentials/CredentialService.swift`, `proofs/ProofService.swift` | Messages are saved before they are handled and tried again later; handling one twice has one effect. Shutting down waits, 5 seconds at most, for an open pickup | The mediator has already deleted them; a lost connection or iOS stopping the app lost a credential for good |
| I9 | `agent/Dispatcher.swift`, `agent/MessageSender.swift` | A failed automatic reply is logged and sent once more; "undeliverable" names its reason | Upstream dropped the error |
| I10 | `oob/util/AsyncWaiter.swift`, `routing/KeylistConfirmations.swift` (new) and their callers | Waits ask for the state instead of waiting for a signal | An answer that came before the wait was lost, and the wait ran to its timeout |
| I11 | `proofs/RevocationService.swift`, `proofs/ProofService.swift` | Locks around dictionaries filled by parallel tasks | Data races |
| I12 | `agent/AgentConfig.swift`, `wallet/Wallet.swift` | The wallet and tails files live in `Application Support` (or `storageDirectory`), outside backups; the "created" marker and the link secret's id are kept with the wallet | `Documents` is visible to the user in some apps and backed up; `UserDefaults` is restored on a new phone without the wallet |
| I13 | `agent/Agent.swift`, `agent/MessageSender.swift`, `Package.swift` | Bluetooth transport removed, with `BlueSwift` | Unused, and it makes Apple ask for a Bluetooth permission text |
| I14 | `agent/AgentLogger.swift` (new) and every logger | Log lines go to one sink, which is off by default; a line below its level is not built | Upstream wrote message contents to the phone's log |
| I15 | `wallet/Wallet.swift` | Creating a wallet starts from an empty folder; "database is locked" and "disk I/O error" are tried again for 2 seconds; deleting a wallet goes on when a file vanishes meanwhile, and removes the marker first | About one test run in a hundred failed to create the wallet. A store that has just closed still removes its own files, which stopped the deletion halfway and left a wallet that never opened again |
| I16 | `wallet/Wallet.swift` and its users | A closed wallet throws | Upstream crashed the app when a task outlived the wallet |
| I17 | `util/Base58.swift` (new), `credentials/models/CredentialValues.swift`, `Package.swift` | Our own base58 code replaces `Base58Swift` (and its `BigInt` and `SipHash`); `swift-algorithms` was not used and is gone too | `Base58Swift` 2.1.7 decodes a leading zero byte as 49, so about 1 key in 256 was read wrongly and that organisation or mediator could never be reached. Android is not affected (its base58 code counts the zeros correctly) |
| I18 | `oob/OutOfBandCommand.swift`, `oob/models/OutOfBandTypes.swift` | `waitForConnection: false` accepts an invitation and returns once the request is sent | Upstream waits up to 20 seconds for an answer that only comes when somebody asks the mediator for it, which is the SDK's job (I3) |
| I19 | `storage/Repository.swift`, `wallet/Wallet.swift`, `ledger/LedgerService.swift`, `ledger/IndyLedgerService.swift` | `Repository.query` reports a failed read; `WalletOpenError` (with `isPermanent`) and `LedgerOpenError` | Upstream turns a failed read into "no records", which looks like a new wallet, and a wrong key into the same text as a busy database |
| I20 | `agent/MessageSender.swift` | HTTP addresses are tried before WebSocket ones | iOS cuts WebSockets when it suspends the app, and a message written into such a socket is lost without an error |
| I21 | `ledger/LedgerUnreachableError.swift` (new), `ledger/IndyLedgerService.swift` | A ledger read that gets no answer (`Connection`, `PoolTimeout`, `PoolNoConsensus`) throws `LedgerUnreachableError`, which the SDK reports as `networkUnavailable`. When the pool itself has stopped working (`Resource`), it is opened again and the read is made once more, with a new request because the library takes each only once. A pool is never closed or freed: when its thread has ended, the library waits for it for ever or panics (`LedgerUnreachableTest`, also with the real library) | The same as Android's F14. An answer reads the ledger before it is sent, so without a network it ended in an internal error, and a pool whose network thread had ended failed every read until the app was restarted. Found on Android; the same code and library are here |
| I22 | `ledger/SharedReads.swift`, `ledger/LedgerAnswers.swift` (new), `proofs/RevocationService.swift`, `proofs/ProofService.swift`, `proofs/ProofCommand.swift`, `credentials/CredentialService.swift`, `agent/Agent.swift` | Each question to the ledger is asked once: definitions are kept in memory, the revocation delta and a card's revocation state for the time a request names (`fresh: true` always reads). `ProofCommand.prepareAnswer` does this work before the user answers; `acceptRequest(beforeSend:)` runs between building and sending. A proof that cannot be built is built once more from fresh data (`SharedReadsTest`, `RevocationTest`) | The same as Android's F16: six ledger reads one after the other between "Approve" and the proof (`implement/56-faster-phone.md`) |
| I23 | `ledger/LedgerOverHttps.swift` (new), `ledger/IndyLedgerService.swift`, `agent/AgentConfig.swift` | With `AgentConfig.ledgerReadUrl` set, the ledger is read through the platform's indy-vdr-proxy over HTTPS and no pool is opened; the SDK sets it when `/v1/ledger` says `reads: https`. The proxy checks the validators' signatures, the phone the proxy's certificate (`LedgerOverHttpsTest`) | The same as Android's F18: a bank keeps the ledger's ports closed (`implement/58-production-self-host-rehearsal.md` C) |

A few types and members the SDK needs are public here and internal upstream: `AgentHttpClient`, `HttpStatusError`, `Wallet.delete`, `AgentMessage.threadId`, `ConnectionRecord.mediatorId`, `RevocationInterval.init`, and the texts of a problem report.

Tests: `Tests/AriesFrameworkTests/fork/` and `WalletTest`. `FakeLedgerService` replaces the Indy ledger, so upstream's issuance, proof and revocation tests run without one.

## Updating from upstream

Diff upstream `main` against the base commit, apply the table above, run the tests, then change the base commit here and in `services/VERSIONS.md`.
