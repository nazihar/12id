# A faster answer from the phone: plan

**Status:** S1 to S4 approved by the owner on 2026-12-25 ("Measure, then build and test"). S2 is built. S3 is built and its tests pass. S1 and S4 were measured on 2026-12-26: 1.87 s became 0.76 s with one card, 5.57 s became 1.02 s with 20. A second run with the same code took 0.36 s and 0.56 s: the goal of 0.5 s is met with one card, and the speed of the phone varies between runs. S5: SDK 0.6.6 and the Demo app 19 (with change 4) were released on 2026-12-26. Evidence: [`57`](57-faster-phone-findings.md).

## Context
Since platform 0.15.1 the bank's backend knows the result 0.14 to 0.19 s after the proof arrives ([`55`](55-faster-results-findings.md)). What is left is the phone: **about 1.5 s between "Approve" and the proof's arrival** (1.4 s after a passed face check, 2 approvals on 2026-12-24). After that the Demo app asks its backend only once a second, so the user can wait up to 1 s more.

| | Today | Goal |
|---|---|---|
| "Approve" to the proof's arrival | about 1.5 s | under 0.5 s, when the request was on the screen for 2 seconds |
| "Approve" to the result in the Demo app | about 1.6 to 2.6 s | under 1 s |

The 1.5 s comes from server times; the tap itself was never measured. Step S1 does that first.

## What the phone does after "Approve"
Read from the Android code. iOS works the same way. For one card that can be revoked, without a face check:

| # | Step | Needed at that moment? |
|---|---|---|
| 1 | Read from the ledger whether the card is revoked | It could have been read while the user was reading the request |
| 2 | Ask the platform whether a face check is needed | Yes, but the proof can be built meanwhile |
| 3 | Read the revocation again | **No, same question as 1** |
| 4 | Read the revocation registry's definition | No, it does not change |
| 5 | Read the revocation a third time | **No, same question as 1** |
| 6 | Check the registry's file (2.4 MiB) and compute the card's revocation data from it | Could be done earlier |
| 7 | Read the schema | No, it does not change |
| 8 | Read the card's definition | No, it does not change |
| 9 | Build the proof and send it | **Yes** |

That is **six ledger reads, one after the other** (eight for a request that also asks whether the card has expired). How the time divides over the steps is measured in [`57`](57-faster-phone-findings.md).

**Many cards make it much worse.** The phone reads the revocation once for every card that fits, all at the same time, even when all of them are in the same registry. The load test's own test wallets do the same: with about 46 cards each, the wallet needed 23 s for a proof (median) or failed. Our SDK was not measured with so many cards. No customer is known to have such wallets, but it would hit someone with many cards of one kind.

## The changes
| # | Change | Why it is needed | What it costs |
|---|---|---|---|
| 1 | **Ask the ledger each question once.** Schemas, card definitions and registry definitions are kept while the app runs. The revocation is kept for the request it was read for. Two equal questions at the same moment become one read | Removes steps 3 and 5, and 4, 7 and 8 from the second proof on. With 46 cards in one registry: 1 read instead of 46 | One small class for each SDK. A few hundred kB of memory at most |
| 2 | **Prepare while the user reads.** When the app fetches the request to show it, the SDK does steps 1 and 4 to 8 in the background, for the card it would choose | Moves the slow steps before the tap | A background task in the SDK. For a request the user declines, about four reads are wasted |
| 3 | **Ask about the face check while the proof is built** | Removes the wait for step 2 | A few lines. The proof is sent only after the answer, as today |
| 4 | **The Demo app asks for the result every 0.3 s for the first 3 seconds**, then once a second | Up to 1 s less until the user sees the result | A few lines in the Demo app, up to seven more small requests for each approval |

No new service, no change on the platform and none in the SDK's public functions. Customers only update the SDK version.

**The proof itself is not built before "Approve".** Only public ledger data and the card's own revocation data are prepared. Nothing goes to the organisation before the tap.

### Two faults to fix on the way (Android)
Found while reading the code; iOS does not have them.
- With two cards in one proof, two tasks write to the same list without a lock. A card could go missing from the proof, which then fails.
- Two downloads of the same registry file at once write to the same temporary file. The check notices it, but the proof fails and must be sent again.

### Details for the build
- **1:** in `LedgerService` (fork change F16 on Android, I22 on iOS). A failed read is never kept. The revocation is kept by registry **and** the time named in the request; `credentialStatus()` asks with the current time and so always reads the ledger. The number of kept entries is limited.
- **1, without a preparation:** the reads that are left after the tap (registry, schema, card definition) are made at the same time instead of one after the other.
- **2:** starts in `pendingProofRequests()` and `proofRequestOptions()`, once for each request and at most three requests at a time. It runs in the wallet session's scope. An error there is logged and nothing else; the tap then does the work as today. When the user picks another card than the prepared one, only step 6 is done again.
- **2, tap during the preparation:** the tap waits for the running work instead of starting it again.
- **3:** when the platform wants a face check, the built proof is thrown away and the app gets the same error as today.

## Is a kept revocation answer still safe?
Yes. Each proof request names a moment: "not revoked at 14:03:20". The bank checks the proof against that same moment, whenever it arrives. A card revoked after it passes today as well. So the second and third read cannot find anything that matters.

One small difference: a card revoked in the very second of the request. The first read may be just too early to see it, where today the third read might. A test covers this.

## Resources
- **Ledger nodes:** 4 reads for the first proof and 1 for the next ones while the app is open, instead of 6 (7 when a face check is needed, in the Demo app). These reads are the main load a proof puts on our four nodes: their CPU doubled in the load test with many cards.
- **Phone:** the same work or less, earlier. More only for declined requests.
- **Servers:** otherwise unchanged.

## Risks
| Risk | How likely | What protects against it |
|---|---|---|
| A kept definition is out of date | Very low: our platform never changes a published one | Kept in memory only, so gone when the app closes |
| The preparation disturbs the app (battery, slow phone) | Low | One request is prepared once; at most three |
| The ledger nodes see that a wallet with such a card is active, although the user then declines | Certain, but small: they are our own nodes, and with a face check this already happens before the approval | Only when the app shows the request, not when it arrives |
| A proof fails because of prepared data | Low | Tests on real registries, and on any error the data is thrown away and read again once |

## Not covered
- **The face check, about 11 s.** It is the provider's own process.
- **Finding the request:** the phone asks the mediator every 1 to 2 seconds while it waits. Pickup v2 would change that; there is no plan for it.
- **The demo's web pages**, which ask every 2 seconds.

## Alternatives
| Alternative | Why not |
|---|---|
| Only change 1 | Simplest, and enough for wallets with many cards. But the first proof after opening the app still needs four reads after the tap |
| Keep the definitions on the phone's disk as well | Saves three reads once per app start. Change 2 already moves them before the tap. Can be added later |
| Build the whole proof before the tap | Saves the last bit, but creates a proof nobody has approved |
| Prepare as soon as the request arrives | Also works for requests nobody opens, and in the background, where Android and iOS limit an app |

## Steps
| Step | Content | Needs | Done when |
|---|---|---|---|
| S1 | **Measure on the phone.** The SDK's debug log already names each ledger read; it is off in the released app, so this uses a test build of the sample app, next to the Demo app and its wallet. Ten approvals with today's SDK 0.6.5, plus a wallet with 20 cards | The phone, the Mac | It is known where the 1.5 s goes. **If the ledger reads are less than half of it, I come back to you before building** |
| S2 | Changes 1 to 3 and the two faults on Android, with tests: equal questions at once, failed reads, a card revoked in the second of the request, another card than the prepared one, tap during the preparation, no network | Cloud | All tests pass |
| S3 | The same on iOS | Cloud, GitHub's Macs | All tests pass |
| S4 | The measurements of S1 again, and `smoke:sdk-android` | The phone, the Mac | The goals are met |
| S5 | SDK 0.6.6, then the Demo app 19 with change 4 | **The owner's word for each** | Released |

iOS has no release yet, so there the changes become part of the first one.
