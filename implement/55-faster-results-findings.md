# Faster results for the customer's backend: findings

Evidence for `54-faster-results.md`. Everything here ran on 2026-12-24.

**State:** changes 1 to 4 are merged (PR 26) and on staging as `0.15.1-rc.1`. The load test and the approvals on a real phone passed. Released as platform `v0.15.1` on 2026-12-24, on the owner's word: the tag is on `e14e81b`, with the images of `0.15.1-rc.1`.

**Result**, from the proof's arrival to the bank's backend being told (medians, the owner's phone):

| | Before | After | Goal |
|---|---|---|---|
| Without a face check | 3.2 s | **0.14 s** | under 0.5 s |
| With a face check | 5.1 s | **0.19 s** | under 1 s |

No result was lost in any run.

## S1: load test of today's version
Staging, version 0.15.0-rc.1, 10:36 to 10:46 UTC, from the Mac. 5 test wallets: 1 minute idle, 3 minutes of cards, 4 minutes of proofs without a face check, 2 at a time. Options: `--holders 5 --pickup v1 --poll 2000 --idle 60 --duration 180 --proofs 240 --parallel 2 --label before-54`.

**No result was lost: 1,084 written, 1,084 received**, none twice. 92 arrived in another order than they were written.

From written to delivered, the part this plan changes:

| Event | Count | Median | 95% within | Longest |
|---|---|---|---|---|
| Proof done | 49 | 3.1 s | 3.8 s | 4.3 s |
| Proof received | 49 | 3.0 s | 3.7 s | 3.8 s |
| Card done | 229 | 3.0 s | 3.9 s | 4.2 s |

CPU in cores, average of the phase:

| | Idle | Cards (76 a minute) | Proofs (12 a minute) |
|---|---|---|---|
| agent-service | 0.018 | 0.622 | 0.171 |
| platform-api | 0.022 | 0.087 | 0.033 |
| agent-postgres | 0.028 | 0.234 | 0.057 |
| Four ledger nodes together | 0.84 | 0.83 | 1.72 |

Memory at idle: agent-service 415 MiB (562 MiB during the proofs), platform-api 139 MiB.

### The proofs themselves were slow
From request to done took 37 s (median) and up to 69 s, and 6 of 55 requests timed out. This is on today's version, so the change did not cause it, and the change will not fix it. It is not what the demo phone sees: there the same steps take a few seconds.

The time goes to the test wallet: from "request sent" to "proof received" took 23.1 s (median, 49.6 s at most). After that agent-service needed 0.04 s. The cause is in S4 below: each test wallet held about 46 cards.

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
- These are times on one machine with no other load. For staging see S4.

## S3: staging
- Tag `v0.15.1-rc.1` on `e14e81b`, images built by CI, deployed from GitHub ([run](https://github.com/nazihar/12id/actions/runs/51575587149)) with the settings kept. The hold is off (`OUTBOX_SETTLE_MS` 0).
- All seven staging checks passed ([run](https://github.com/nazihar/12id/actions/runs/51577425884)), 11:45 to 12:01 UTC: 36/36, 7/7, 19/19, `platform-credo`, 15/15, 30/30, 18/18.

## S4: the load test on the new version
Two runs from the Windows PC, because the Mac was off. The times from written to delivered are both taken on staging, so the change of computer hardly matters for them.

1. **The same run as S1** (`--label after-54`), 12:43 to 12:51 UTC. The cards worked, none of the 20 proofs finished (see below).
2. **Proofs only, one card per wallet** (`--idle 0 --duration 0 --label after-54-proofs`), 12:55 to 12:59 UTC.

**No result was lost: 951 of 951 and 971 of 971 received**, none twice. One event in each run arrived in another order than written; before it was 92 of 1,084.

From written to delivered:

| Event | Before: median, 95%, longest | After: median, 95%, longest | Count before, after |
|---|---|---|---|
| Card done (run 1) | 3.04 s, 3.88 s, 4.18 s | **0.06 s**, 0.14 s, 0.20 s | 229, 229 |
| Proof received (run 2) | 2.99 s, 3.67 s, 3.85 s | **0.10 s**, 0.28 s, 1.04 s | 49, 311 |
| Proof done (run 2) | 3.12 s, 3.79 s, 4.29 s | **0.16 s**, 0.39 s, 1.04 s | 49, 311 |

Run 2 handled 78 proofs a minute, S1 only 12, so the new version was faster under more load.

"Offer sent" takes longer than the others (0.17 s, median of run 1). That is change 2, which waits for the platform's own record. It always came in time: the warning for a missing record appears 0 times in 7,743 log lines.

CPU in cores, average of the phase, with the same number of cards a minute (76) before and after:

| | Idle before | Idle after | Cards before | Cards after |
|---|---|---|---|---|
| agent-service | 0.018 | 0.024 | 0.622 | 0.618 |
| platform-api | 0.022 | 0.020 | 0.087 | 0.106 |
| agent-postgres | 0.028 | 0.030 | 0.234 | 0.247 |

About the same use, as expected. Memory cannot be compared: the services had just been restarted.

### Why the proofs of run 1 failed
Not because of the new version. After the card phase each test wallet holds about 46 cards. For each proof request the wallet reads the revocation state of every matching card from the ledger, all at once. One read takes about 0.1 s; of 460 sent together, 80 failed with a ledger timeout (code 32). The same error fills the log of run 1 (80 times), only in the test wallets and never in agent-service. With one card per wallet there was none. S1 was slowed by the same thing. Why 49 proofs got through from the Mac and none from the PC is not known.

**Total proof times (37 s before, 6.3 s after) must not be compared**, because the wallets held a different number of cards.

A real wallet with many cards of one kind could also become slow this way. To be looked at in the plan for the SDK part.

### Three timeouts in run 2
3 of 314 proofs timed out, all requested in the first half second. The errors (code 3) are in the test wallets' log; agent-service and platform-api logged none. Perhaps the five test wallets, which share one folder, read the same revocation file while it was being written. Not confirmed.

## S4: approvals on a real phone
The owner's phone, the demo bank, staging `0.15.1-rc.1`. Times in ms, from the databases.

| | Without a face check (3) | With a face check (2) |
|---|---|---|
| Proof received to its "done" webhook delivered | 138, 135, 196 | 191, 184 |
| Of which: proof received to done | 48, 41, 23 | 58, 51 |
| Request sent to proof received | 4820, 4164, 5513 | 17295, 17789 |

- All 17 webhooks were delivered on the first attempt. agent-service and platform-api logged no warning or error.
- The face check had passed about 1.4 s before the proof arrived, so the platform had nothing to wait for.
- **Few samples:** 5 approvals after the change, 36 before it. The difference is far larger than the spread, but the exact medians are rough.
- What is left is before the proof arrives: opening the request, reading it, the face check (about 11 s) and the phone's own work.

## Not tested
- A new agent-service with an old platform-api. An old platform-api does not send `waitMs`, and the feed then answers at once as before.
