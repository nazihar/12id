# Approval before a credential is issued: plan

**Status:** built 2026-12-12 on the owner's go ("ok go ahead, build it"). **Released 2026-12-12 as platform `v0.15.0`** (staging on `0.15.0-rc.1`, every check passed, phone check passed); reference app v11. Evidence and the deviations from this plan: `37-issuance-approval-findings.md`. Release: platform `v0.15.0`, with no SDK release.

## Context
- **MTB row 6.100, "Credential Approval Queue: review and approve credential issuance requests"**, answered Comply. The remark says routing issuance to a review and approval queue is delivered during implementation. Rows 2.14, 2.37 (item 8) and 6.80 now point to it (remarks corrected 2026-12-12). The gap analysis has it as Missing, theme H.
- **Today:** the bank's backend calls `POST /v1/credentials/offer` with its API key, and 12iD sends the offer to the phone at once. If the credential definition has a face-check policy, the offer goes out held: the wallet sees it, but it cannot be accepted before the check passes (`runGated`, Phase 6).
- **The approvals of `v0.6.0` (C17–C19) hold console calls only.** An API key never reaches a held route (`approvals/gate.ts`). The change-request store, its rules (the person who asked never decides, 7-day expiry, audit rows) and the console's Approvals pages are reused below. The gate's replay is not.

Decided by the owner, 2026-12-12:
1. **Held before sending.** Nothing reaches the phone until a person approves. The alternative, sending the offer held like the face check, would show the customer details nobody has checked yet. A rejection would then leave an offer on the phone that never completes.
2. **Switched on per credential definition**, off by default. A bank that issues thousands a day cannot read each one, so it picks the definitions where a second look matters.
3. **A reference photo sent with the offer waits with the request.** It is deleted when the request closes, and with the customer's data on erasure.
4. **No rules yet**, such as "hold only above an amount". They belong with approval levels (row 6.81) and the workflow designer (row 6.125).

## What the bank's backend sees
**`POST /v1/credentials/offer`** for a definition that needs approval stores the call and answers `202`:

```json
{ "status": "awaiting-approval",
  "issuanceRequest": { "id": "…", "externalId": "…", "connectionId": "…", "credentialDefinitionId": "…",
                       "status": "pending", "requestedAt": "…", "expiresAt": "…" } }
```

The body carries no credential exchange id, because none exists yet. The answer for a definition without approval is unchanged. A client tells the two apart by `issuanceRequest`, and the guide shows both. Validation runs before anything is stored, so a bad call still gets its `400`, `404`, `409` or `422`: the connection, the definition and its registry room, the attributes, and the reference photo if the definition has a face-check policy.

**The webhook gets a new event, `credential.issuance_request_changed`**, with the request's view and its new `status`:
- `approved`: the offer has been sent. `credentialId` is the new exchange id, and the usual `credential.state_changed` events follow with the same `externalId`.
- `rejected`, with the approver's `reason`.
- `expired`: nobody decided within 7 days.
- `cancelled`: the bank's backend withdrew it.
- `failed`: approved, but the offer could not be sent any more (for example the connection was removed, or the definition was deprecated or has no registry room). `reason` says which.

The event is opt-in like every other event type: an endpoint's `events` list must include it, and the console's webhook form offers it.

**New routes, API key scope:**
- `GET /v1/issuance-requests`, with filters `status`, `credentialDefinitionId`, `externalId` and `connectionId`, paged like the other lists.
- `GET /v1/issuance-requests/:id`.
- `POST /v1/issuance-requests/:id/cancel`. Only a pending request can be cancelled.

The views carry no attribute values. The bank's backend has them already, and keeping them out keeps webhook bodies free of personal data.

## platform-api
- **Store: `change_requests`, new type `credential.issue`.**
  - `executor: platform`, `apply: on_approval`, `subject: null` (any number may wait), `custom: true`.
  - The route writes the request itself: `body` holds the validated call (connection, definition, attributes, externalId and the reference photo); `requestedBy` is the API key id, labelled with the key's name; `requestedByRole` is `api_key`.
  - `summary` names the definition and the connection's label, never an attribute value.
  - Reusing the store gives expiry, `decide`, `cancel`, `purgeClosed` and the audit rows (`approval.requested`, `.approved`, `.rejected`, `.expired`) without new code.
- **Setting: migration `0018_issuance_approval`, a table `issuance_approval (tenant_id, credential_definition_id, required)`.**
  - Read through the same lookup as the face-check policy: catalogue id or ledger id.
  - Shown as `issuanceApproval: boolean` on the credential definition view.
  - Changed with `PUT /v1/catalogue/credential-definitions/:id/issuance-approval { required }`, console scope. Turning it **off** is itself held (approval type `catalogue.issuance_approval`) when the organisation's approvals switch is on, because it weakens a check. Turning it on is never held.
- **Applying.** The body of today's offer route moves into `sendOffer(deps, tenant, call)`, and the route calls it. Approving a `credential.issue` request calls `sendOffer` with the stored call:
  - the face-check path runs as today (`runGated`), and the check's TTL starts at the approval, not at the request;
  - success marks the request `applied` and emits `approved`;
  - an error marks it `failed`, keeps the platform's message, and emits `failed`.
- **The body leaves when the request closes.** Approved, rejected, expired, cancelled and failed all set `body` to null in the same update, and the reference photo goes with it. The closed row keeps who, when, the decision and the reason.
- **Who decides.** A console member with the new action **Approve credentials** (statement `credentialIssue: ['decide']`), or an operator. Two separate actions, so a bank can let its KYC staff approve credentials without letting them approve configuration, and the other way round. An API key never decides.
- **Bulk decisions.** New `POST /v1/approvals/decide { ids, decision, reason? }`, console scope, up to 100 ids. Each id is decided on its own and the answer lists each outcome, so one stale request does not fail the rest.
- **Erasure.** Erasing a connection (`eraseConnection`) cancels its pending `credential.issue` requests and drops their bodies. A pending request has no exchange to erase. Withdrawing it (`cancel` from the API, or rejecting it in the console) is the way out.
- **Expiry sweep.** `expireDue` already runs on the sweep. It now emits `expired` for `credential.issue` requests and drops their bodies.
- **Dashboard.** The organisation's overview counts pending issuance requests in its attention list, linked to the console page.

## Console
- **Approvals → "Credentials" tab**, a server-paged data table built from the canonical shadcn recipe, with row selection, the toolbar's one search box and a definition filter. Each row shows the definition, the connection's label, `externalId`, the API key, the request time and the expiry.
- **Opening a request** shows the attribute values and the reference photo, if one was sent, to a member with Approve credentials. Opening it writes the audited read that other personal-data views write.
- **Approve, or Reject with a reason**, for one request or for the selected rows, with a confirmation that names the count.
- **Catalogue → credential definition:** a switch, "Approve each credential before it is sent", next to the face-check policy.
- **Roles:** the action "Approve credentials" in the role editor. The built-in owner and admin roles get it.
- **Webhook form:** the new event type in the list.

## Reference integration
**The SDK does not change:** the phone only ever sees a normal offer, later. The demo backend learns the new answer:
- `/enrol` records `awaiting-approval` and stores the request id;
- the webhook moves the customer on when the request is approved, and shows the reason when it is rejected;
- the app's card screen says "Waiting for the bank to approve your card" while the request waits.

This is about half a day, and it gives client developers working code to copy. The owner can drop it.

## Docs
- **Integration guide:** "Approval before issuing" (what the backend receives, the new event, cancelling, what the customer's app should show while it waits).
- **OpenAPI:** the second `202` body, the three routes and the event.
- **Console guide:** the tab, the switch and the action.

## Cost
About 6 to 7 days:

| Part | Days |
|---|---|
| platform-api: type, setting and migration, `sendOffer`, routes, event, bulk, erasure, expiry | 3 |
| console: tab with selection and bulk, request view, switch, action, webhook form | 1.5 |
| reference backend and app, docs | 1 |
| staging: rc, checks, phone | 0.5 to 1 |

There is no new service, no new secret and no SDK release.

## Verification
- **Unit:**
  - **platform-api:**
    - a held offer stores its request and makes no agent call;
    - validation errors are unchanged;
    - approve sends the offer, with and without a face-check policy;
    - reject, expire, cancel and failed each emit their event and drop the body;
    - the API key, a member without the action, and the person who asked cannot decide;
    - bulk with one stale id;
    - erasing the connection cancels its pending requests;
    - turning the setting off is held when approvals are on.
  - **console Vitest:** the new action in the role helpers.
- **Local e2e:** `e2e/issuance-approval.spec.ts`:
  - switch a definition on;
  - an offer through the API appears in the tab;
  - approve one, and the exchange appears in `offer-sent`;
  - reject one with a reason;
  - bulk approve two;
  - a member without the action sees the list but no buttons.
- **Staging:**
  - tag `v0.15.0-rc.1` and deploy the bundle;
  - run `e2e:staging`, `console-feedback-check`, `approvals-check` and both Credo smokes;
  - run a new `infra/smoke/issuance-approval-check.ts` (API and webhook: held, approved, rejected, expired by a short test TTL, cancelled, failed after the connection is removed).
- **Phone:**
  - with the reference app on MTB: enrol, the card waits, approve it in the console, and the card arrives with the face check;
  - a rejected enrolment shows the reason.

## Afterwards
- Gap analysis: row 6.100 Missing → Have. Rows 2.14, 2.37 and 6.80 keep their corrected remarks, but "during implementation" becomes "released in `v0.15.0`".
- Not in this release: approval levels (row 6.81), rules for when to hold, holding proof requests, and the workflow designer (row 6.125).
