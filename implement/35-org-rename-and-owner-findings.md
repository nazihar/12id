# Organisation rename and one owner per organisation: findings

Plan: [`34-org-rename-and-owner.md`](34-org-rename-and-owner.md).

## Built (2026-11-09)
- **agent-service:**
  - `renameTenant` (`tenants/onboarding.ts`) sets `tenants.label` and the Credo `TenantRecord`'s `config.label`;
  - `PATCH /tenants/:tenantId` returns 404 for an unknown tenant.
- **platform-api:**
  - `PATCH /admin/tenants/:id` takes an optional `name` and an optional `rateLimitPerMin`. At least one is required, otherwise it answers 400.
  - A rename calls agent-service before it updates the row.
  - The agent client gained `PATCH`, and there is a new audit event type `account.owner_changed`.
  - The customer `openapi.json` is unchanged (38 paths); `openapi.console.json` was regenerated.
- **console:**
  - `lib/permissions.ts`: `OWNER_ROLE`, `OWNER_CHANGE_REFUSED`, `holdsOwner`.
  - `server/owner.server.ts`: `organizationOwners`, `membershipRole`, and `ownerHooks`, which are spread into Better Auth's `organizationHooks`.
  - `renameTenant` and `changeTenantOwner` are in `tenant-owner.functions.ts`. Their dialogs are in `features/tenants/owner-dialogs.tsx`.
  - The tenant page header has Rename, and the "Console organization" card shows the owner and has Change owner.
  - Members page: `owner` is not offered, and the owner's row has no change-role, disable or remove action. The server functions refuse the same cases before anything is held for approval.
- **How the rule is enforced:** Better Auth's hooks cannot tell a server-side system call from a user's call. So every hook refuses `owner` outright (adding a second owner, giving it, taking it, removing it, inviting it, accepting an old invitation for it). The operator's Change owner writes the `member` rows itself, in one transaction.
  - Creating an organisation still works: its first owner passes `beforeAddMember` because the organisation has no owner yet.
  - Better Auth already refuses the only owner leaving, so `/organization/leave` needs nothing.

## Changes from the plan as discussed
- **No separate `account.organization_renamed` event.** The rename is a platform-api console call. Its audit row already records the operator and `changes.body.name`, and a second row for the same action would duplicate it. The old name is in the earlier rows (the tenant's creation or the previous rename).
- **"Create organization" now also refuses an auditor's account as owner.** It refused only operators before. Change owner uses the same check (`staffRoleOf`).
- **Change owner asks for the name only when the email has no account.** An existing account keeps its own name.

## Verification
- **Unit:**
  - console Vitest: 111/111, including two `holdsOwner` cases;
  - platform-api: 169/169, including the new rename case: the agent is called with the agent tenant id, the name is trimmed, `{}` and a blank name give 400, an unknown tenant gives 404, an auditor is refused, and the audit row has the name;
  - agent-service: 80/80, with the route registered.
  - agent-service had 2 failures (outbox retention, message purge) in one run, while the e2e suite and the platform-api tests were loading the same Postgres. They did not recur in three reruns, and that code was not touched (the same pattern is in findings 33).
- **Local e2e:** `e2e/owner.spec.ts` passed. In one run:
  - the operator creates the organisation;
  - the owner creates a custom role "People" (Manage people), and Invite does not offer `owner`;
  - the People member sees the owner's row with only the password link;
  - a direct `update-member-role` to `owner` and an `invite-member` as `owner`, both from the owner's own session, are refused with 403 and the operator message;
  - the operator renames the organisation: the header shows the new name, the agent stub received the label for the agent tenant id, and the owner's Account page shows the new name;
  - Change owner to the People member, keeping the previous owner as admin: the card and the members table show it, both emails arrived, the previous owner lost Invite, the new owner can remove them, and `console_audit` has `account.owner_changed` with the expected `changes`.
- **Full local suite:** 21 tests.
  - First run: 18 passed, 2 failed, 1 skipped.
  - `biometrics.spec` failed because the rig had no biometric-service. With one started, it passed.
  - `export.spec` was stale since implement/32: the credentials CSV gained a "Revocation" column. The spec now expects `External id,State,Face check,Revocation,Credential definition,`, and it passes.
  - The skip is `second-operator.spec`, which needs `OPERATOR_APPROVALS=on`.
  - Rerun of auth, biometrics, export and owner: 5/5.

## Local rig (2026-11-09)
- platform-api on 3510, from `services/` with `node --env-file=<env> platform-api/src/provision.ts`, then `main.ts`. The env:
  - `DATABASE_URL=…/platform_api_console` (also `MEDIATOR_DRIZZLE_URL`);
  - `CONSOLE_TOKEN` = 40×`c`;
  - `ALERT_WEBHOOK_SECRET` as in `e2e/env.ts`;
  - `GENESIS_SHA256` = 64×`0`;
  - **`AGENT_API_URL=http://127.0.0.1:3521`**: `owner.spec` serves the rename there (`AGENT_STUB_PORT`, `E2E_AGENT_STUB_PORT`). Nothing else on that port is needed. The outbox consumer logs "agent-service unreachable" every second, which is expected;
  - `BIOMETRIC_SERVICE_URL=http://127.0.0.1:3530` and `BIOMETRIC_SERVICE_TOKEN` for `biometrics.spec`.
- biometric-service on 3530: `DATABASE_URL=…/biometric_e2e`, a random 32-byte base64 `BIOMETRIC_MASTER_KEY`, `INTERNAL_TOKEN` equal to platform-api's `BIOMETRIC_SERVICE_TOKEN`, and `BIOMETRIC_ENABLE_MOCK=true`. Run `provision.ts`, then `main.ts`.
- `auth.spec` must run first in a partial run: global-setup creates a new operator, and auth.spec enrols its TOTP.

## Staging, `0.13.0-rc.1` (2026-11-09)
- **Before the deploy:** the queries in plan 34 found no organisation with several owners and no pending invitation to be owner. All 6 organisations have exactly one owner, so nothing was fixed. Backup `20261109T061428Z` was taken.
- **Commit `dee387f`, tag `v0.13.0-rc.1`.**
  - The first release-images and ci-services runs failed in `npm ci`: GitHub's release downloads for the indy-vdr and anoncreds native binaries answered 504 Gateway Time-out. This was GitHub's outage, not the change.
  - The rerun after the download recovered passed: release-images built `SERVICES_DIGEST sha256:8859eaf0…` and `CONSOLE_DIGEST sha256:e04b1fa4…`, and ci-services and ci-console are green.
- **Installed** with `/tmp/deploy-rc.sh 0.13.0-rc.1 20261109-v0130rc1` over `0.12.0-rc.2`.
  - Rollback: tree `/opt/12id/infra.prev-20261109-v0130rc1`, file `release.env.prev-0.12.0-rc.2`.
  - Every container is healthy, and `check-inspect-clean` found 0 of 33 secrets in 36 containers. The console and platform-api health checks are OK.
  - No migration.
- **Passed:**
  - `console-feedback-check` 36/36;
  - `approvals-check` 19/19;
  - console `e2e:staging` 4/4;
  - `smoke:platform-credo`, through the `-R 3200` tunnel, which was closed afterwards;
  - `smoke:biometric-credo` 30/30.
- **Rename on staging, through the API.** On the biometric smoke tenant, with the console token as operator: `PATCH /admin/tenants/:id` with a new name, then a connection invitation through the API key. The invitation's `oob` label was the new name. The rename was then undone, and a new invitation had the old label again. This is the same path the console's Rename takes, minus the console organisation's name. The script was a one-off in the session's scratchpad.

## Staging console and phone (2026-11-09)
This was a one-off script, driving the staging console as the automation operator with Playwright and the phone over adb: the Xiaomi 2109119DI, the SDK 0.4.0 sample debug build.
- **Rename:** on acme-platform, the console's Rename changed the name to "acme-platform (rename check)".
- **Phone:** a new invitation (API key) was given to the sample app with `CONNECT`. The wallet stored the connection with label **"acme-platform (rename check)"**, status `Connected`.
- **Change owner:**
  - to a new account `onetwoidadmin+owner-check@gmail.com`, keeping the previous owner as admin: the card showed the new owner, and the members table showed acme-owner as `admin`;
  - then back to `onetwoidadmin+acme-owner@gmail.com`, removing the previous owner: acme-owner was `owner` again and the throwaway was gone.
  - No mail error in the console log.
- **Clean-up:** renamed back to "acme-platform". The throwaway account, which no longer belonged to any organisation, was deleted from the console database.
- **Afterwards:** `e2e:staging` 4/4, so the tenant and its owner were as before.

## Release
- **`v0.13.0` tagged on `dee387f`, the rc.1 commit.** CI re-tags the rc.1 digests. Staging keeps running `0.13.0-rc.1`, which has the same images. Production deploys `release-0.13.0.env` and the 0.13.0 bundle, with no new secret and no migration.

## Open
- **Change owner and the Members page on the portal side:** the owner's row without actions, and the hooks refusing a direct call. These were covered by the local e2e only.
