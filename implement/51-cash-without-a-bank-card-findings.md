# Cash without a bank card: findings

Plan: [`50-cash-without-a-bank-card.md`](50-cash-without-a-bank-card.md).

## C1: built (2026-12-24)
- Backend: typecheck clean, 29/29 tests. New: a withdrawal of 10,000 sends the amount for the face-check rule; no result before the phone's answer; another customer's card is refused; bad amounts and unknown customers are refused; `/atm` is off without its template.
- Pages: clicked through in Chromium against the real backend code with a stand-in for 12iD: withdrawal, cancel, unknown customer, laptop and phone width. The website and the staff page were clicked through again without the number.
- App: compiles against SDK 0.6.5; the new and changed screens were drawn on the build machine and looked at.

**Found:** app 16 ignores a request type it does not know, so the page would wait 3 minutes for nothing. It also reads the number as required (`Backend.kt`), and without it finds no request at all.

**Not checked:** app 16 against the new backend.

## C2 and C3: staging and Demo app 17 (2026-12-24)
- PR 20 merged (`d7bc758`), demo backend deployed (run 51523639410), template "Withdraw cash" created (`59d87e99-4015-4257-a8e0-f7e6cd378ad5`), `cashWithdrawal` added to `tenant.json`. `/atm` answers 200 from outside.
- `reference-app-v17` released from the same commit (run 51526511415).

## C4: on the owner's phone (2026-12-24)
Updated from app 16 to 17 over adb: still signed in, the card kept.

| Test | On the phone | In the backend's records |
|---|---|---|
| Withdraw 1,000 | "Withdraw cash?", then "Withdrawal approved" | Approved, no face check |
| Withdraw 2,000, decline | "Withdrawal not approved" | Declined |
| Withdraw 10,000, by the owner | Not seen by us; the owner reported it tested with the face check | Approved, face check passed |
| Website sign-in, decline | The question, without a number | Declined, from the page's answer |

The first two and the sign-in were sent straight to the backend, not through the pages. What the cash machine showed after the 10,000 was not reported.

The balance on Home stays the same after a withdrawal, as after a transfer: the demo's figures are fixed.
