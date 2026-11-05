# Credential revocation and suspension (MTB theme A): plan

**Status (2026-11-03):** owner decisions 1–6 taken as recommended (owner, 2026-11-02). **R0 done** (the Node part
passed; the phone check waits for the first staging release candidate). **R1 to R7 done locally, uncommitted**: unit
tests pass and `dev-revocation-check` passed 15/15 against a local ledger (33). R2 and R3 ship together (see R3). Console
approvals hold reinstate only (owner, 2026-11-03). The console has not been driven in a browser yet (the e2e waits for
staging), nor the SDK on a phone. Next: R8 and R9 (staging), each step with the owner's go-ahead. Changes R0 made are marked *(R0)*. Evidence goes in `33-credential-revocation-findings.md` (31 is kept for the Prism findings, 30).

## Context
v1 left revocation out by decision (4-init §12.3): credential definitions are published with
`supportRevocation: false`, which cannot be changed later, and a credential ends only at its `expiresOn` date.
MTB's sheet answers Comply to 6.16 ("credential suspension and revocation management"), 6.92 (a dashboard of
issued, revoked, suspended and expired credentials) and, in the remark of 2.14, revocation under maker-checker.

**Why now:** this is the one gap that grows with time. Every credential issued under a non-revocable definition
stays outside revocation for its whole life, and the only fix is to issue it again. Production (W5) has not
started, so only staging and demo credentials are affected today.

**Why on the ledger:** a proof is zero-knowledge. The verifier never learns which credential answered, so the
platform cannot check a list of its own at proof time. Only the AnonCreds revocation registry lets the holder prove
"not revoked" without saying which credential it is.

## What exists (read 2026-11-02)
- **Holder, the Kotlin framework (upstream code, unchanged by our fork):**
  - downloads the tails file when it stores a credential (`CredentialService.processCredential`);
  - builds the non-revocation proof (`RevocationService.createRevocationStates`, ledger delta);
  - marks a candidate as revoked from the ledger (`ProofService.getRevocationStatusForRequestedItem`);
  - has an upstream test, `RevocationTest`.
  - The SDK already leaves revoked candidates out of `ProofRequestOptions` and refuses them in a selection (`Mappers.kt`).
- **Holder gaps:**
  - The tails download is a plain `URL.readBytes()`. It doesn't use the framework's HTTP client, so it has no ISRG fallback (F8) and Android 7.0 cannot fetch from a Let's Encrypt host. It also has no size limit, and it doesn't check the file against `tailsHash`.
  - `autoSelectCredentialsForProofRequest` filters revoked attributes, then takes `attributeArray[0]` anyway. The SDK doesn't call it.
- **Issuer, Credo 0.7:**
  - `AnonCredsApi` has `registerRevocationRegistryDefinition`, `registerRevocationStatusList` and `updateRevocationStatusList`.
  - The Indy VDR registry supports `endorserMode: 'external'` for both ledger writes.
  - Un-revoking works: `issuedCredentialIndexes` writes the index back as issued on the ledger, so suspension can be undone.
- **Issuer gaps:**
  1. **The legacy `indy` format we use with issue-credential v1 never issues a revocable credential.** `LegacyIndyDidCommCredentialFormatService.acceptRequest` calls `createCredential` without a registry, an index or a status list. Only the `anoncreds` format (issue-credential v2) does, and the Kotlin holder's v2 doesn't speak it.
  2. **The external-endorser trap, again (T2).** `registerRevocationRegistryDefinition` creates the registry's private key and stores it only when the call ends `finished`. With an external endorser, the first call ends at `action` and the key is lost. The second call, with the endorsed transaction, makes a new key and tails file that don't match what the ledger gets.
  3. Credo doesn't choose a registry index. The issuer has to give one.
- **Verifier, Credo 0.7:** `AnonCredsRsVerifierService.verifyTimestamps` accepts a status list older than the request's `from` only if the ledger has no newer entry at `from`. So a holder cannot prove against the state from before its revocation, provided the request sets `from`.
- **Endorser:** signs NYM, SCHEMA (101) and CLAIM_DEF (102) only (`endorser-service/src/policy.ts`).
- **Ledger rules *(R0)*:** the first entry of a registry is an ADD and needs an ENDORSER signature. Every later entry is an EDIT, and the owner's signature is enough (indy-node's default `edit_revoc_reg_entry`, the same in 1.12.6 and 1.13.2). Revocations need no endorser.
- **Edge:** Caddy already serves static files (`/srv/genesis` on `GENESIS_HOST`). Phones already reach `AGENT_HOST`, and since connections' DID documents name it, that hostname is already permanent.

## Design

### Model
- **Revoke** is final. **Suspend** writes the index as revoked on the ledger. **Reinstate** writes it back as issued.
- A verifier sees "revoked" in both cases. Only the platform knows suspended from revoked.
- From the moment the ledger entry is written, every proof request fails to find that credential.
- A credential's revocation status is `active`, `suspending`, `suspended`, `reinstating`, `revoking` or `revoked`. It is null for a credential of a non-revocable definition.
- Expiry stays: `expiresOn` and its mandatory predicate are unchanged (owner decision 5).

### Flow
```
platform-api ── revoke / suspend / reinstate ─▶ agent-service: queue (registry, index, op)
                                                    │  one batch per registry at a time
                                                    ├─ updateRevocationStatusList, signed by the tenant alone (R0)
                                                    ├─ submit ─▶ ledger (REVOC_REG_ENTRY, an EDIT)
                                                    └─ outbox: revocation published ─▶ platform-api ─▶ webhook
phone ── proof (non_revoked: from = to = now) ─▶ ledger delta + tails file (cached) ─▶ agent-service verifies
```

### Registries
- One or more per revocable credential definition. The default size is 10,000, to be confirmed by the R0 measurements.
- Larger registries mean bigger tails files on phones. Smaller ones mean more ledger writes and a smaller crowd to hide in: the registry id is visible to verifiers, the index is not.
- Created with the credential definition, in the same state machine. A definition is `published` only when its first registry is active.
- The next registry is created at 80% use. A full registry moves to `full`.
- **Private key:** saved in the tenant's Askar store right after creation, before endorsement (gap 2). It never sits in plain Postgres.
- **Records *(R0)*:**
  - the definition record and the private record are saved under the unqualified id (issuing asks for it) **and** the qualified id (the status-list calls ask for it);
  - both definition records carry `issuanceType: ISSUANCE_BY_DEFAULT` in their metadata, or status lists cannot be built.
- **Tails files:**
  - a Credo `TailsFileService` of ours writes them to the `tails` volume, named by their hash;
  - the edge serves `https://<AGENT_HOST>/tails/<hash>` read-only and immutable;
  - the URL is written into the registry definition on the ledger and **can never change**. `TAILS_BASE_URL` is set once by `init.sh`, and `deploy.sh` refuses to change it.
  - The files are public, but losing them stops issuing and revoking on their registry, so they go into the nightly backup and the DR rebuild.
- **Cost:** no new component. No tails server: Caddy serves files and agent-service writes them.

### Issuing
- `RevocableLegacyIndyCredentialFormatService` extends Credo's legacy format and replaces it in `root-agent.ts` (gap 1). It runs Credo's own `acceptRequest` inside an `AsyncLocalStorage` context, and a wrapper on the issuer service adds the registry input to `createCredential`. That keeps Credo's value encoding, which is not exported (R0). For a revocable definition, `acceptRequest`:
  - allocates the next index of the active registry, idempotent per exchange;
  - fetches the current status list;
  - calls `createCredential` with the registry, the index and the status list;
  - keeps the registry id and index on the exchange record. The outbox event carries them to platform-api, which keeps them after retention and erasure scrub everything else.
- The index is allocated at `acceptRequest`, not at the offer, so offers nobody accepts don't use up slots.
- The wire format doesn't change (v1, `hlindy/cred-abstract@v2.0`). The credential just carries `rev_reg_id` and a witness.

### Revoking
- **One table *(as built)*:** `revocation_allocations`, one row per issued revocable credential: its registry and index, what the platform asked for (`status`), what the ledger shows (`ledger_status`), and `pending_since` while they differ. No separate change or batch tables.
- **The worker compares, then writes:** per registry with pending rows, read the status list from the ledger, write the difference as one entry, mark the rows, and put one `revocation` row per credential in the outbox.
  - A crash between the write and the marking is harmless: the next run finds nothing to write and only marks.
  - A suspend undone before the worker ran writes nothing, but is still reported, so the platform never waits.
- **Batching:** one run per registry at a time, every `REVOCATION_INTERVAL_MS` (2 s). That serialises the ledger's `prevAccum` chain and turns a burst into one write (R0: 30 indexes, one write, 0.8 s).
- **No endorser *(R0)*:** an update is an EDIT, so agent-service signs and submits it with the tenant's key.
- **Indexes** outside 1 to size − 1 are refused before writing: anoncreds would drop them silently (33).

### Proof requests
- `buildProofRequest` always sets `non_revoked: { from: now, to: now }`, mandatory like the expiry predicate. R0 showed why: with `to` only, a presentation built on the status list from before a suspension was **accepted**; with `from` it was refused.
- A credential of a non-revocable definition answers a request with `non_revoked` (R0), so templates can list old and new definitions together during the move.

## Owner decisions
1. **Every new credential definition is revocable, with no option.** Recommended.
   - **Cost:** two ledger writes per registry; phones download one tails file per registry (about 2.5 MB at 10,000, to be measured); a proof takes a little longer (to be measured).
   - **Why no option:** a definition published non-revocable can never become revocable, and a per-definition switch adds a second issuing path.
   - Existing definitions stay as they are.
2. **Suspension is a reversible revocation on the ledger** (above). Recommended. There's no platform-only alternative, because the platform cannot tell which credential answered a proof.
3. **Who can revoke:**
   - the API key, because the bank's backend reacts to account events. It isn't held, as issuance by API isn't held (row 6.100);
   - the console, with a new portal action "Revoke and suspend credentials". **Changed 2026-11-03 (owner):** only *reinstate* is held for a second person when the organisation has approvals switched on. Revoke and suspend only close access, and the approvals rule (22 C17) never holds an emergency stop. Row 2.14's remark is met for the direction that reopens access.
   - Recommended.
4. **Existing credentials.** They stay valid until they expire. A tenant publishes a revocable definition next to the old one (same schema, tag `revocable`; the console offers the button) and points its backend's offers at it. Templates that name the schema accept both. *(R4: deprecation works per schema version, so it would also stop the revocable definition; the old definition is simply no longer offered.)* When the old credentials have been issued again or have expired, a template can name the revocable definition alone. No migration tool. Recommended, since only staging and demo tenants have credentials.
5. **Expiry stays mandatory.** Recommended: it is free, it works for a verifier that never reads the ledger, and the dashboards use it.
6. **Erasure doesn't revoke.** Erasing personal data and ending a credential are separate requests; the erase dialog and the API guide say so. The registry id and index are kept after erasure, so a credential can still be revoked later. Recommended.

## Work

### R0. Spike on the local von-network (~2 d, before anything else)
- Credo 0.7 issuer with the format subclass, our endorser flow for 113 and 114, and the sample app on the phone with SDK 0.3.0. Run each case:
  - issue, prove, suspend (fails), reinstate (passes), revoke (fails);
  - a template listing a non-revocable and a revocable definition, answered by each;
  - a presentation built on a status list from before the revocation (anoncreds directly): refused.
- **Questions:**
  - Do indy_node 1.13.2's default auth rules need an endorser on REVOC_REG_ENTRY from a role-less author?
  - Does anoncreds-rs check the tails file against its hash?
- **Measure** at 1,000, 10,000 and 100,000:
  - tails file size;
  - registry creation time on the agent VM;
  - the phone's tails download and its proof time with and without revocation;
  - issuance core-seconds against the 0.63 baseline (19, "Sizing").
- The R0 result settles the registry size and the per-referent question.

### R1. endorser-service (~¼ d) — built
- New kinds, for a registry's creation only (R0):
  - `revocationRegistryDefinition` (113): author is the tenant's DID, the endorser field names ours, `credDefId` begins with the tenant's DID;
  - `revocationStatusList` (114): same, `revocRegDefId` begins with the tenant's DID. Only a registry's first entry comes here: one with `prevAccum`, or that revokes anything, is refused. So the endorser never signs a revocation.
- 113 counts toward the daily ceiling with schemas and definitions. A first entry is never refused by the ceiling, since its definition was already counted and refusing it would strand the registry.
- Tests next to `policy.test.ts`; the probes from R0 as cases.

### R2. agent-service (~6 d) — built
- **Configuration:** `TAILS_DIR`, `TAILS_BASE_URL` (without it no credential definition is published), `REVOCATION_REGISTRY_SIZE` (10,000), `REVOCATION_INTERVAL_MS` (2 s).
- **Migration 0003:** `revocation_registries`, `revocation_allocations`, `ledger_objects.revocable`. The role owns its database, so no new grants.
- **`revocation/registries.ts`:**
  - the registry state machine (`pending → … → active → full`), resumable;
  - the private key in Askar before endorsement, and the records under both id forms with `issuanceType`;
  - `slotAllocator` (atomic `UPDATE … RETURNING`, idempotent per exchange; starts the next registry at 80%);
  - `hasRegistryWithRoom`, `registryUsage`.
- **`revocation/tails.ts`:** files in `TAILS_DIR`, URL `${TAILS_BASE_URL}/<hash>`; never downloads.
- **`revocation/format.ts`:** the format subclass and the issuer-service wrapper, wired in `root-agent.ts`.
- **`revocation/changes.ts`**, **`revocation/worker.ts`:** the requests and the worker (above). The worker starts and stops with the service in `main.ts`.
- **Catalogue:** new definitions are published revocable and `publishCredentialDefinition` continues to the first registry. A row started before this change finishes non-revocable.
- **Offers:** a revocable definition without registry room is refused with 409.
- **Internal API:**
  - `GET` and `POST /tenants/:tenantId/credentials/:id/revocation` (`op`: `revoke`, `suspend`, `reinstate`);
  - the catalogue items carry `revocable` and `registries`;
  - the outbox feed has the `revocation` record type.
- `buildProofRequest`: `non_revoked: { from: now, to: now }`.
- **Tests:**
  - `test/revocation.test.ts`: the state rules, the status-list difference, and allocation and requests on Postgres;
  - `scripts/dev-revocation-check.ts`: everything above against a local ledger, with endorser-service's real API in the same process (33).

### R3. platform-api (~3 d) — built, except approvals (open question below)
- **Must ship with R2.** Before R3, platform-api's outbox consumer treated any record type it didn't know as a proof, so a `revocation` row would have been written into `proofs`. Now it has a `revocation` branch, and an unknown type is logged and skipped.
- platform-api revokes by credential exchange id. agent-service keeps the registry and index (`revocation_allocations`), so the platform needs no coordinates.
- **agent-service, as part of R3:** the allocator writes a `revocation` outbox row (`active`, previous state null) in the same transaction as the slot. So the platform learns a credential is revocable from the moment it is.
- **Migration 0017:** `credentials` gets:
  - `revocation` (what the ledger shows; null = not revocable);
  - `revocation_pending` (asked for, not written yet);
  - `revocation_changed_at` (ledger time);
  - `revocation_reason`;
  - `revocation_outbox_id` (its own replay guard, apart from `last_outbox_id`);
  - index `credentials_tenant_revocation_idx`.
- **Routes:** `POST /v1/credentials/:id/revoke`, `/suspend`, `/reinstate` (API key and console):
  - body `{ reason? }`; answers 202 with the view;
  - 409 for a credential that is not revocable or not issued, and for anything out of revoked; 404 for an unknown one;
  - erased credentials are accepted.
- **`credentialView.revocation`:** `{ status, changedAt, reason }` or null. `status` is one of active, suspending, suspended, reinstating, revoking, revoked. It is shown only for `credential-issued` and `done`. Operators see the reason masked.
- **List filter** `revocation=active|suspended|revoked|pending`.
- **Webhook `credential.revocation_changed`** (`data` = the credential view plus `previousRevocation`), sent when the change is on the ledger. The first, "now revocable" row sends none.
- **Erasure and retention** clear `revocation_reason`, and the reason inside stored webhook bodies. The revocation state stays.
- **Catalogue view:** `revocable` and `registries`; descriptions updated (publishing, schema expiry, proof requests).
- **`/v1/stats`:** `attention.revokedCredentials`, `suspendedCredentials`.
- **Not built:**
  - `/admin/stats` counts and a platform alert for a failed registry or a definition with no room (small; with R4);
- **Approvals (built 2026-11-03, owner's choice):** approval type `credential.reinstate` (on approval; owner, admin and member may ask and decide; the subject is the credential). The reinstate route answers `{ approval }` (202) from the console of an organisation that requires approval. Revoke and suspend are never held. An API key is never held. Test: 8/8 in `revocation.test.ts`, the suite 168/168.
- **Tests:** `test/revocation.test.ts` 8/8; the suite 168/168 (stats expectations updated for the new fields and index). The console typechecks.

### R4. Console (~2 d) — built, not yet driven in a browser
- **`features/tenant-data/revocation.tsx`** (shared by the portal and the operator area):
  - `RevocationBadge` (valid, suspending, suspended, reinstating, revoking, revoked; the ledger time and reason in its title);
  - `RevocationActions`: Suspend and Revoke on a valid credential, Reinstate and Revoke on a suspended one, nothing while a change is on its way. Each uses the existing confirm dialog (`RowAction` with `confirm`) with an optional reason; a held reinstate shows the "sent for approval" toast (`announceHeld`);
  - `RegistryCell` for the catalogue: "Not revocable", or "n of m issued", or "Registry being created" / "Cannot issue: publish it again".
- **Exchange lists and the customer page:** a Revocation column and the row actions (`ExchangeLists` takes a `revoker`); a Revocation filter on the credentials tab of the main list (the customer page has no such search field); the credentials export has a Revocation column.
- **Portal action `revoke`** ("Revoke and suspend credentials", statement `credential: ['revoke']`) in `permissions.ts`. Owner and admin hold it; a custom role gets it from the role editor.
- **Server function `changePortalRevocation`** (needs `credential: ['revoke']`). All three routes answer 202, so a held reinstate is told apart by its `approval` body (`unwrapHeld` alone treats every 202 as held).
- **Dashboard:** the "Credentials issued" tile reads "n revoked · n suspended · n expired · n in flight" (row 6.92). The operator's tenant page shows the same body. The expiring row no longer says credentials cannot be revoked.
- **Catalogue (portal and operator):**
  - a Revocation column;
  - "Publish a revocable credential definition" (tag `revocable`) on a schema whose definitions all predate revocation. The schemas list now reports which schemas have a revocable definition (`withRevocableDefinition`);
  - wording updated in the publish and schema dialogs.
- **Erase dialog:** says that erasing does not revoke (decision 6).
- **Not built:** the operator area has no revocation buttons (operators act on an organisation's request and erase; revoking stays with the organisation).
- **Tests:** console `vitest` 109/109 (new: the permission for owner and admin, a custom role, not members), `tsc` clean, the OpenAPI documents and `src/server/platform-api.d.ts` regenerated. **The browser e2e** (revoke, suspend, a held reinstate) runs on the first staging release candidate.

### R5. Android SDK 0.4.0 (~1½ d) — built, not yet on a phone
- **Fork change F12** (`RevocationService.downloadTails`):
  - fetches through the framework's client (ISRG fallback, F10 retry);
  - refuses a file over 50 MB;
  - checks the base58 SHA-256 against `tailsHash` before keeping it;
  - writes to a temporary file, then renames.
  - Also: `autoSelectCredentialsForProofRequest` takes a non-revoked candidate.
- **`Credential.revocable`**, and `OneTwoId.credentialStatus(credentialId)`: `Active`, `Revoked`, `NotRevocable`, or `Unknown` when offline. One ledger read. A suspended credential shows as `Revoked`, because the ledger has no separate state for it.
- `apiCheck`, unit tests for the hash check.
- **As built (2026-11-03):**
  - `proofs/TailsFile.kt` (fetch, limit, hash, temporary file, cached file re-checked); `RevocationService.downloadTails` calls it on `Dispatchers.IO`;
  - `ProofService` auto-select fix;
  - `Credential.revocable` (last, with a default); `CredentialStatus`; `OneTwoId.credentialStatus(id)`, which throws `NotFound` for an unknown id;
  - `sdk.api` regenerated: the `Credential` constructor changed (binary), so this is 0.4.0;
  - `FORK.md` F12, `VERSIONS.md` F1–F12.
  - **Tests:** `TailsFileTest` 5/5, framework suite passes, SDK 86/86. The CI task set passes (release unit tests, `apiCheck`, `assembleRelease`).
  - **Not done here:** `sdkVersion` stays 0.3.0 until the release (R9); `ktlintCheck` does not run on this machine (the plugin refuses ktlint 0.49.1, before this change; CI does not run it).
- **Apps still on SDK 0.3.0** can store revocable credentials on Android 7.1.1 and later. Not on 7.0 behind Let's Encrypt, and without the hash check. The guide recommends 0.4.0.

### R6. Infrastructure (~1½ d) — built and checked locally; the DR rehearsal waits for staging
- **Tails directory:** a host directory `TAILS_DIR` (default `/opt/12id/tails`), the same pattern as `GENESIS_DIR`, not a Docker volume. agent-service mounts it read-write at `/var/lib/12id/tails`; the edge mounts it read-only at `/srv/tails`. `deploy.sh` creates it owned by uid 1000 (the image's `node` user; on some hosts the deploy user is not 1000, 29).
- **No new setting:** `compose.agent.yml` sets `TAILS_DIR` and `TAILS_BASE_URL=https://${AGENT_HOST}/tails`, plus `REVOCATION_REGISTRY_SIZE` (`AGENT_REVOCATION_REGISTRY_SIZE`, default 10,000). The agent's hostname is already permanent.
- **The guard:** `deploy.sh` (agent and edge stacks) records the URL in `$TAILS_DIR/.base-url` on the first deploy and refuses a later one with another `AGENT_HOST` (exit 3). `init.sh`'s verify step checks the recorded URL.
- **Caddyfile:** on `AGENT_HOST`, `GET|HEAD /tails/<base58 hash>` only, under the agent's per-IP limit. `root /srv`. `Cache-Control: immutable` and `application/octet-stream` only when the file exists, so a 404 is never cached. `.incoming` and `.base-url` are not reachable.
- **Backups:** `backup-postgres.sh` writes `tails.tar.age` (everything but `.incoming`). `dr-rebuild.sh` restores it and gives it to uid 1000. Backups made before this have no tails file.
- **Monitoring:**
  - postgres-exporter query `agent_revocation` (`registries_failing`, `definitions_without_room`, `oldest_pending_change_seconds`);
  - alerts `RevocationChangesStuck` (critical: over 5 minutes, verifiers still accept a revoked credential), `RevocationRegistryFailing`, `RevocableDefinitionCannotIssue`;
  - `pg-roles.sh` grants the monitoring role SELECT on the three tables.
- `offline-kit.sh`: nothing new, since no image is added.
- **Checked here:** `bash -n` on the four scripts; the YAML files parse; `caddy validate` with the 12id Caddy image passes. The tails route was run in that image against a test directory: the file 200 with the headers; a missing hash, `.incoming` and `.base-url` 404 without them.
- **Not yet:** a DR rebuild with issuing on an existing registry afterwards (staging), and the runbook text (R7).

### R7. Documents (~1 d) — written
- **`services/platform-api/docs/credential-model.md`:**
  - "Revoking and suspending" replaces "No revocation": the three actions, timing, the webhook, what a verifier and the wallet see, registry privacy, the tails download;
  - moving credentials of an old definition (the console button, tag `revocable`; deprecation is per schema version, so it is not used);
  - a lost or stolen phone: revoke its credentials (the wallet key is not tied to the screen lock);
  - a checklist item.
- **`data-protection.md`:** erasure does not revoke, and a credential stays revocable after erasure; the reason is erased.
- **`api.md`:**
  - "Revoking and suspending" (routes, statuses, 409s, the webhook);
  - the `revocation` list filter; what an API key can do;
  - the expiry and erasure notes.
- **`docs/site/index.md`:** the two guide descriptions.
- **`sdk-android/docs/integration.md`:** "No recovery; expiry and revocation" with `Credential.revocable`, `credentialStatus` (example) and the tails download. The Gradle version numbers change at release (R9).
- **Infrastructure documents:**
  - `infra/self-host.md`: the agent hostname is permanent, tails in the backups, the revocation alerts;
  - `runbooks/backup-restore.md`: `tails.tar.age`;
  - `runbooks/disaster-recovery.md`: what a restore does to revocation;
  - `runbooks/platform-api.md`: the checks behind the alerts;
  - `runbooks/console.md`: the new action, and reinstate held for approval.
- **4-init** §2.2, §4.7, §12.3 and traps 4, 6, 7: italic pointers to this plan.
- **Found while writing the DR runbook:** after a restore, a registry's `next_index` rolls back, so a slot handed out after the backup could be handed out again (revoking one credential would revoke both). `dr-rebuild.sh restore` now retires every active registry (`status = 'full'`), and the runbook says to do the same after a manual restore of `agent_service`.
- **Left for the release:** the MTB gap analysis rows (6.16, 6.92, 2.14), the SDK guide's version numbers, `VERSIONS.md`.

### R8. Staging data (~½ d)
- Revocable definitions for the smoke tenants and the MTB demo tenant; their templates list both.
- `CRED_DEF_ID` values in the smoke environment files.

### R9. Release (~½ d)
- Platform `v0.12.0` (the Prism plan, 30, moves to the release after it) and SDK `0.4.0`.

## Verification
1. **Unit:** R1, R2, R3 and R5 tests; every existing suite unchanged; `apiCheck`.
2. **New smoke `smoke:revocation-credo`** (Credo holder in Node, as `smoke:biometric-credo`), on staging:
   - issue, prove;
   - suspend → the webhook arrives, the proof finds no credential;
   - reinstate → it proves again;
   - revoke → it fails; reinstate after revoke → 409;
   - revoke after erasure;
   - the console path held for approval;
   - 30 revocations at once → one or two ledger writes.
3. **Phone, `smoke:sdk-android` with SDK 0.4.0:**
   - the tails file downloaded and verified;
   - a proof with revocation;
   - after a suspension the request offers no candidate, and `credentialStatus` says `Revoked`.
   - A template with an old non-revocable and a new revocable definition.
4. **Regression:** `smoke:biometric-credo` 30/30, `e2e:staging`, both Credo smokes, and a load run against the 19 baseline for issuance rate and latency.
5. **On premises:** the air-gapped host from 29: `init.sh` with `TAILS_BASE_URL`, issue and revoke with no internet.

## Not in this plan
- **The revocation notification message to the holder** (Aries RFC 0183). The Kotlin holder doesn't handle it. `credentialStatus` lets the app check instead.
- **Revoking every credential of a connection in one call.** Later, if banks ask; the API can loop.
- **W3C status lists, and `anoncreds` format with issue-credential v2.** Not needed while the holder speaks the legacy format.
- **Issuing existing credentials again automatically.**
- **iOS (W6).**

## Size
About 4 weeks for one engineer:

| Part | Days |
|---|---|
| R0 spike | done |
| R1 endorser | ¼ |
| R2 agent-service | 6 |
| R3 platform-api | 3 |
| R4 console | 2 |
| R5 SDK | 1½ |
| R6 infrastructure | 1½ |
| R7 documents | 1 |
| R8 staging data | ½ |
| Staging, phone and release | 2 |

R0 removed two risks: revocations need no endorser, and a non-revocable credential answers `non_revoked`. The one left is the Kotlin holder against a Credo issuer, checked on the phone at the first staging release candidate. A failure there is a fork change.

**MTB after release:** 6.16 Missing → Have, 6.92 Partly → Have, 2.14's remark met for revocation.
