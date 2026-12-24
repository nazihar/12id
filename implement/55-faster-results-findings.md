# Faster results for the customer's backend: findings

Evidence for `54-faster-results.md`. Everything here ran on 2026-12-24.

**State:** changes 1 to 4 are built and tested in the cloud. Nothing is deployed.

## S1: load test of today's version
Running on staging. The numbers follow here.

The tool: `infra/load/exchanges.ts` now also sends proofs (`--proofs <seconds>`, `--parallel <n>`), records CPU and memory for each phase, and compares every row of agent-service's `outbox` with the webhooks platform-api stored for it. It ends with an error if one is missing. It reads the staging databases only; the exchanges themselves are the ordinary load-test ones.

## S2: the change
### Tests
| Suite | Result |
|---|---|
| agent-service, all tests, real Postgres | 85 of 85 |
| platform-api, all tests, real Postgres | 188 of 188 |

After these runs only the test for many writers was changed (below). Its file was run again on its own: 5 of 5, three times.

What the new tests cover:

| Case | Where |
|---|---|
| A read stays open until there is a result, and ends after its time without one | `agent-service/test/outbox-feed.test.ts` |
| A lost signal: the row is found when the wait ends | same |
| Many writers at once with a reader that never waits: every row once, in order | same |
| The platform's own record comes late: the first event waits for it, and is applied anyway after 2 s | `platform-api/test/outbox-consumer.test.ts` |
| An older agent-service that answers at once: no loop without a pause | same |
| The webhook sender starts as soon as an event is stored | `platform-api/test/dispatcher-pool.test.ts` |
| A face check stored after its exchange reached the hold state is moved on | `platform-api/test/biometric.test.ts` |

### Does the test notice a skipped result?
The first version of the "many writers" test did not. With the writers' lock removed on purpose it still passed, probably because the reader shared its database connections with the writers and rarely got to read between two of them. It now has its own connections, and there are fewer writers with more rows each. With the lock removed it receives 730 of 900 rows and fails. With the lock it receives all 900.

This also confirms point A of the plan: **the lock is what prevents a skipped result**. Without it, removing the hold would lose events.

### The whole path on one machine
The real agent-service feed over HTTP, the real consumer and the real webhook sender, on a local Postgres. 415 results per run: 15 one by one, then 400 from ten writers at once. Times are from the result being written to the webhook arriving, for the 15 single ones.

| Hold | agent-service's feed | Median | Longest | Missing | Sent twice |
|---|---|---|---|---|---|
| 0 | new | **13 ms** | 29 ms | 0 | 0 |
| 0 | answers at once, like the old one | 390 ms | 948 ms | 0 | 0 |
| 2 s | answers at once, like the old one | 2455 ms | 2997 ms | 0 | 0 |
| 2 s (`OUTBOX_SETTLE_MS=2000`) | new | 2182 ms | 2690 ms | 0 | 0 |

- All four runs use the new platform-api. Today's version also waits up to 1 s for the webhook sender, so it is slower than the third row.
- Idle, every variant reads once a second, as today.
- The last row shows that the setting brings the hold back.
- These are times on one machine with no other load. S4 measures staging.

### Not tested yet
- A real phone, a real face check and staging's load. That is S4.
- A new agent-service with an old platform-api. An old platform-api does not send `waitMs`, and the feed then answers at once as before.
