# A faster answer from the phone: findings

Evidence for [`56-faster-phone.md`](56-faster-phone.md). Measured on 2026-12-26 on the owner's phone, against staging `0.15.1`.

## Result
| "Approve" to sent (median) | Before | After | Saved |
|---|---|---|---|
| One card, tapped after 4 s | 1.87 s | **0.76 s** | 59% |
| One card, tapped at once | 1.77 s | **0.74 s** | 58% |
| 20 cards of one kind, tapped after 4 s | 5.57 s | **1.02 s** | 82% |

- All 40 proofs were verified. In every phase the slowest approval after the change was faster than the fastest one before it.
- **The goal of 0.5 s is not met.** The ledger is no longer the reason: no read is left after the tap.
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
- **What is left:** about 0.15 s to build the proof, 0.2 s to send it, 0.13 s to find the cards, and **0.4 s for everything else**. In the first approval 0.29 s of it lies between the chosen card and the start of the proof. What happens there is the second look at the cards and reads from the wallet's storage; which part takes how long is not measured. It grows with the number of cards.

## Conditions and limits
- Xiaomi 11 Lite NE, Android 14, on battery (53% to 50%), battery saver off, good Wi-Fi.
- One phone and one network, and "before" always ran first.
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
**The SDK's framework log is silent in an app that uses the AWS face-check add-on.** The add-on brings slf4j 2, which ignores the SDK's slf4j 1.7 binding, so a customer's `LogSink` gets the SDK's own lines but none of the framework's. The Demo app uses this add-on too. Not fixed; only the measuring build works around it.
