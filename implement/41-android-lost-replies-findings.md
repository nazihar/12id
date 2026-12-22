# Lost cards and proof requests on Android: findings

Evidence for [`40-android-lost-replies.md`](40-android-lost-replies.md).

## How the agent treats a repeated reply (2026-12-22, run in the cloud)
**Setup:** two agents on Credo 0.7.4, the version `agent-service` pins, with its HTTP transport, protocol v1, `ContentApproved` and one message at a time. An in-memory ledger replaced Indy. The holder was a Credo agent standing in for the phone, with its own address in place of the mediator. "Dropped" means the holder closed the connection right after sending the request.

"Same connection" is what the Android SDK asks for today (`return_route: all`). That is read from the source: `AgentConfig.useReturnRoute` defaults to true, and the SDK does not set it.

| Answer asked for | Connection | Agent's record | Card reached the holder | The same request sent again |
|---|---|---|---|---|
| Same connection | kept | `credential-issued` | yes, in the HTTP reply | HTTP 500 after 10.0 s |
| Same connection | **dropped** | `credential-issued` | **no, also not after the repeat** | HTTP 500 after 10.0 s |
| Holder's own address | kept | `credential-issued` | yes | HTTP 200 in about 10 ms |
| Holder's own address | **dropped** | `credential-issued` | **yes** | HTTP 200 in about 10 ms |

The script ran twice with the drop at slightly different moments, with the same result.

**Read from the result and Credo's source:**
- A repeated request changes nothing at the agent. `processRequest` accepts it only in `offer-sent`; otherwise it logs an error and sends no problem report. `processPresentation` has the same check (`request-sent`).
- The 500 comes from the HTTP transport. It waits 10 s for a "processed" event that a refused message never produces. The SDK treats the 500 as a failed send, so a retry would keep failing although the first reply arrived.
- The same 10 s limit applies to a first reply when the agent is busy: it can answer 500 and still process the message later.
- Writing the card to a dropped connection raises no error in Credo, so it does not fall back to the holder's address.

**Not shown:** the Kotlin SDK itself, the edge proxy between phone and agent, and proofs (source only). S2 and S3 of the plan cover the first two and run proofs.

## Read from the Android source
- `CredentialService.createRequest` and `ProofService.createPresentation` store the reply and set the new state before `CredentialsCommand` / `ProofCommand` send it. Declining has the same order.
- `createRequest` reads the credential definition from the ledger, uncached, before it changes the state. Without a network it stops there and the offer survives.
- `processCredential` does not check the record's state, so a late card is stored. `processAck` requires `PresentationSent`.
- `ProofSent` is mapped from `PresentationSent`, so it is emitted before the send.
- `MessageReceiver.receiveMessage` logs and drops any failure, and `processBatchMessage` goes on to the next message. A card that cannot be stored is not tried again.

## S1: the changes (2026-12-22, cloud)
- `:ariesframework:testReleaseUnitTest` **27/27** and `:sdk:testReleaseUnitTest` **89/89**; `:sdk:apiCheck` clean, so no public function changed. The wallet tests and the sample's debug build compile.
- New unit tests: `AnswerMessagesTest` (no answer asks for its reply on the same connection; a stored request is read back as the same message), `ItemLocksTest` (a second tap waits; a failed answer frees the item) and one in `DeliverySchedulerTest` (the window after a proof ends with its confirmation).

## S2: wallet tests (2026-12-22, commit `05fa6f9`, Android 17 emulator on the Mac)
**20/20 passed, none skipped:** `LostAnswerTest` 7, `CredentialsTest` 3, `ProofsTest` 8, `ProblemReportsTest` 2.

The first run of `LostAnswerTest` failed 7 of 7 with `Pool timeout`, before reaching the changed code. The public BCovrin test ledger had replaced its four validators (`138.197.138.255` to `130.107.207.129`), and the bundled genesis listed only the old ones. It is refreshed from `https://test.bcovrin.vonx.io/genesis`. Our own ledger is not involved.

## S3: phone smokes (2026-12-22, commit `05fa6f9`, Xiaomi 2109119DI, Android 14, over Wi-Fi, staging)
**`sdk-android-dropped.ts` passed** (`sdk-dropped-1797928932228`). The sample app breaks only its own messages to the agent.

| Case | Result |
|---|---|
| Offer, dropped before sending, accepted again | pending after the failure, then done, 1 new card (10.8 s) |
| Offer, dropped after sending, no second try | done, 1 new card (9.2 s) |
| Offer, dropped after sending, second try at once | done, 1 new card (8.7 s) |
| Offer accepted twice at the same time | one sent, one `NotFound`, 1 new card (9.3 s) |
| Proof request, dropped before sending, shared again | pending after the failure, then done and verified (13.8 s) |
| Proof request, dropped after sending, no second try | done and verified (11.8 s) |
| Offer declined, dropped before sending, declined again | pending after the failure, then abandoned (10.0 s) |

An earlier run (`sdk-dropped-1797928400577`) had the same outcome in all seven cases but ended as failed, with one invalid signature: a webhook for another wallet arrived before the script had its signing secret. The receiver now ignores webhooks until it has one (`platform-common.ts`). This change is not yet run against staging.

**`sdk-android.ts` passed** (`sdk-1797928525335`): onboarding, connect, offers, idle (0 pickups in 60 s), offline delivery, proofs, revocation, restart and a spent invitation. Skipped in it: a proof template that lists an old and a new card definition (`OLD_CRED_DEF_ID` was not set).

### The edge refuses messages (429): `sdk-android-refused.ts`
The agent's limit on staging was lowered to 2 requests per 10 s for each run, and put back to 200 afterwards (read from Caddy's running configuration). Three offers were accepted at once.

| Run | Result |
|---|---|
| 1 | **Failed.** Two cards arrived; the third accept ended with `NetworkUnavailable` after about 10 s. Its offer was still pending, and accepted again under the normal limit the card arrived |
| 2 (`sdk-refused-1797930349041`), the script accepts again after a refusal | **Passed.** Three cards `done` and stored, 27.4 s after the first of 2 accepts; the edge refused 10 agent requests |

The same check passed with a single accept on 2026-10-08. The likely reason (from the code, not proven): the card no longer comes back on the accept's own connection, so the accepts follow each other faster and compete with the acknowledgements for the 2 slots, and the SDK sends a refused message again only twice. Nothing is lost, but under such a limit the user taps accept a second time. The real limit is 100 times higher, so the SDK stays as it is.

## Without a network at all: SDK 0.6.4 (2026-12-22)
SDK 0.6.3 was released, and the 12iD Demo app was then tested on it with its network blocked. That showed three faults the smokes had missed, because they break only messages to the agent and never the ledger. All three are fixed in 0.6.4 (F14).

| Fault | Seen as | Cause | Fix |
|---|---|---|---|
| Wrong error | Demo: "Could not approve: Pool timeout: Request was interrupted", back on Home | An answer reads the ledger before it is sent; that failure was `Internal` | It is `NetworkUnavailable`; the request stays pending |
| Crash | Opened offline, the app closed after about 20 s (`FATAL EXCEPTION … PoolTimeout`), on 0.6.3 | The pool's first refresh ran where nobody catches its error. In the code since the first release | The error is caught and logged |
| Stuck until a restart | After an offline spell every accept failed with `Internal: Resource error: Error sending networker event` | The network thread of Indy VDR's pool had ended, and the SDK never opened the pool again | The pool is opened again and the read made once more |

The first version of the third fix (`36045d0`) would not have worked: Indy VDR takes a request only once, so the second read needs a new one. The iOS work found this with the real library. `DeadPoolTest` now covers it with the real library too.

**Tests at `68a65fc`:**
- Unit tests 33/33 (`:ariesframework`) and 89/89 (`:sdk`), `apiCheck` clean.
- Emulator: `DeadPoolTest` passed. Of 22 other wallet tests, 21 passed; `testAProofRequestSurvivesAFailedSend` ran into its one-minute limit while the Mac was also building, and its class passed 7/7 when run again alone.
- Phone, sample app: a card accepted offline, then again online, **8 of 8 rounds** in one process (offline for up to 3 min). Each offline accept ended with `NetworkUnavailable` after 23 to 61 s with the offer still pending.
- Phone, Demo app: connection lost at Approve, then approved again, 2 of 2; opened offline, no crash (on `78b0e1f`); a normal transfer approved.
- Phone, staging: `sdk-android-dropped.ts` passed, 7 cases (`sdk-dropped-1797937115875`); `sdk-android.ts` passed (`sdk-1797938130455`; without `OLD_CRED_DEF_ID`).

**Not shown:** that the phone itself used the reopened pool. The old error did not come back in the 8 rounds, and the sample's log cannot show the framework's lines. The proof is `DeadPoolTest`.

**Left as it is:** an accept without a network takes up to a minute to fail, which is Indy VDR's own limit. The Demo app opened offline says "Could not set up your wallet" until it is opened again.

## Released (2026-12-22)
| What | Tag | Checked |
|---|---|---|
| Android SDK 0.6.3 | `sdk-android-v0.6.3` (`939fc9a`) | on maven.12id.com |
| Android SDK 0.6.4 | `sdk-android-v0.6.4` (`ca93cfb`) | on maven.12id.com, all four artifacts; the guide on docs.12id.com names it |
| 12iD Demo app 14, on SDK 0.6.4 | `reference-app-v14` (`09439d6`) | the APK behind `https://demo.12id.naziharitsolution.com/app` is version 14 |
