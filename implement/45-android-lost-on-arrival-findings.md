# Cards lost after arrival on Android: findings

Evidence for [`44-android-lost-on-arrival.md`](44-android-lost-on-arrival.md).

## Read from the source (2026-12-23, `1732455`, SDK 0.6.4)
- **The mediator deletes on hand-over.** Credo's pickup v1 asks for `deleteMessages: true`, and our patched `TransportQueuePostgres.js` answers with `DELETE … RETURNING`. The protocol has no confirmation.
- **A failure is dropped.** `MessageReceiver.receiveMessage` catches every exception, logs it and returns. `processBatchMessage` goes on to the next message.
- **Storing a card reads the ledger** two or three times (`processCredential`: schema, card definition, revocation registry), without a cache. Before that nothing is saved.
- **The time limit cancels the work.** `PickupRunner.drain` runs the request and the handling inside `withTimeoutOrNull` (20 s for `sync()`, opening the app and the follow-up checks). A ledger read without a network took 23 to 61 s on the phone (`41-…`).
- **Handling a message twice is not safe today.** `processCredential` would store a second card under a new random id, and `processRequest` would list the proof request twice.
- **Pickup v2 at our mediator:** messages handed over are marked `sending`, and the query takes only `pending`. Without a confirmation they would stay there unseen.

## The time limit, reproduced (2026-12-23, cloud)
**Setup:** the SDK's real `PickupRunner` in a unit test on a scratch copy, not committed. The mediator, the request and the handling were stand-ins with the same structure as `HttpOutboundTransport`, `processBatchMessage` and `receiveMessage`. Five messages were queued, and the limit was 0.3 s instead of 20 s.

| Case | Stored | Left at the mediator | Lost |
|---|---|---|---|
| Everything fast | 5 | 0 | 0 |
| The mediator's answer comes after the limit | 0 | 0 | **5** |
| Each message takes long to store | 1 | 0 | **4** |

One run. The same fault on a phone is under S3 (control).

## S1: the changes (2026-12-23, cloud)
Unit tests **45/45** (`:ariesframework`) and **93/93** (`:sdk`), `apiCheck` clean, so no public function changed. New: `MessageInboxTest` (12 cases, seven of them the iOS ones) and four cases in `PickupRunnerTest` for the time limit.

## S2: wallet tests (2026-12-23, `e535f8d`, Android 17 emulator on the Mac)
**26/26 passed, none skipped:** `KeptMessagesTest` 5 (new), `LostAnswerTest` 7, `CredentialsTest` 3, `ProofsTest` 8, `ProblemReportsTest` 2, `DeadPoolTest` 1.

## S3: phone smokes (2026-12-23, `e535f8d`, Xiaomi 2109119DI, Android 14, over Wi-Fi, staging)
**`sdk-android-dropped.ts` passed** (`sdk-dropped-1798021130381`). The seven cases of plan 40 passed again. New:

| Case | Result |
|---|---|
| App stops with the card in hand | after the next start: done, 1 new card (16.8 s) |
| Ledger unreachable when the card arrives | not stored meanwhile; after reopening the app: done, 1 new card (95.5 s) |
| The mediator's answer takes 25 s longer | `sync()` gave up in time, the offer still arrived; done, 1 new card (49.4 s) |

**Control on SDK 0.6.4:** the last case fails, as expected: the offer never appeared in 60 s, through three more pickups. One run. The first two cases cannot be run on 0.6.4, because the test needs an event that is new in 0.6.5.

**`sdk-android.ts` passed** (`sdk-1798021404194`; without `OLD_CRED_DEF_ID`).

**Left as it is:** when the app is stopped after a card is stored and before its confirmation is sent, the confirmation is not sent later. The user has the card; the organisation sees the exchange as issued but not finished. iOS does the same.
