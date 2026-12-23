# Cards lost after arrival on Android: plan

**Status:** approved by the owner 2026-12-23 ("build and test the fix. then release"). Built and tested; SDK `0.6.5` is released, on top of staging. Evidence: [`45-android-lost-on-arrival-findings.md`](45-android-lost-on-arrival-findings.md).

## Context
The mediator deletes a message when it hands it to the phone. If the phone then fails to store the card, nobody has it any more, and the organisation must issue it again. The same goes for an offer or a proof request.

This is the open item at the end of "Not covered" in [`40-android-lost-replies.md`](40-android-lost-replies.md). iOS has the fix as I8 in [`38-ios-sdk.md`](38-ios-sdk.md).

Android can lose a message in three ways:

| | What happens | What is lost |
|---|---|---|
| **1. The ledger cannot be read** | Storing a card reads the ledger. If that fails, the SDK writes a log line and drops the card | That card |
| **2. Android stops the app** | The messages are only in memory until they are handled | Everything not handled yet, up to 10 messages |
| **3. The SDK's own time limit** | A collection stops after 20 seconds, even halfway through. On a slow network the messages already taken from the mediator are thrown away | Up to 10 messages |

The third was found while writing this plan and reproduced in a small test. iOS does not have it: there the SDK stops waiting, but the collection goes on.

## The fix
All of it is in the SDK. The platform, the mediator and the console do not change, and no public function changes.

| # | Change | Why it is needed | What it costs |
|---|---|---|---|
| 1 | **Save all collected messages in the wallet before handling the first one, and delete each once it is handled** | Fixes 1 and 2 | One new class and one new record type, ported from iOS. Two small wallet writes per message |
| 2 | **Try what is left again**: after a later collection, with pauses growing from 5 seconds to an hour, and at the next start. Give up after a week | A saved message is of no use until it is tried again | Part of the same class |
| 3 | **The time limit ends the waiting, not the collection** | Fixes 3. Change 1 alone does not: the limit can strike before anything is saved | A small change where the SDK starts a collection |
| 4 | **Handling a message twice has one effect** (offer, card, proof request) | The app can be stopped after a card is stored but before its message is deleted. Without this the user would get the card twice | A check in three functions |
| 5 | **Send a card's confirmation separately, and once more if it fails** | Otherwise a failed confirmation looks like a card that was not stored. A lost one leaves the exchange unfinished at the organisation | A few lines, as I9 on iOS |

### Details for the build
- **Save (1):** the messages stay encrypted as they arrived. If saving fails, the message is still handled, as today.
- **Retry (2):** same rules as `MessageInbox.swift`. A message type the SDK does not know is dropped at once. Retries run after the collection is reported as finished, because a ledger read without a network can take a minute.
- **Time limit (3):** request, save and handling run in a scope of the wallet session instead of the caller's. `sync()` still returns on time, with `drained = false`. A new collection starts only when the previous one is saved or has failed.
- **Twice (4):** the card gets the id of its exchange, so a second attempt finds it. `CredentialStored` is emitted when the exchange reaches `Done`, so once.
- **Not taken from iOS:** waiting for an open collection at shutdown. The Android SDK closes the wallet only in `reset()` and after a failed start.
- **Files:** a new `MessageInbox` and `InboundMessageRecord`; `MediationRecipient`, `MessageReceiver`, `Dispatcher`, `Agent`, `CredentialService`, `ProofService` and three handlers in the fork; `PickupRunner` and `OneTwoId.kt` in the SDK; `FORK.md` (F15) and `docs/integration.md`.

## What customers notice
- Nothing to change in their code; they update the SDK version.
- A card can appear later than usual, for example at the next opening of the app, where today it would be lost.
- Cards already lost do not come back.

## Not covered
- **The connection breaks while the mediator is sending the messages to the phone.** The mediator has deleted them and the phone never got them. iOS has the same gap. See the first alternative.
- **No retry while the app is closed.** The next push or opening does it.

## Alternatives
| Alternative | Why not now |
|---|---|
| Collect with the newer protocol (pickup v2), where the phone confirms each message before the mediator deletes it | It would also close the gap above. But it needs new code in both SDKs and in our patched mediator, which today never offers an unconfirmed message again. Worth its own plan if this loss is ever seen |
| Keep a copy of the ledger data from when the user accepts, so storing needs no network | Fixes only the first of the three ways |

## Steps
| Step | Content | Needs | Done when |
|---|---|---|---|
| S1 | Changes 1 to 5 with unit tests, including the iOS inbox tests and the time limit | Cloud | Unit tests and `apiCheck` pass |
| S2 | Wallet tests: ledger away when the card arrives; the same message handled twice; messages kept across a restart | Mac (emulator) | Every case ends with exactly one card |
| S3 | Phone smoke: app stopped while it stores a card (step 17 of `sdk-ios.ts`); ledger unreachable; mediator answers after the time limit. Also `sdk-android.ts` and `sdk-android-dropped.ts` | Phone, staging | Every card is in the app, once |
| S4 | Release SDK `0.6.5`, then the guide, then the 12iD Demo app on it | The owner's word | Published |

## Size
Small to medium: two new files and about a dozen changed ones, with the iOS code as the model. As with plan 40, most of the effort is in S2 and S3.

## Decided by the owner, 2026-12-23
Build all five changes, then release the SDK and the 12iD Demo app with it.
