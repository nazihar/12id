# Faster results for the customer's backend: plan

**Status:** S1 to S3 done on 2026-12-24; staging runs `0.15.1-rc.1` since then. Of S4, the load test is done and the approvals on a real phone are open. The final version (S5) needs the owner's word. Evidence: `55-faster-results-findings.md`.

## Context
A proof takes 5 seconds or more from "Approve" to the bank's answer. The platform's check itself takes about 23 ms. Most of the rest is our own waiting.

Measured on staging (36 proofs of the demo bank, 2026-12-20 to 24, medians):

| From the proof's arrival to the bank's backend being told | Without a face check | With a face check |
|---|---|---|
| Today | 3.2 s | 5.1 s |
| Goal | under 0.5 s | under 1 s |

Where the time goes:

1. agent-service writes each result to its `outbox` table and **holds it back for 2 seconds** (`settleMs`, `outbox-routes.ts`).
2. platform-api asks for new results **once a second**.
3. The webhook sender looks for something to send **once a second**.

A proof with a face check goes through 1 and 2 twice: once when it arrives, and again after it is accepted.

Every event gains, not only proofs: connections, cards and revocations use the same path.

## What the 2-second hold protects
It protects two things. Only the first one is written down in the code.

| | What could go wrong without the hold | Protected already? |
|---|---|---|
| **A. A skipped result** | Two results are written at once, the later one becomes visible first, and the platform moves past the earlier one for good | **Yes.** `outbox-writer.ts` makes writers take turns, and every writer goes through it. The hold is only a margin |
| **B. A result that overtakes the platform's own record** | The platform sends a proof request, and only then stores its record of it and its face check. Without the hold it can read the event "request sent" before that. The first webhook could then lack the template and the face check. If the answer came that early too, the proof would wait until its face check expired | **No.** Found while writing this plan. Change 2 covers it |

## The changes
All are in `services/`. The apps, the SDKs, the console, the mediator and the database tables stay as they are. No new service.

| # | Change | Why it is needed | What it costs |
|---|---|---|---|
| 1 | **Remove the hold**, and keep it as a setting (`OUTBOX_SETTLE_MS`, default 0) | The largest wait: 2 s, or 4 s with a face check | A few lines. The setting brings today's hold back without a new release |
| 2 | **For a new offer or request, wait until the platform's own record is there**, for at most 2 seconds | Covers B | A small check. It holds up later results only while such a record is missing. Today everything always waits |
| 3 | **agent-service answers as soon as there is a result**, instead of the platform asking once a second | Removes up to 1 s, or 2 s with a face check | One open request between two of our services. It returns after 1 second at the latest, so the once-a-second check stays as a backup |
| 4 | **Start the webhook sender as soon as an event is stored** | Removes up to 1 s | A few lines: both parts run in the same process. Its once-a-second check stays, also for retries |

### Details for the build
- **1:** `settleMs` comes from the config; `compose.agent.yml` passes it on. Update the comments in `outbox-routes.ts` and `outbox-writer.ts`.
- **2:** in `outbox-consumer.ts`, only for `offer-sent` and `request-sent` rows with no previous state and no mirror row, and only while the row is younger than 2 s. An old backlog therefore never waits. After that the row is applied as today.
- **2, second guard:** the face-check engine's timed run (`expireDue`, every 30 s) also picks up a face check whose exchange reached its hold state before the face check was stored, and moves it on. It covers the rare case where storing took longer than the 2 seconds.
- **3:** `GET /outbox` takes `waitMs`. The handler registers for the signal before it reads, so a row written in between is not missed. `insertOutboxRow` gives the signal after its transaction. The two revocation writers call it inside a larger transaction, so their rows may wait for the 1-second read.
- **3, mixed versions:** an agent-service without `waitMs` answers at once. When an empty answer comes back early, the consumer pauses for the rest of the second, so it never loops without a pause.
- **4:** the consumer and the face-check engine call the dispatcher after `enqueueEvent`. A new delivery is due by platform-api's own clock, the one the dispatcher looks with, so it is found at once.
- **Stopping:** platform-api waits for its open read before it closes the database, at most 5 seconds.

## Resources
I expect about the same use as today, to be confirmed by the measurements in S1 and S4.

- **Idle:** unchanged, one read a second in each of the two places.
- **Per result:** the same work. At busy times there are more and smaller reads, because results are no longer collected for a second first.
- **Phones:** with a face check the confirmation reaches the phone about 2 to 3 seconds sooner, so the phone asks the mediator a few times less.
- **Limit:** this makes a single proof faster. It does not raise the number of exchanges a minute; that limit is agent-service's one-at-a-time processing (`19`).

## Risks
| Risk | How likely | What protects against it |
|---|---|---|
| A result is skipped, so the bank never hears of an approval | Low | Writers take turns (A). S2 and S4 compare every result written with every webhook received |
| An event without its template or face check (B) | Certain to happen sometimes without change 2 | Change 2, and a test that delays the platform's record on purpose |
| A signal is lost | Low | The once-a-second reads stay |
| Webhooks arrive in another order | Same as today | They have never had a guaranteed order, and the guide tells customers so. S4 counts it before and after |
| Something unexpected on staging | Low | `OUTBOX_SETTLE_MS=2000` brings the hold back; the previous release undoes everything. No table changes, so nothing has to be converted back |

**If a result goes missing in a test, nothing is released.** We bring the full hold back and find the cause. A shorter hold would only make such a fault rarer and harder to see.

## Not covered
- **The phone's share, about 1.5 s:** the SDK reads the ledger again after "Approve". This is option 2 of the 2026-12-24 discussion. It needs SDK releases for Android and iOS, so it gets its own plan after S4 has shown what is left.
- **The demo's own waiting:** the app asks its backend every second, the web pages every 2 seconds.

## Alternatives
| Alternative | Why not |
|---|---|
| Only shorten the times (hold 0.2 s, reads every 0.2 s) | Simplest, but five times the reads all day, and B stays open and hidden |
| Postgres `LISTEN/NOTIFY` between the services | The two services use separate databases on purpose; it would need a new access right |
| A message queue (Redis, NATS) | A new service to run, secure and back up, for a few events a second |

## Steps
| Step | Content | Needs | Done when |
|---|---|---|---|
| S1 | **Load test of today's version.** `load/exchanges.ts` learns proofs, and compares every result written with every webhook received. Record times, CPU and memory | Staging, the Mac for SSH; about 15 minutes with no phone test running | The baseline is in `55` |
| S2 | Changes 1 to 4 with tests on a real Postgres: many writers at once with a reader that never waits; a late platform record; a lost signal; old and new versions mixed | Cloud | All tests pass, no result missing |
| S3 | Release candidate to staging | **The owner's go-ahead** | Deployed, the existing smokes pass |
| S4 | The same load test again, then a few real approvals on the phone, with and without a face check | Staging, the Mac, a phone | No result missing, the goals above are met, CPU and memory are about as in S1 |
| S5 | Final version | **The owner's word** | Tagged |
