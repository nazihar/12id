# Cash without a bank card: plan

**Status:** done. Asked for by the owner on 2026-12-24; live on staging and in Demo app 17 the same day, and tested on the owner's phone. It is a fifth scenario beside the four of plan [48](48-demo-outside-the-app.md), on the same mechanism. Evidence: [`51-cash-without-a-bank-card-findings.md`](51-cash-without-a-bank-card-findings.md).

## The scenario
1. On the laptop, open `demo.12id.naziharitsolution.com/atm`: a pretend cash machine. Type the customer ID and choose 10,000.
2. The phone asks "Withdraw cash?" with the amount, and checks the face. Approve.
3. The machine shows "Take your cash" and pays out demo notes.

**The message:** no bank card and no PIN, so nothing to skim, copy or watch over a shoulder.

Since Demo app 18 the machine asks for the amount first and shows a QR code; the customer ID is the backup. See [52](52-qr-codes.md).

Under 5,000 there is no face check, like the payments. The machine offers 1,000 to 20,000.

## What gets built

| Component | Why it is needed | What it costs |
|---|---|---|
| **The page** (`/atm`) | It plays the cash machine | One page on the demo backend. One staging deploy |
| **Backend: a cash withdrawal** | Takes the customer ID and the amount; follows the phone's answer | One route; the rest is what `/bank` and `/staff` use |
| **App: wording and the amount** | App 16 ignores a request type it does not know | A few lines and one app release (17) |
| **Proof template "Withdraw cash"** | The wallet shows the template's name; "Approve transfer" would be wrong | A few minutes in the console |

No change to the platform or the SDK. `/atm` answers 404 until its template is set.

## The matching number goes away
The owner asked on 2026-12-24 to remove the two-digit number from every page and from the app. The phone now says where the request comes from and to approve only what the customer started.

- **What it costs:** a customer can no longer see that a request is not theirs by comparing. For a demo that is acceptable; the README tells integrators to consider it.
- **App 16** cannot find requests if the number is missing, so the backend still sends an empty one. App 16 then shows its "same number" note with no number. App 17 has neither, so release it together with the deploy.

## Steps

| Step | Content | Needs from the owner |
|---|---|---|
| C1 | Page, backend, app, tests | Nothing (done) |
| C2 | Merge; create the template; deploy; add `cashWithdrawal` to the VM's `tenant.json` | **Go-ahead** (done) |
| C3 | Release Demo app 17 | **Go-ahead** (done) |
| C4 | Withdraw 10,000 and 1,000, and decline one | The phone (done) |
