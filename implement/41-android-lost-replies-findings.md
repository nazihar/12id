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
- `LostAnswerTest` (7, needs a device) and `infra/smoke/sdk-android-dropped.ts` (7 cases) are written, not run.
