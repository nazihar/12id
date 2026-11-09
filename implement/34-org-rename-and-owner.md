# Organisation rename and one owner per organisation: plan

**Status:** on staging as `0.13.0-rc.1` since 2026-11-09 (commit `dee387f`), and every staging check passed. The release will be platform `v0.13.0`, after the owner's phone check. Evidence: [`35-org-rename-and-owner-findings.md`](35-org-rename-and-owner-findings.md).

## Context
- **2026-11-09: the owner asked for a console feature to update an organisation's name and its owner's name and email.**
- Nothing could change either after creation:
  - The name is stored in three places: platform-api `tenants.name`, the console's `organization.name`, and agent-service `tenants.label`. The label is the name the wallet shows on a connection invitation.
  - The owner was any member holding the `owner` role. Owners could make more owners, and nobody could repair an organisation whose only owner was gone.
- **The owner decided against editing a sign-in email directly.** Changing the owner covers the real need, a lost or departed owner, without moving someone else's account to a new address.

Decided by the owner, 2026-11-09:
1. **Operators can rename an organisation.** The slug stays, so portal links keep working.
2. **Each organisation has exactly one owner. Only an operator can change who it is.** In the portal, nobody can make, change, disable or remove the owner, the owner included.
3. **Manage people stays available to custom roles.** A customer can still have a "People admin" who runs the team, so the owner is not a bottleneck for day-to-day people management.
4. **Organisations that already have several owners are listed before the deploy and fixed by an operator with Change owner.** There is no automatic migration.

## Rename
- **platform-api:** `PATCH /admin/tenants/:id` takes `name`, besides `rateLimitPerMin`; both are optional.
  - It renames the agent tenant first (`PATCH /tenants/:id` on agent-service), then its own row. If agent-service fails, nothing has changed.
  - The console-scope audit row records the change with its body, as for every operator call.
- **agent-service:** the new internal route `PATCH /tenants/:tenantId { label }` updates `tenants.label` and the Credo `TenantRecord`'s `config.label`.
  - New invitations carry the new name.
  - Wallets that have already connected keep the old name on that connection, because the wallet stores the label when it connects.
- **console:** `renameTenant` (operator, `operate`) calls platform-api, then sets `organization.name`. A "Rename" button sits in the tenant page header.

## One owner
**The rule is enforced in Better Auth**, so it holds for the portal, for an approved request, and for a direct `/api/auth/organization/*` call. The `organizationHooks` refuse:
- `beforeCreateInvitation`: an invitation with role `owner`;
- `beforeAcceptInvitation`: accepting one, which covers pending invitations from before this release;
- `beforeAddMember`: an `owner` member in an organisation that already has one (creating the organisation adds the first owner, which is allowed);
- `beforeUpdateMemberRole`: giving or taking `owner`;
- `beforeRemoveMember`: removing the owner.

Better Auth already refuses the only owner leaving.

**Portal (Members page):**
- `owner` is not offered in Invite or Change role.
- The owner's row has no change-role, disable or remove action. Unlock, re-enable after inactivity and the password link stay, because they only help the owner back in.
- The server functions refuse the same cases with a readable message before anything is held for approval.

**Operator: Change owner** (`changeTenantOwner`, `operate`, on the tenant's "Console organization" card). The operator gives a name and an email, and chooses what happens to the previous owner: **admin** (the default) or **removed** from the organisation.
- **The person is already a member:** their role becomes `owner`, and a disabled membership is re-enabled.
- **They have an account but are not a member:** they are added as `owner`.
- **They have no account:** it is created and receives a set-password link, as with "Create organization".
- **An operator's or auditor's account is refused.**

Every other owner becomes admin or is removed, so an organisation with several owners from before this release ends with one.
- The membership rows are written in one transaction, directly in the console database. This is the one path the hooks do not cover, and it is the reason the hooks can refuse everything else.
- **Notices:** the new owner and every previous owner get an email.
- **Audit:** `account.owner_changed` records the previous owners, the new owner, what happened to the previous owners and whether an account was created.
- **Not held for a second person:** a tenant's approvers are its own owners and admins, who may be the people who are gone. The audit row and the emails are the control.

**Cost:** two small routes (platform-api, agent-service), five hooks, two server functions and two dialogs. There is no migration and no new secret.

## Before the deploy
Run this on the console database and fix every result with Change owner, or cancel the invitation:

```sql
select o.name, o.slug, count(*) as owners
from member m join organization o on o.id = m.organization_id
where ',' || replace(m.role, ' ', '') || ',' like '%,owner,%'
group by o.id having count(*) > 1;

select o.name, i.email, i.role from invitation i join organization o on o.id = i.organization_id
where i.status = 'pending' and ',' || replace(i.role, ' ', '') || ',' like '%,owner,%';
```

## Verification
- **Unit:**
  - console Vitest: the owner rule helpers;
  - platform-api: rename through the console (agent called, name changed, audit row) and an auditor refused;
  - agent-service: the route is registered.
- **Local e2e:** `e2e/owner.spec.ts`:
  - rename;
  - the portal role pickers have no `owner`;
  - the owner's row has no role, disable or remove action;
  - a direct Better Auth call to make a second owner is refused;
  - Change owner to an existing member, with the previous owner kept as admin;
  - the audit entries.
- **Staging:**
  - run the check above;
  - tag `v0.13.0-rc.1` and deploy the bundle;
  - run `e2e:staging`, `console-feedback-check`, `approvals-check` and both Credo smokes;
  - by hand: one rename, then a new invitation shows the new name on the phone.
