# A faster answer from the phone: findings

Evidence for [`56-faster-phone.md`](56-faster-phone.md). Measured on 2026-12-26 on the owner's phone, against staging `0.15.1`.

## Result
| "Approve" to sent (median) | Before | After | Saved |
|---|---|---|---|
| One card, tapped after 4 s | 1.87 s | **0.76 s** | 59% |
| One card, tapped at once | 1.77 s | **0.74 s** | 58% |
| 20 cards of one kind, tapped after 4 s | 5.57 s | **1.02 s** | 82% |

- All 40 proofs were verified. In every phase the slowest approval after the change was faster than the fastest one before it.
- **The goal of 0.5 s was missed in this run and met in a later one** with the same code: 0.36 s with one card ([below](#the-second-run-each-step-timed)). The phone itself was slower in the first run. The ledger is no longer part of it: no read is left after the tap.
- **The plan's condition applied:** with one card the ledger reads were 0.74 s of 1.87 s (40%), less than the half that S1 asked for. With 20 cards they were 4.46 s of 5.57 s (80%). The change was already built when this was measured, because the phone was not available before.
- The full phone test `smoke:sdk-android` passes with the new version, also for suspended and reinstated cards.

## Where the time goes
Medians in ms. "Choosing" is the app's look at the matching cards, and holds some of the reads. "Reads" counts the time in which at least one read was open.

| | Approvals | Total | Choosing | Number of reads | Reads | Registry file | Revocation state | Building the proof | Sending | Everything else | Slowest |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Before, one card | 10 | 1869 | 480 | 8 | 740 | 6 | 61 | 150 | 188 | 736 | 2245 |
| Before, at once | 5 | 1767 | 466 | 8 | 737 | 6 | 61 | 152 | 188 | 645 | 2047 |
| Before, 20 cards | 5 | 5566 | 2353 | 84 | 4460 | 5 | 59 | 156 | 189 | 730 | 5762 |
| After, one card | 10 | 763 | 133 | 0 | 0 | 0 | 0 | 152 | 205 | 400 | 978 |
| After, at once | 5 | 739 | 131 | 0 | 0 | 0 | 0 | 154 | 170 | 394 | 803 |
| After, 20 cards | 5 | 1024 | 268 | 0 | 0 | 0 | 0 | 124 | 207 | 661 | 1118 |

- **Eight reads, not six.** The platform adds "not expired" to a request as a condition of its own, so each look at the cards asked for the revocation twice, one after the other. With 20 cards that is 4 rounds of 20 reads, and 4 more.
- **What is left** was looked at in a second run.

## The second run: each step timed
The same day, about 1.5 hours later, with commit `0d95c04`: the same SDK plus Debug lines that time each step. 20 approvals, all verified. Medians in ms:

| | One card, after 4 s | One card, at once | 20 cards, after 4 s |
|---|---|---|---|
| **"Approve" to sent** | **364** | **298** | **561** |
| Slowest | 426 | 330 | 582 |
| Building the proof | 114 | 114 | 113 |
| Posting the message | 126 | 69 | 127 |
| Finding the matching cards (four searches) | 16 | 16 | 121 |
| Saving the answer | 11 | 10 | 10 |
| Reading the request (three times) | 10 | 9 | 9 |
| All other timed steps | 14 | 13 | 11 |
| Waiting for the face-check answer | 0 | 0 | 0 |

- **There is no hidden slow step.** The 0.4 s that the first run could not explain was not there: the same work took about half the time, also work that needs no network (choosing the card 133 to 34 ms, building the proof 152 to 114 ms).
- **Why the phone was slower in the first run is not known.** The Wi-Fi was stronger in the second run (-38 instead of about -54 dBm) and the battery lower (42% instead of 51%).
- **So totals of different runs must not be compared.** "Before" and "after" of the first run were measured one right after the other, but once each and always in that order. The size of the gain is therefore rough. That the reads are gone (8 and 84 to 0) is certain.
- With one card, building and posting the proof are two thirds of the time, and neither can be avoided.
- With 20 cards the same search runs four times. Reusing its result would save about 0.1 s. Not done: no customer is known to have such wallets.

## Conditions and limits
- Xiaomi 11 Lite NE, Android 14, on battery (53% to 50%), battery saver off, good Wi-Fi.
- The first run: one phone and one network, and "before" always ran first.
- "At once" is not instant: the script needs a moment to notice the request, and the preparation starts in that moment.
- "Sent" includes the mediator's or agent's answer to the message, so the proof arrives a little earlier than these times say.
- The debug log was on in both versions and costs some time itself.
- Not measured: a mobile network, an iPhone, the Demo app.

"Before" is the SDK of commit `ed279f5`, "after" is `08e9bc3`, both with the sample app and `infra/smoke/sdk-android-speed.ts` of `08e9bc3`. Every single total in ms:

| | |
|---|---|
| Before, one card | 2245 1755 1780 2203 1719 2005 1869 1723 2240 2107 |
| Before, at once | 2047 1991 1767 1692 1601 |
| Before, 20 cards | 5399 5762 5639 5414 5566 |
| After, one card | 978 581 542 763 810 801 661 622 853 814 |
| After, at once | 768 589 551 803 739 |
| After, 20 cards | 1118 1072 1024 794 802 |

## Found on the way
**The SDK's framework log is silent in an app that uses the AWS face-check add-on.** The add-on brings slf4j 2, which ignores the SDK's slf4j 1.7 binding, so a customer's `LogSink` gets the SDK's own lines but none of the framework's. The Demo app uses this add-on too. Fixed after 0.6.6 (`sdk-android/FORK.md` F17): the SDK now gives the framework its loggers directly, so the slf4j version of the app no longer matters.
