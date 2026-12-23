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

One run. **Not shown:** the same on a phone with the real wallet and ledger (S2 and S3 of the plan).
