# Demo scenarios that start outside the app: plan

**Status:** approved by the owner 2026-12-23 ("you can include it and start building"), with the two-digit number and without push for now. O2 to O4 are built and tested in the cloud. The pages are on staging (O5). Open: the rehearsal (O1), and the phone test and release (O6). Evidence: [`49-demo-outside-the-app-findings.md`](49-demo-outside-the-app-findings.md).

## Goal
Today both flows of the 12iD Demo app start on the phone. These four start somewhere else, and the phone only approves:

| | Scenario | Starts at | On the phone | The other screen then shows |
|---|---|---|---|---|
| 1 | Website sign-in | The bank's website on a laptop | "Sign in to the website?" | The customer's account |
| 2 | Call centre or branch | A staff page | "Jubilee staff want to confirm it is you", with a face check if staff ask for one | Green: customer confirmed |
| 3 | Large payment from a computer | The website, after 1 | The amount and the payee, with a face check from 5,000 | Payment approved |
| 4 | The bank stops a card | The 12iD console | The next approval fails | Suspended, then active again |

**No change to the platform or the SDK.** 1 to 3 change the demo backend and the Demo app. 4 needs no code, only a rehearsal.

## How 1 to 3 work
They are one mechanism with three screens on top:

1. The web page asks the demo backend, which asks 12iD for a proof on the customer's existing connection. The app's transfers already work this way.
2. The page shows "Approve on your phone" and a two-digit number.
3. The phone shows what is asked, and the same number. The customer approves or declines.
4. 12iD checks the proof and tells the backend. The page asks the backend every 2 seconds and moves on.

**The app does not need to be opened at the right moment.** While Home is on the screen, the app asks our own backend every 3 seconds whether something waits. If the app was closed, it finds the request when it is opened. The phone does not ring: that needs push (see "Not in this plan").

## What gets built

| Component | Why it is needed | What it costs |
|---|---|---|
| **App: requests that start elsewhere** | Today the app shows a request only after it started one itself | The main app work: one check on Home, and an approval and a result screen worded for each scenario. One app release |
| **Backend: requests from a web page** | A page needs to start a request, follow it and get the answer | A few routes in the existing server, still with no dependencies. One staging deploy |
| **Website pages** (`/bank`): sign-in, account, new payment | Scenarios 1 and 3 | Three plain pages in Jubilee's look, served by the same backend. No new address or server |
| **Staff page** (`/staff`) | Scenario 2 | One page, opened with a demo staff ID |
| **Two proof templates** in the console | The template's name is what the wallet shows. "Approve transfer" would be wrong for a sign-in | A few minutes in the console. Payments reuse "Approve transfer" and its 5,000 rule |

The templates are "Sign in to the website" and "Confirm it is you". Both disclose `memberId` and prove `level >= 1`, like "Approve transfer"; the second also has the face-check rule of scenario 2.

The privacy page gets a line about website sign-ins and staff checks, because it describes what the demo stores.

### Rules that keep it safe
- **One open request per customer, for 3 minutes.** A second one is refused while the first is open, or while the customer is approving something they started in the app. An approval that comes after the 3 minutes counts for nothing.
- **The answer belongs to one request.** Only the browser that asked can read the result, through a secret it was given. The member ID in the proof must be the one that was asked for.
- **Each request type has one place it can start.** The app cannot start a website sign-in or a staff check.
- **The two-digit number** answers the question a client will ask: "what if someone else types my member ID?" The customer sees a number that is not on their screen and declines. It lowers that risk but does not remove it, because a caller could read the number out.
- **The staff page opens with a fixed staff ID, `STAFF-1001`, shown under the box** (owner, 2026-12-23), so that anyone can present the demo without looking anything up. The cost: whoever finds the page can send a request to a demo customer whose member ID they know. Only the phone can approve it, and it ends after 3 minutes. A bank's staff would sign in as themselves.
- **If the card cannot answer** (suspended, expired), the app declines, so the other screen ends at once instead of waiting 3 minutes.

## The scenarios

### 1. Website sign-in
1. On the laptop, open `demo.12id.naziharitsolution.com/bank` and type the member ID (the app's Profile shows it as "Customer ID").
2. The phone asks "Sign in to the website?" with the number. Approve.
3. The laptop opens the account: name, balance and the same demo figures as the app. The browser session lasts 15 minutes.

**The message:** no password and no code by SMS, so nothing to steal.

**Member ID, not a QR code:** the app has no scanner. A QR code would add a camera screen or a link into the app, and shows nothing more about 12iD.

### 2. Call centre or branch
1. On the staff page, type the member ID the caller gives and choose "Confirm" or "Confirm with a face check".
2. The staff member reads out the two-digit number, so the customer also knows that the caller is the bank.
3. The customer approves. The page turns green with the name, the member ID and whether a face check was done. Before that it shows no personal data.

The face-check choice is a rule in the console ("require a face check when `faceCheck` ≥ 1"), and the backend sends 1 or 0. The payment rule works the same way with the amount.

### 3. Large payment from a computer
1. After 1, choose "New payment" on the laptop: 50,000 to one of the demo payees.
2. The phone shows the amount and the payee, runs the face check, and approves.
3. The laptop shows "Payment approved". A payment of 1,000 is approved without the camera.

**The message:** the amount is approved on a second device, so a hacked computer cannot change it unseen.

### 4. The bank stops a card (no code)
1. In the console, open the customer's card under Exchanges and choose **Suspend**. It is in force within seconds.
2. On the phone, send 1,000. Approving fails with "Your card cannot answer this request."
3. Choose **Reinstate** and send again: approved.

- **On app 15, use an amount under 5,000.** There the face check comes first, and only then the refusal. The new app refuses before the camera.
- **Use Suspend, never Revoke.** Revoke is final, and the phone then needs a new card.
- If the demo bank requires approvals, Reinstate waits for a second person. Check that in the rehearsal.
- After 1 to 3 are built it is stronger: the website sign-in and the staff check fail too.

This works in our phone test with the SDK's sample app, but it has not been recorded with the Demo app. So it is rehearsed before a client sees it.

## Steps

| Step | Content | Needs from the owner | Done when |
|---|---|---|---|
| O1 | Rehearse scenario 4 on the current app | The phone and the console | Suspended is refused, reinstated is approved; both are in 49 |
| O2 | The shared part and scenario 1 | Nothing | Backend tests pass: approved, declined, too late, second request, wrong browser, unknown member ID. The app builds |
| O3 | Scenario 2 | Nothing | The same tests for the staff page, with and without a face check |
| O4 | Scenario 3 | Nothing | Tests for a payment below and above 5,000 |
| O5 | Templates and staging | Create the two templates; **go-ahead for the deploy** | Pages are live and app 15 still works. A page whose template is not set up stays off, so the order does not matter |
| O6 | Test on the phone, then release the app | The phone and three face checks; **go-ahead for the release** | All four scenarios pass on the released app, with it open and closed; the demo script is in `infra/runbooks/reference-demo.md` |

I suggest **one deploy and one app release** for all three.

## The iOS Demo app
Plan [46](https://github.com/nazihar/12id/blob/claude/project-thread-8m3zuu/implement/46-ios-demo-app.md) copies the Android app's two flows and is not approved yet. These scenarios would add the same check on Home and the same two screens there. The web pages, backend and templates are shared, so they are built once. Scenario 4 needs nothing extra. If both plans go ahead, do this one first, so that iOS copies the finished version.

## Not in this plan
- **Push**, so that the phone rings while the app is closed. It needs a Firebase project, a push service in the app and in the backend, and a paid Apple account for iPhones. The demo works without it, so it can follow if clients ask.
- **Another organisation accepting the bank's card.** A proof template can only name the organisation's own cards today, so this is a platform change.
- A QR code, real accounts or balances, and other banks' looks.
