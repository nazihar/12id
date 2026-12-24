# Cash without a bank card: findings

Plan: [`50-cash-without-a-bank-card.md`](50-cash-without-a-bank-card.md).

## C1: built (2026-12-24)
- Backend: typecheck clean, 29/29 tests. New: a withdrawal of 10,000 sends the amount for the face-check rule; no result before the phone's answer; another customer's card is refused; bad amounts and unknown customers are refused; `/atm` is off without its template.
- Pages: clicked through in Chromium against the real backend code with a stand-in for 12iD: withdrawal, cancel, unknown customer, laptop and phone width. The website and the staff page were clicked through again without the number.
- App: compiles against SDK 0.6.5; the new and changed screens were drawn on the build machine and looked at.

**Found:** app 16 ignores a request type it does not know, so the page would wait 3 minutes for nothing. It also reads the number as required (`Backend.kt`), and without it finds no request at all.

**Not checked:** a real wallet, and app 16 against the new backend.
