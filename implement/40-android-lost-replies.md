# Lost cards and proof requests on Android: plan

**Status:** approved by the owner 2026-12-22, with all eight changes. S1 and S2 are done (SDK `0.6.3`, not released). S3 passed, except `smoke:sdk-android-refused`, which is not run: it needs a staging deploy. Evidence: [`41-android-lost-replies-findings.md`](41-android-lost-replies-findings.md).

## Context
This closes the open item of fork change F10 in [`19-phase-9-production-findings.md`](19-phase-9-production-findings.md) ("The SDK on a refused request", Still open). iOS has the same bug as I7 in `38-ios-sdk.md`, and the two SDKs should behave the same.

There are two ways to lose a card or a proof request when the user answers it:

| | What happens | Result today |
|---|---|---|
| **1. The reply does not arrive** | The SDK marks the offer or request as answered, then sends. The send fails (connection drops, timeout, server error) | It disappears from the app. The organisation must send it again |
| **2. The reply arrives, but the connection drops before the answer comes back** | The SDK asks for the answer on the same connection. The organisation's agent issues the card into a connection that is already dead, and counts it as delivered | The card is gone. **Sending the reply again does not bring it back**, because the agent has already issued it |

The first was known. The second was found while checking this plan, by running the agent's own library (Credo 0.7.4). So "keep the reply and send it again" is needed but is not enough.

With no network at all, an offer is already safe: accepting reads the ledger first and stops there. The loss needs the connection to fail between that read and the send.

## The fix
All of it is in the SDK. The platform, the mediator and the console do not change.

| # | Change | Why it is needed | What it costs |
|---|---|---|---|
| 1 | **Mark as answered only after the send succeeds** (accept, share and decline) | The offer or request stays in the app when a send fails, also if the app is killed while sending | The item is still listed while its reply is being sent |
| 2 | **Keep the card request and send the same one on a retry** | The secrets that open the card belong to one request. If the first did arrive, a second, different request would make the card unusable | One lookup. The request is already stored today |
| 3 | **Build a proof again on a retry** | The organisation counts only the first one it receives, so a new one is safe, and it follows the user's latest choice | None |
| 4 | **Collect the answer from the mediator, not on the same connection** (card request and proof; a decline does not ask for one either) | Fixes loss 2: the card waits at the mediator until the phone collects it. It also makes a repeated reply return at once; today a repeat gets an error after 10 s, although the first arrived | One more queued message per card and per proof. That can mean one more `wallet.sync_requested` webhook, at most one per wallet per 30 s |
| 5 | **Accept an answer that arrives for an item still marked pending** | After a dropped connection the organisation may already have the reply. The card or the proof's confirmation then settles the item without a retry | A small change for proofs. Cards already work this way |
| 6 | **Look for the answer after a failed send too**, and after sharing a proof | So that 5 happens within seconds, not at the next opening of the app | Polling for at most 30 s, as after accepting a card today |
| 7 | **One answer at a time per item** | The item is now visible while sending, so a second tap could build a second request | One lock |
| 8 | **Report a failed send as `NetworkUnavailable`, not `Internal`** | The guide already says of this error "Retry later" | An app that checks for `Internal` here must change that check |

### Details for the build
- **Order (1):** build and store the reply, send it, then read the record again and move it on only if it is still pending. The card can arrive and be stored before the send returns, and must not be overwritten. The read and the write share one lock with the code that processes answers.
- **Same request (2):** `createRequest` returns the stored `RequestCredentialMessage` when the record already has `indyRequestMetadata`.
- **Mediator (4):** `RequestCredentialMessage`, `PresentationMessage` and the two decline messages return `requestResponse() = false`, as the acknowledgements do. The declines are included because the agent answers with an error when it no longer has the exchange, and the user could then never remove the item. Do not set `AgentConfig.useReturnRoute` to false: mediator messages such as keylist updates rely on it.
- **Proof confirmation (5):** `processAck` accepts `RequestReceived` when a presentation was stored for that request, and passes through `PresentationSent`, so `ProofSent` is still emitted.
- **`ProofSent`** is emitted today before the send, also when it then fails. After (1) it means the proof was sent.
- **Files:** `CredentialService`, `CredentialsCommand`, `ProofService`, `ProofCommand`, `MessageSender`, the two message classes and the two automatic-accept handlers in the fork; `OneTwoId.kt` in the SDK; `FORK.md` (F13) and `docs/integration.md`. No public function changes.

## What customers notice
- Their code keeps compiling. A failed accept or share throws as today, but the item is still in `pendingOffers()` or `pendingProofRequests()`, and the same call can be made again.
- They must update to the new SDK version. Items already lost on a phone do not come back.

## Not covered
- **An organisation whose agent is gone for good.** Declining fails each time, so the item stays in the list. Before, it disappeared although the organisation was never told.
- **No automatic retry.** The user taps again. An automatic one can follow if customers ask for it.
- **The 24-hour limit stays.** An offer or request answered later than that is refused by the platform, without a message to the phone.
- **The agent fails while processing a reply it has accepted.** The phone counts the reply as sent. The item is lost as today.
- **Decline after a failed accept or share.** If the reply had arrived and the user declines before the answer is collected, the organisation sees the exchange as abandoned. Change 6 keeps that gap to seconds.
- **Credential protocol v2** in the framework has the same order. The SDK and the platform use only v1.
- **A card lost after it reaches the phone.** The mediator deletes a message when it hands it over. If storing the card then fails, for example because the ledger cannot be read, the card is lost. iOS fixes this as I8; Android has the same gap and needs its own plan.

## Steps
| Step | Content | Needs | Done when |
|---|---|---|---|
| S1 | Changes 1 to 8, with tests | Cloud | Unit tests and `apiCheck` pass in CI |
| S2 | Wallet tests: send fails; reply arrives but the answer is lost; double tap; card arrives before the send returns | Mac (emulator or phone: they need the native libraries) | Every case ends with one stored card or one answered request |
| S3 | New smoke `sdk-android-dropped.ts`: the connection to the agent is cut before and after the reply arrives, then the user tries again. Also `smoke:sdk-android` and `smoke:sdk-android-refused` | Phone, staging | Every card reaches `done` and is in the app |
| S4 | Release SDK `0.6.3`, then put the upgrade note back into `sdk-android/docs/integration.md`, then the 12iD Demo app | The owner's word; the rule on production keys for SDK releases | Published |

## Size
Small in code: about ten source files and no server change. Most of the effort is S2 and S3, because the failures have to be produced on a real phone. It is somewhat larger than first described: change 4 is new, and declining is a third flow.

## Decided by the owner, 2026-12-22
1. Build it (S1 to S3). The release (S4) waits for the owner's word.
2. A failed send is reported as `NetworkUnavailable` (change 8).

**The upgrade note waits for the release.** A push to master that changes `sdk-android/docs/` publishes docs.12id.com, which would tell customers to use a version they can't download. The note was written in the commit "Android SDK 0.6.3: an offer or proof request is not lost…" (section "Upgrading from 0.6.2"); restore the file from there when `0.6.3` is out.
