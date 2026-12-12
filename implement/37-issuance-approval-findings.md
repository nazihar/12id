# 37 — Approval before issuing: findings

Plan: `36-issuance-approval.md` (MTB row 6.100). Built 2026-12-12 on the owner's go. **State:** committed (`a358d3d`, check `912fed5` and `1b9cb3c`) and pushed, CI green. Tag `v0.15.0-rc.1` built and released by CI. Reference app v10 released, then v11 (bank skins show a held card). **Staging runs `0.15.0-rc.1`** since 2026-12-12 (see "Staging, 2026-12-12"). Phone check passed 2026-12-12. **Released as platform `v0.15.0`** (tag on `1b9cb3c`, the rc.1 digests).

## What was built

**platform-api**
- `src/issuance.ts`: holds an offer as a `credential.issue` change request. It checks the offer first (the same 400/404/409/422 answers as a direct offer), and needs a reference photo when a face-check policy applies. `body` holds the values and the photo and is dropped when the request closes. `payload` holds only non-personal metadata. `apply` sends through the unchanged `sendOffer`, so the face check starts at approval. `settle` drops bodies of closed requests and sends the event. `cancelForConnection` is called on erasure.
- `POST /v1/credentials/offer` answers `202 { status: "awaiting-approval", issuanceRequest }` when the definition requires approval. Otherwise the answer is unchanged.
- Routes:
  - `GET /v1/issuance-requests` (filters: status, credentialDefinitionId, connectionId, externalId), `GET /v1/issuance-requests/:id` and `POST /v1/issuance-requests/:id/cancel`;
  - console only: `GET /v1/issuance-requests/:id/details` and `GET /v1/issuance-requests/:id/photo` (audited reads, masked for operators without a reason);
  - `GET /v1/issuance-approval` and `GET|PUT /v1/credential-definitions/:id/issuance-approval`.
- Change-request types:
  - `credential.issue`;
  - `catalogue.issuance_approval`: switching off is held when approvals are required; switching on never is.
- The general change-request list leaves `credential.issue` out unless `?type=` asks for it.
- Bulk `POST /v1/change-requests/decide { ids ≤ 100, decision, reason, type? }`. With `type`, other kinds answer "not found", so the console's "Approve credentials" can decide credentials only.
- Event `credential.issuance_request_changed`, with deterministic ids per request and status.
- Expiry: the sweep calls `issuance.settle()`.
- `/v1/stats` `attention.pendingIssuance`.
- Migration `0018_issuance_approval`: table `credential_definition_issuance` and index `change_requests_tenant_type_idx`.

**console**
- Approvals → **Credentials** tab:
  - server-paged table with shadcn row selection (TanStack `rowSelectionFeature` added to the shared `DataTable`), a reference search, and State and Credential filters;
  - bulk approve and reject (a reason is required to reject), each outcome reported;
  - a request view with the holder's label, the values and the reference photo.
- New portal action **Approve credentials** (`credentialIssue: ['decide']`). Owner and admin hold it.
  - "Approve changes" refuses a `credential.issue` request.
  - "Approve credentials" decides through the typed bulk route only.
- Catalogue → Credential definitions: an "Issuing" column, and a row action to switch approval on or off ("Manage setup", `catalogue: ['publish']`).
- The webhook form offers the new event, and the overview's attention list has "Credentials waiting for approval".

**reference integration**
- Backend: handles the `awaiting-approval` answer and the new event.
  - approved: `offer-sent`;
  - rejected: `rejected`, never offered again;
  - expired, cancelled or failed: `abandoned`, offered again on the next enrol.
- Android app:
  - while it waits, Home says "Your … card is waiting for … to approve it" with "Check again";
  - a rejected card says to contact the organisation;
  - the 60-second card wait asks the backend every 5 s and stops early when the card is held.
- Compiles. Not built as a release, not on the phone.

**docs:** `services/platform-api/docs/api.md` gained the section "Approval before issuing". The OpenAPI files are regenerated: 43 public paths, 91 console paths.

## Deviations from the plan
1. **Bulk route:** it is `POST /v1/change-requests/decide`, not `/v1/approvals/decide`, and it takes an optional `type`.
2. **Setting:** a table `credential_definition_issuance`, not `issuance_approval`. The route is `/v1/credential-definitions/:id/issuance-approval`, with no `/catalogue/` prefix. Added `GET /v1/issuance-approval`, which lists every definition with approval on.
3. **Event:** not strictly opt-in. An endpoint with no event filter (`events = null`, "all events") receives it, as it receives every event type. An endpoint with a filter gets it only when the filter includes it.
4. **List columns:** the list views carry `requestedByLabel` (for example `API key "core-banking"`). The holder's label (`connectionLabel`) is only in the details view, because it is personal data. So the tab's table shows the reference, not the holder's name; the request view shows the name.
5. **Operators:** platform-api lets an operator decide, but the operator's console has no Credentials tab yet. The operator's tenant overview links the count to the tenant's Approvals page.
6. **Console guide:** no separate console guide exists. The pages explain themselves, and api.md's section covers the console side.
7. **Agent-service down:** the Approvals page must open while agent-service is unreachable (found by `second-person.spec`). The definition names for the filter come from the catalogue and are optional; without them the filter is hidden.

## Evidence (local, 2026-12-12)
- **platform-api:**
  - `npm test`: 183 of 183 pass, including 14 in `test/issuance.test.ts`. `stats.test` was updated for `pendingIssuance`.
  - `tsc --noEmit` clean.
- **console:**
  - `tsc` clean;
  - vitest 20 files, 121 tests, including the new `test/issuance.test.ts` and the permissions case;
  - `vite build` passes, and `check:client` is clean.
- **console e2e,** against a local platform-api on 3510 whose agent-service is a stub in the spec:
  - `issuance-approval.spec` passes. It covers:
    - off by default, the offer is sent at once;
    - switching on in the Catalogue;
    - three offers held, nothing sent;
    - the overview counts 3 and links to the tab;
    - open one: values and holder shown; approve: the stub receives the offer;
    - select all and reject the other two with a reason;
    - the State filter shows "Rejected";
    - the backend reads `approved` (with `credentialId`) and `rejected` (with the reason).
  - Regression specs pass: `auth`, `second-person`, `roles`, `portal`, `lists`.
- **reference backend:** `npm test` 19 of 19, with two new flow tests. The Android app compiles (`:app:compileDebugKotlin`).

## Staging, 2026-12-12
- `deploy-rc.sh 0.15.0-rc.1` installed the bundle, then stopped at the first image pull: GHCR answered `unauthorized`. The VM's read token no longer works; even the running `12id-services:0.14.1-rc.2` is refused. Nothing was restarted. The previous tree was put back, so `/opt/12id/infra` again matches what runs (0.14.1-rc.2). The refused tree is kept as `/opt/12id/infra.failed-0.15.0-rc.1-pull`.
- The auto-mode classifier refused updating the demo backend on the VM (`/opt/12id-reference/backend`).
- The owner logged the VM in to GHCR again with a new read token. `deploy-rc.sh 0.15.0-rc.1 20261212-v0150rc1` then ran clean:
  - every service runs `0.15.0-rc.1`, and migration 0018 applied;
  - `check-inspect-clean`: 0 secrets found in `docker inspect`;
  - rollback: `/opt/12id/infra.prev-20261212-v0150rc1` and `release.env.prev-0.14.1-rc.2`.
- Checks on staging, all passed:
  - `issuance-approval-check` 18/18, with the `-R 3200` tunnel opened by Claude: the schema `smoke-held` and its credential definition `…:3:CL:8732:default` published; three offers held; reject, withdraw and approve; the holder received the approved credential (exchange `c274d929`); no value in any event; the switch was put back off;
  - `console-feedback-check` 36/36 and `approvals-check` 19/19;
  - `smoke:platform-credo` passed, and `smoke:biometric-credo` 30/30;
  - `e2e:staging`: 4 passed, 1 skipped (Prism, as usual).
- Demo backend updated on the owner's go (runbook `reference-demo.md`, "Updating the backend"): healthy, and the `tenant.json` check passed. The MTB tenant's endpoint `demo.…/webhooks/12id` receives every event (`events: null`), so it gets the new one. The backend issues credential definition `f903e10d…`. Next: the phone check.

## Phone check, 2026-12-12 (reference app v10, MTB Neo skin)
- Claude switched approval on for the MTB card definition `f903e10d…` as operator (actor `claude-phone-check`).
- The owner signed in on the phone. The demo backend's offer was held (`credential.issue` request `f2906dea…`), and the backend logged "connected, credential offered" with nothing sent.
- **Defect in app v10:** the bank skins (MTB Neo, Janata, Jubilee) draw their own home screens and still showed "This phone is not verified yet / Verify this phone". Only the Standard home screen had the waiting and rejected texts. Fixed in **app v11**: `cardBanner` in `Skin.kt` gives every skin's banner "Waiting for approval … Check again" or "Card not approved … contact them" (no button). Jubilee's "Check again" skips its explaining sheet.
- The owner approved the request in the console (Approvals → Credentials) at 09:41:28 UTC. The backend got `credential.issuance_request_changed` (approved) at 09:41:29 and logged "card approved".
- The owner tapped "Verify this phone". The card arrived; the face check passed (liveness 94.63, match 83.27); credential `7512a09c…` is `done` at 09:42:20.
- Approval was switched off again afterwards (`required: false`).
- An earlier sign-in on the same phone left request `9983fa82…` pending. The owner rejected it in the console later (09:53, with a reason); the backend logged "card rejected".
- **App v11 on the phone (MTB Neo), 2026-12-12:** approval switched on again, the app reset, a new sign-in. The owner saw "Waiting for approval" with "Check again" in place of "not verified yet". Request `f9bb8117…` was held at 09:57:18 and approved in the console at 09:57:43. The card arrived and the face check passed (liveness 95.45, match 82.36); credential `63b43871…` is `done`. Approval was switched off again afterwards.

## Afterwards
- Done after release: MTB gap analysis row 6.100 → Have; the remarks "during implementation" → "released in v0.15.0"; memory.
