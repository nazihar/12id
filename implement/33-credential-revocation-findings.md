# Credential revocation and suspension: findings

Evidence for `32-credential-revocation.md`.

## R0. Spike (2026-11-02): Node part PASSED, phone part not run

**Run:** `services/spikes/src/r0-revocation.ts` against a fresh local von-network (indy-node 1.12.6, project
`vonr0`, `192.168.1.92`), local Postgres `12id-p2-postgres`. Throwaway code; logs in `services/spikes/*.local.log`
(not committed).

**Setup:**
- Issuer: Credo 0.7 root agent on Postgres (ProfilePerWallet), one tenant onboarded with the T2 author/endorser flow, a spike endorser DID (ENDORSER role through `/register`).
- Holder: a Credo holder over plain HTTP.
- Credential definitions: the tenant's non-revocable `default` (the "old" one) and a revocable `revocable`.
- One registry of 1,000.

```
verdicts: {
  "Q2 registry via external endorser": true,
  "Q1 revocable credential from the legacy format": true,
  "Q6 non-revocable credential answers non_revoked": true,
  "baseline revocable proof": true,
  "Q3 later entry accepted from the owner alone": true,
  "Q4 suspended refused": true,
  "Q5 stale timestamp refused with from": true,
  "Q4 reinstated passes": true,
  "Q4 revoked refused": true
}
=== R0 PASSED ===
```

### What the spike settled
1. **Q1, issuing.** The subclass of `LegacyIndyDidCommCredentialFormatService` works. Its `acceptRequest`:
   - allocates the index;
   - fetches the current status list;
   - runs Credo's own `acceptRequest` inside an `AsyncLocalStorage` context;
   - a wrapper on the issuer service instance adds registry, index and status list to `createCredential`.

   This reuses Credo's attribute encoding (`convertAttributesToCredentialValues` is not exported) and leaves the wire format unchanged. The holder stored the credential with registry and index 1 (injections: 1). The wrapper works for tenant agents: the issuer service is a root singleton.
2. **Q2, registry through the external endorser.**
   - Creation with `issuerService.createRevocationRegistryDefinition`, then the Indy registry's `registerRevocationRegistryDefinition` in two calls (action, then the endorsed transaction).
   - The private key was saved in Askar **before** endorsement, with state `created`, then set to `active` once the initial status list was on the ledger.
   - The initial status list goes through `AnonCredsApi.registerRevocationStatusList` (action, endorsed, finished).
   - Operation fields as signed: 113 `credDefId, id, revocDefType, tag, type, value`; 114 `revocDefType, revocRegDefId, type, value`. The draft endorser rules (author is the tenant, the endorser field is ours, `credDefId` / `revocRegDefId` start with the tenant's DID) refused all three probes:
     - an entry for another tenant's registry;
     - a definition for another tenant's credential definition;
     - a 114 sent as a 113.
3. **Two record traps (new; R2 must handle them):**
   - **Both id forms.** Credo looks registry records up by the exact id string. Issuing (legacy wire, unqualified ids) asks for `<nym>:4:<nym>:3:CL:<seq>:<tag>:CL_ACCUM:<tag>`. The status-list calls (`registerRevocationStatusList`, `updateRevocationStatusList`) ask for the qualified `did:indy:…/REV_REG_DEF/…`. So the definition record and the private record are each saved under both ids; the unqualified definition has `issuerId` and `credDefId` in unqualified form.
   - **`issuanceType` metadata.** `AnonCredsRegistryService` serves a definition from the local record first, and the Indy registry builds a status list only if that record's metadata has `issuanceType`. Without it: "Could not retrieve revocation status list … undefined". Set `RevocationRegistryDefinitionMetadata = { issuanceType: 'ISSUANCE_BY_DEFAULT' }` on both records.
4. **Q3, the endorser on revocation entries.**
   - **Only the first entry of a registry is an ADD**, which needs an ENDORSER signature (`add_revoc_reg_entry`: endorser, steward or trustee, and owner).
   - **Every later entry is an EDIT**, and `edit_revoc_reg_entry` is `owner_constraint` (any role, the owner signs).
   - Seen on the ledger: an update signed by the role-less tenant alone was accepted. indy-node 1.13.2's source (`phase0/indy-node-src`, `__version__` 1.13.2) and the running 1.12.6 have the same two rules, and our ledgers use the defaults (no `AUTH_RULE` anywhere in `infra/`).
   - **Consequence:** revocations, suspensions and reinstatements can be written by agent-service with the tenant's key, with no endorser round trip. R1 shrinks to the registry definition (113) and the first entry (114).
5. **Q4.**
   - suspend (index revoked) → Credo's holder finds no candidate ("Unable to automatically select requested attributes");
   - reinstate (`issuedCredentialIndexes`) → verified;
   - revoke → no candidate.
   - A request **without** `non_revoked` still accepts the suspended credential (`suspendedNoInterval: verified`), as expected.
6. **Q5, the stale timestamp.** A dishonest holder (Credo's revocation filter off, presentation built on the initial status list, from before the suspension):

   | Request | Result |
   |---|---|
   | `non_revoked: { from: now, to: now }` | **refused** (`Invalid proof`, verifier abandoned) |
   | `non_revoked: { to: now }` | **accepted** (`verified`) |

   So `from` is what makes a revocation stick. `buildProofRequest` must always set both.
7. **Q6.** A credential of the non-revocable definition answers a request with `non_revoked` (verified). So does a template listing the old and the new definition. **No per-referent fallback is needed;** templates can list both during the move.
8. **Q7, a corrupted tails file on the holder** (64 bytes flipped). Credo's holder builds the proof anyway and the verifier refuses it (`Invalid proof`). anoncreds-rs doesn't check the hash at proof time. Credo's holder checks it at download (`downloadToFile … verifyHash`); the Kotlin holder doesn't. So for an Android user a bad download means **silently failing proofs** (not a security hole). F12's hash check is confirmed as needed.

### Measurements (this PC; the agent VM will differ)

| Registry size | Tails file | Creation (tails generation) |
|---|---|---|
| 1,000 | 256,130 B | 0.8 s |
| 10,000 | 2,560,130 B (2.4 MiB) | 6.6 s |
| 100,000 | 25,600,130 B (24.4 MiB) | 67.7 s |

- **Tails file:** exactly 256 bytes per slot plus 130.
- **Registry of 1,000, end to end:** 5.5 s (creation, two endorsed writes, records).
- **Ledger writes for updates:** 0.16–3.0 s (the first update 3 s, then 0.2–0.3 s). 30 indexes in one entry: 0.8 s, one write.
- **Issuance, offer to done** (Credo holder, local): revocable 0.54–0.63 s, non-revocable 0.48–0.73 s. No visible difference.
- **Proof, request to verified:** revocable with `non_revoked` 1.17–1.48 s, non-revocable 0.51–0.74 s. About +0.6 s: the holder's and the verifier's ledger reads of the definition and delta, and the witness.
- **Oddity:** four writes made within about 10 s in one run came back with the same `txnTime`. An earlier run showed distinct times. Proofs were right in both; noted, not chased.

### Registry size
10,000 stays the default. A phone downloads 2.4 MiB once per registry, and the agent VM creates a registry in a few seconds. That's done at 80% use, in the background. 100,000 would be 24 MiB per phone and about a minute of CPU.

### Not run yet: the phone
The Kotlin holder against a Credo issuer with a revocable credential needs a mediator and the platform. The local stack has neither, so it waits for the first staging release candidate with R2 in it. Its specific checks:
- Kotlin's `assertRevocationInterval` (from = to, RFC 0441) against our requests;
- its witness against Credo's verifier;
- the tails download from `https://<AGENT_HOST>/tails/…` on Android 7.0 without F12.

If it fails, the fix is in the fork (F12 or a new F-row).

### Left running
The local ledger `vonr0-*` and `12id-p2-postgres`, for R2 development. The old Phase 0 ledger (`von-*`, made for IP `.88`) is untouched. Stop them with `COMPOSE_PROJECT_NAME=vonr0 ./manage stop` in `phase0/von-network` and `docker stop 12id-p2-postgres`.

## Index range (2026-11-02)
`services/spikes/src/r0-index-range.ts`, anoncreds directly, registry of 10:

| Index | Issue | Revoke |
|---|---|---|
| 0 | refused ("outside of valid range") | accepted |
| 1 to 9 | accepted | accepted |
| 10 (= size) | refused ("status list does not have the index") | **silently dropped** (nothing revoked) |

So a registry of *size* issues size − 1 credentials (indexes 1 to size − 1). The worker refuses any other index
before writing, since anoncreds would drop it without an error.

## R1. endorser-service (2026-11-02): built
- **Contract** (`credo-base/src/endorsement-contract.ts`): kinds `revocationRegistryDefinition`, `revocationStatusList`.
- **Policy** (`endorser-service/src/policy.ts`):
  - 113: the author is the tenant, and `credDefId` starts with `<tenantNym>:3:`;
  - 114: `revocRegDefId` starts with `<tenantNym>:4:`, there is no `prevAccum`, and nothing is revoked. Only a registry's first entry passes, so the endorser can never sign a revocation.
- **Ceiling:** registries count toward it. A first entry is exempt, because its definition was already counted.
- **Tests:** `npm test` 43/43 (new: two allowed, eight refusals, one ceiling case); `tsc` clean.

## R2. agent-service (2026-11-02): built, `dev-revocation-check` PASSED
- **Unit tests:** `npm test` 80/80, Postgres-backed ones included; `tsc` clean.
  - `test/revocation.test.ts`: the state rules, the status-list difference, slots 1 to size − 1 with the registry going `full`, idempotent allocation, the next registry taking over, requests and refusals.
  - It uses its own database, `agent_service_revocation_test`: test files run in parallel and `catalogue-page.test.ts` empties `ledger_objects`. That test now also clears the revocation tables, which reference `ledger_objects`.
- **Local check** `scripts/dev-revocation-check.ts` against the local ledger (`vonr0`). Everything runs in one process: endorser-service's real API signing with a throwaway ENDORSER DID, agent-service's root agent and modules, a Credo holder, and a tails file server. Registry size 6, so it rolls over.

```
ok   tenant onboarded
ok   cred def published revocable with an active registry
ok   endorser signed 113 and the first 114 only
ok   issued credential proves
ok   suspended: no proof
ok   reinstated: proves
ok   revoked: no proof
ok   reinstate after revoke refused
ok   outbox reports each change once the ledger has it        (suspended, active, revoked)
ok   exchange erased
ok   erased exchange revoked on the ledger
ok   two changes settled in one run
ok   registry 1 full, registry 2 active                        [["2","active",1],["1","full",6]]
ok   offers still accepted
ok   credential from registry 2 proves
=== revocation check PASSED (15/15) ===
```

- **Timings** (this PC):
  - publishing a credential definition with its first registry (size 6): 9.6 s for four endorsed writes;
  - one worker run: write, mark and outbox, 0.2–1.4 s (the logged figures include a 1.5 s pause);
  - the second registry was created in the background while issuing went on.
- **Found while building:**
  - **platform-api must ship with R2.** Its outbox consumer treats an unknown record type as a proof, so a `revocation` row would land in `proofs`. Plan R3 starts there.
  - The issuer's side of an exchange reaches `done` only when the holder's ack arrives. Erasing right after the holder stores the credential is refused (409, "only finished exchanges can be erased"). Correct behaviour; the check waits for it.
- **Not yet:** platform-api (R3), console (R4), SDK (R5), infrastructure (R6: the tails volume, the edge route, backups), documents, staging, and the phone check.

## R3. platform-api (2026-11-02): built, except approvals
- **Tests:**
  - `test/revocation.test.ts` 7/7: the first row sets `revocation` without a webhook; suspend → `suspending` → `suspended` with `credential.revocation_changed`; a newer request stays pending; 409/404; erasure clears the reason and keeps the state; dashboard counts; an unknown record type stays out of `proofs`.
  - `npm test` 167/167 (two stats expectations updated for the new fields and index); `tsc` clean; the console's `tsc` clean.
- **agent-service again:** `npm test` 80/80 and `dev-revocation-check` 15/15 after the allocator started writing the first `revocation` row. The check now expects the outbox sequence `null→active, active→suspended, suspended→active, active→revoked`.
- **Found:**
  - **The approvals rule.** `approvals/types.ts` (22 C17): "a change that only closes access (revoke, remove, ban) is never held: an emergency stop must not wait for a colleague. Erasure is not held either: the customer's backend can erase with its API key." Plan decision 3 (hold console revocations) conflicts with it. Revoke and suspend close access; reinstate reopens it, but the API key can do it too. **Asked the owner.**
- **Owner's answer (2026-11-03): hold reinstate only.** Built: approval type `credential.reinstate`; revoke and suspend are never held; the API key is never held. Test added (`revocation.test.ts` 8/8; suite 168/168).

## R4. Console (2026-11-03): built, not yet driven in a browser
- `vitest` 109/109, `tsc` clean. OpenAPI regenerated (`npm run openapi` in platform-api, `npm run openapi:client` in the console). Each of the three new paths repeats the full credential view inline, which is why `openapi.json` grew by about 1,600 lines.
- **Found:**
  - `unwrapHeld` treats any 202 as a held change. The revocation routes answer 202 normally, so the server function checks for an `approval` body instead.
  - **Deprecation works per schema version** (`setSchemaDeprecated` deprecates the schema and all its definitions). The plan's "deprecate the old definition" would also stop the revocable one. Corrected: the tenant points its offers at the revocable definition; templates naming the schema accept both (`templates.ts` takes every definition of the schema).
  - The customer page's search has no revocation field, so the revocation filter shows only on the main list.
- **Not yet:** a browser run. It will be the e2e on the first staging release candidate: revoke, suspend, and a reinstate held for approval.

## R5. Android SDK (2026-11-03): built, not yet on a phone
- **F12:** `TailsFileTest` 5/5 (a matching file is kept; a corrupted download is refused and not cached; over the size limit is refused; a good cached file is not fetched again and a bad one is; a 404 is an error). Framework suite passes; SDK 86/86; CI task set passes.
- **Public API:** `Credential.revocable`, `CredentialStatus { Active, Revoked, NotRevocable, Unknown }`, `OneTwoId.credentialStatus(id)`. `sdk.api` changed: new `Credential` constructor, `component7`, `getRevocable`.
- **Found:** `:ariesframework:ktlintCheck` fails before linting ("ktlint 0.49.1 is incompatible with ktlint-gradle. Please upgrade to 1+"). It was already broken before this change; CI does not run it.
- **Waiting for staging:** the phone run (Kotlin holder against our issuer with a revocable credential, the tails download from `https://<AGENT_HOST>/tails/…`, a proof with `non_revoked`, `credentialStatus` after a suspension).

## R6. Infrastructure (2026-11-03): built and checked locally
- `bash -n` on `deploy.sh`, `init.sh`, `backup-postgres.sh`, `dr-rebuild.sh`, `pg-roles.sh`; the YAML files parse (`js-yaml`); `caddy validate` with `12id-caddy:sha-f4d1849-dirty` passes.
- **The tails route, run in that Caddy image** against a test directory (`EDGE_TLS=internal`, `curl --resolve`):

  | Path | Answer |
  |---|---|
  | `/tails/<hash>` (exists) | 200, `Cache-Control: public, max-age=31536000, immutable`, `application/octet-stream` |
  | `/tails/.incoming/<hash>`, `/tails/.base-url` | 404 |
  | `/tails/<other hash>` (missing) | 404, no cache header |
  | `/tails/../tails/<hash>` | 200 (Caddy cleans the path; the same file) |

- **Found:** the first version set the cache and content-type headers on every answer, so a 404 also came with `immutable`. The headers now apply only when the file exists (`@found file`, with `root /srv` so no rewrite runs before the matcher).
- **Not yet:** a DR rebuild on staging with issuing on an existing registry afterwards; the runbook text (R7).

## R7. Documents (2026-11-03): written
- Customer guides (`credential-model.md`, `api.md`, `data-protection.md`, `docs/site/index.md`), the SDK guide, `infra/self-host.md`, four runbooks, and pointers in 4-init. Details in plan 32, R7.
- **Found:** a restore rolls back `revocation_registries.next_index`, so slots handed out after the backup could be handed out again, and revoking either credential would revoke both. **Fixed:** `dr-rebuild.sh restore` retires every active registry (`status = 'full'`; issuing continues on new registries, two ledger writes each), and `runbooks/disaster-recovery.md` says to do the same after a manual restore.

## R9. Before the release candidate (2026-11-05)
- **Pushed `145db05` (the feature) and `30043b6` (ci-infra renders with `TAILS_DIR`).** CI on `145db05`: docs and ci-sdk-android green; ci-infra red only for the missing `TAILS_DIR` (fixed in `30043b6`, green).
  - **ci-services:** red on a spike typecheck line (removed).
  - **ci-console:** red on `npm audit --omit=dev --audit-level=high`. Those advisories were new since `v0.11.0`; the services had some too.
- **Console, fixed** (exact pins, all at least two weeks old except where noted):
  - TanStack Start 1.168.54 → 1.169.4 and Router 1.170.36 → 1.170.46 (GHSA-qx66-fv34-fjm8, unauthenticated reflected XSS in server-function responses);
  - Better Auth 1.7.4 → 1.7.7 (GHSA-r4xp-prcw-77qf and GHSA-965c-763c-88jm, signing in as another user through the OAuth proxy or OAuth state; GHSA-44jh-23m7-hpcf, rate limits on Postgres). 1.7.7 was chosen over 1.7.17 (one day old, new `@better-auth/utils` minor);
  - Vite 8.3.0 → 8.3.5, zod 4.6.4 → 4.6.7, body-parser 2.4.0 (through altcha-lib's express).
  - `npm audit --omit=dev --audit-level=high` passes (8 moderates left); `tsc`, vitest 109/109, `vite build` and `check:client` pass.
- **Services, fixed:**
  - Credo 0.7.0 → 0.7.4 (sd-jwt 0.21.1 inside Credo). 0.7.4 keeps the v1 protocols and the legacy formats; its legacy format still issues no revocable credential, so our subclass stays. It includes "fix(indy): indy vdr revocation", which supplies `issuanceType` itself (our metadata is harmless next to it);
  - zod 4.6.7, fastify 5.12.8, and `npm audit fix` for body-parser, decode-uri-component, fast-uri, qs and undici.
  - On Credo 0.7.4: typecheck clean; endorser 43/43, agent-service 80/80 (one earlier run showed 2 failures that did not recur in two reruns), platform-api 168/168, biometric 42/42, credo-base 26/26; `dev-revocation-check` 15/15.
- **Services, NOT fixable: GHSA-f9j6-8p6x-r9j6** (`@sd-jwt/decode` <=0.19.0, high). It comes through `@animo-id/pex` and `@sphereon/ssi-types` (dependencies of `@credo-ts/core` 0.7.4). `@sd-jwt/decode` has no release after 0.19.0 (its code moved to `@owf/identity-common`), so neither an upgrade nor an override clears it. It affects SD-JWT presentation exchange, which 12iD never runs. ci-services' audit step stays red until it is accepted or Credo drops the dependency. An allowlist check with a review date (`services/audit-check.mjs`, `audit-allowlist.json`) was written, but the owner chose it (2026-11-05): ci-services runs `node audit-check.mjs`, which still fails on any other high or critical advisory and on this one after 2027-02-05.
- **`v0.12.0-rc.1` tagged on `9b10b5c`** (2026-11-05); CI built the images and the release (`release-0.12.0-rc.1.env`, bundle; `SERVICES_DIGEST sha256:8ff4094b…`, `CONSOLE_DIGEST sha256:ba98520c…`). A staging backup was taken first (`20261105T054256Z`).
- **The staging install stopped at the first pull (2026-11-08):** GHCR answered `denied`, also for the `0.11.0-rc.2` images already running, so the VM's `docker login ghcr.io` token is no longer valid (expired or revoked). No container was changed. The new tree was moved aside (`/opt/12id/infra.failed-20261108-v0120rc1`) and the previous one restored, so staging runs and is configured as `0.11.0-rc.2`. **Waiting on the owner:** a new read:packages token on the VM (`docker login ghcr.io -u nazihar`), then `/tmp/deploy-rc.sh 0.12.0-rc.1 <suffix>` again (the bundle is still in `/tmp/bundle-0.12.0-rc.1`).

## Staging, `0.12.0-rc.1` (2026-11-08)
- After the owner's new `docker login ghcr.io` on the VM, the install ran clean: 7 stacks, roles re-applied, `check-inspect-clean` 0/33 secrets in 36 containers, tails URL recorded as `https://agent.12id.naziharitsolution.com/tails` (`/opt/12id/tails`, uid 1000). agent-service migration 0003 and platform-api 0017 applied.
- **Passed on rc.1:**
  - `smoke:platform-credo` (a revocable cred def published and issued, proof verified, webhooks signed);
  - **`smoke:revocation-credo` 15/15**: registry of 10,000 active in 17 s; suspend, reinstate and revoke each on the ledger and in a webhook in about 5 s; suspended and revoked credentials do not prove; reinstate after revoke 409; an erased credential revoked; list filter and dashboard counts;
  - `smoke:biometric-credo` 30/30.
- **Console broken on rc.1:** `ERR_MODULE_NOT_FOUND: @better-auth/kysely-adapter`, health 500.
  - **Cause:** the dev-only Better Auth CLI (`auth` 1.7.4) kept `better-auth` 1.7.4 in the tree, so its adapters were hoisted at the root as dev packages, and the 1.7.7 ones nested under `better-auth`. Vite externalised the import against the root copy, and the image's `npm ci --omit=dev` has no root copy.
  - **Rolled back the console alone** to `0.11.0-rc.2` (healthy; it works with the 0.12 platform-api, whose changes are additive).
  - **Fixed:** `auth` 1.7.7, so one `better-auth` and the bundle imports only root production packages.
  - **New CI step** `npm run check:server` (`scripts/check-server-deps.ts`): installs the production dependencies in a scratch directory and resolves every bare import of `dist/server`. Checked against rc.1's lockfile: the adapter is missing there, so the check would have failed rc.1.
- **The console `e2e:staging` skipped all 4 specs** (they need their staging flag); to be run on rc.2.
- The rc deploy script saved `release.env.prev-<old>` after copying the tree, so it was lost; fixed (saved first).

## Staging, `0.12.0-rc.2` (2026-11-08)
- Commit `ba4d63a`. Installed over rc.1 with the fixed deploy script (rollback tree `/opt/12id/infra.prev-20261108-v0120rc2`, `release.env.prev-0.12.0-rc.1`). Every container healthy, `check-inspect-clean` 0/33.
- **Passed on rc.2:** console `e2e:staging` 4/4 (with the staging logins), `smoke:revocation-credo` 15/15, `smoke:platform-credo`, `smoke:biometric-credo` 30/30. Prometheus has the three revocation alerts loaded; `agent_revocation` reports 0 failing registries and 0 definitions without room.
- **Backups:** the nightly job writes `tails.tar.age` (15 MB, 6 registries) and it decrypts with the offline key. **Not run:** a DR rebuild with issuing on an existing registry afterwards (it replaces the live staging VM). The restore path in `dr-rebuild.sh` (tails restore, active registries retired) is untested; it stays open for the next DR rehearsal.
- **Phone: `smoke:sdk-android` PASSED** with SDK 0.4.0 (sample debug build) on the Xiaomi 2109119DI, Android 14.
  - Steps 1–7 as before. Every new definition is revocable, so step 5's proof is the first proof with a revocable credential: the tails file was downloaded, hash-checked and used; the proof was in the app 2.7 s after the request and `done`, `verified=true` 7.7 s after it (6.1 s on the first run).
  - **New step 5b** (debug action `STATUS`: `credentialStatus` per credential, proof candidates per request):
    - before: the three credentials read `Active`;
    - suspended through the API: all three `credential.revocation_changed` webhooks within 5 s; the app then read `Revoked` for the three and `NotRevocable` for one issued under a definition published before revocation (`OLD_CRED_DEF_ID`); a proof request on the revocable definition offered **0 candidates**, and was declined;
    - a template listing both definitions offered 1 candidate, the non-revocable credential, and the proof was `done`, `verified=true`;
    - reinstated: webhooks within 5 s, the app read `Active` for the three, and a proof was `done`, `verified=true`.
  - The first run failed in 5b because `STATUS` was missing from the debug receiver's intent filter (smoke tooling, not the SDK); fixed and run again.
  - So the Kotlin holder works against the Credo issuer for revocation (plan risk closed): no fork change beyond F12.

## R8. Staging data (2026-11-08)
- **Smoke tenant** (acme-platform `b729f3a6…`): the phone run published `FfUXZbrq4eKyBmLPyeVeuJ:3:CL:5435:default`, revocable; reuse it as `CRED_DEF_ID` for later `smoke:sdk-android` runs. `OLD_CRED_DEF_ID=FfUXZbrq4eKyBmLPyeVeuJ:3:CL:4275:default` is a non-revocable one for step 5b. The Credo smokes publish their own definitions each run.
- **MTB demo tenant** (`24b4ee16…`): published `customer 3.0` again with tag `revocable` (`f903e10d…`, `TrKypD6p1YBqbnT4Mwo7ka:3:CL:2614:revocable`); registry 1 active (10,000 slots). Face policy copied from the non-revocable `2a4103ef…` (required, match 90, liveness 90, 3 attempts). The `transaction` template already accepts every active `customer` definition, so it lists both; no template change.
- **Reference backend** (`/opt/12id-reference/backend/tenant.json`): `credentialDefinitionId` → `f903e10d…` (old file `tenant.json.prev-20261108`); restarted, healthy, start-up catalogue check passed. New enrolments get a revocable card; cards already issued under `2a4103ef…` keep proving. Not checked yet: an enrolment with the reference app (SDK 0.3.0, real face check), which needs the owner's phone.
- **Seen:** the publish answer showed `registries: null` while the list a moment later showed the active registry; the route's description says it returns once the registry is on the ledger. The answer's view leaves out the registries, the publish itself is correct. Open docs/view item, small.
