/**
 * A tenant's console organization and its owner (Phase 4 stage 4a, implement/34).
 *
 * Operators create both server-side: accounts are invite-only, and the operator never becomes a
 * member of a tenant's organization. Better Auth treats `createOrganization` with a `userId` and no
 * session as a system action, so user-created organizations stay disabled. A new owner receives a
 * set-password link (Better Auth's reset flow creates the credential account on first use).
 *
 * implement/34: an organization has one owner, and only an operator changes who it is. The change
 * writes the membership rows itself, because the organization hooks refuse every other path.
 */
import { randomUUID } from 'node:crypto'

import { createServerFn } from '@tanstack/react-start'
import { and, eq } from 'drizzle-orm'
import { memberSearch } from '@/features/portal/members.schemas'
import { changeTenantOwnerInput, createTenantOrganizationInput, renameTenantInput, tenantInput } from '@/features/tenants/tenants.schemas'
import { OWNER_ROLE, staffRoleOf } from '@/lib/permissions'
import { principalActor, recordEvent } from '@/server/audit.server'
import { auth } from '@/server/auth.server'
import { consoleDb } from '@/server/db.server'
import { member, organization, user } from '@/server/db/auth-schema'
import { sendMail } from '@/server/email.server'
import { serverEnv } from '@/server/env.server'
import { listOrganizationMembers } from '@/server/members.server'
import { operatorMiddleware, operatorReadMiddleware } from '@/server/middleware'
import { organizationOwners } from '@/server/owner.server'
import { memberRoleNames } from '@/server/permissions.server'
import { platformFor, unwrap } from '@/server/platform.server'

function slugFor(name: string, tenantId: string) {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${base || 'tenant'}-${tenantId.slice(0, 8)}`
}

const STAFF_CANNOT_OWN = 'An operator or auditor account cannot own a tenant organization. Use a separate account.'

/** The tenant's console organization with its owner and one page of its members (Phase 4 C9), or null. */
export const getTenantOrganization = createServerFn({ method: 'GET' })
  .middleware([operatorReadMiddleware])
  .validator(tenantInput.extend(memberSearch.omit({ tab: true }).shape))
  .handler(async ({ data }) => {
    const { db } = consoleDb()
    const [org] = await db.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.platformTenantId, data.tenantId))
    if (!org) return null
    const owners = (await organizationOwners(org.id)).map(({ name, email }) => ({ name, email }))
    return { ...org, owners, members: await listOrganizationMembers(org.id, data) }
  })

export const createTenantOrganization = createServerFn({ method: 'POST' })
  .middleware([operatorMiddleware])
  .validator(tenantInput.extend(createTenantOrganizationInput.shape))
  .handler(async ({ context, data }) => {
    const tenant = unwrap(await platformFor(context.principal).GET('/admin/tenants/{id}', { params: { path: { id: data.tenantId } } }))
    if (tenant.status !== 'ready') throw new Error(`The tenant is ${tenant.status}; finish onboarding first.`)

    const { db } = consoleDb()
    const [existing] = await db.select({ id: organization.id }).from(organization).where(eq(organization.platformTenantId, data.tenantId))
    if (existing) throw new Error('This tenant already has a console organization.')

    let [owner] = await db.select({ id: user.id, role: user.role }).from(user).where(eq(user.email, data.ownerEmail))
    if (owner && staffRoleOf(owner.role)) throw new Error(STAFF_CANNOT_OWN)
    const isNewAccount = !owner
    if (!owner) {
      // No request headers: a server-side call, which the admin plugin accepts without an admin session.
      const created = await auth.api.createUser({ body: { email: data.ownerEmail, name: data.ownerName } })
      owner = { id: created.user.id, role: created.user.role ?? null }
    }

    const created = await auth.api.createOrganization({
      body: { name: tenant.name, slug: slugFor(tenant.name, data.tenantId), platformTenantId: data.tenantId, userId: owner.id },
    })
    await recordEvent({ type: 'account.organization_created', actor: principalActor(context.principal), tenantId: data.tenantId, detail: { owner: data.ownerEmail, newAccount: isNewAccount } })
    if (isNewAccount) await auth.api.requestPasswordReset({ body: { email: data.ownerEmail, redirectTo: '/reset-password' } })
    return { organizationId: created?.id ?? null, ownerEmail: data.ownerEmail, passwordLinkSent: isNewAccount }
  })

/**
 * implement/34: renames the tenant in platform-api (which renames the agent tenant, so new invitations
 * carry the name), then the console organization. The slug stays, so portal links keep working.
 * platform-api's audit row records the new name.
 */
export const renameTenant = createServerFn({ method: 'POST' })
  .middleware([operatorMiddleware])
  .validator(tenantInput.extend(renameTenantInput.shape))
  .handler(async ({ context, data }) => {
    const tenant = unwrap(await platformFor(context.principal).PATCH('/admin/tenants/{id}', { params: { path: { id: data.tenantId } }, body: { name: data.name } }))
    await consoleDb().db.update(organization).set({ name: tenant.name }).where(eq(organization.platformTenantId, data.tenantId))
    return tenant
  })

/** A previous owner kept as admin: `owner` becomes `admin`, any other role they hold stays. */
function demotedRole(role: string) {
  return [...new Set(memberRoleNames(role).map((name) => (name === OWNER_ROLE ? 'admin' : name)))].join(',')
}

/**
 * implement/34: makes someone the organization's one owner. A member is promoted (and re-enabled
 * here), an account outside the organization is added, and an unknown email gets a new account
 * with a set-password link. Every previous owner becomes admin or leaves, as the operator chose, so
 * an organization from before implement/34 ends with one owner too. Not held for a second person:
 * the tenant's approvers may be the people who are gone. The audit entry and the emails are the control.
 */
export const changeTenantOwner = createServerFn({ method: 'POST' })
  .middleware([operatorMiddleware])
  .validator(tenantInput.extend(changeTenantOwnerInput.shape))
  .handler(async ({ context, data }) => {
    const { db } = consoleDb()
    const [org] = await db.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).where(eq(organization.platformTenantId, data.tenantId))
    if (!org) throw new Error('This tenant has no console organization yet.')
    const previous = await organizationOwners(org.id)

    let [account] = await db.select({ id: user.id, role: user.role }).from(user).where(eq(user.email, data.ownerEmail))
    if (account && staffRoleOf(account.role)) throw new Error(STAFF_CANNOT_OWN)
    if (account && previous.length === 1 && previous[0].userId === account.id) throw new Error(`${data.ownerEmail} is already the owner.`)
    const isNewAccount = !account
    if (!account) {
      if (!data.ownerName) throw new Error(`${data.ownerEmail} has no account yet. Enter their name to create one.`)
      // No request headers: a server-side call, which the admin plugin accepts without an admin session.
      const created = await auth.api.createUser({ body: { email: data.ownerEmail, name: data.ownerName } })
      account = { id: created.user.id, role: created.user.role ?? null }
    }
    const ownerUserId = account.id
    const others = previous.filter((row) => row.userId !== ownerUserId)

    await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: member.id }).from(member).where(and(eq(member.organizationId, org.id), eq(member.userId, ownerUserId)))
      if (existing) await tx.update(member).set({ role: OWNER_ROLE, disabledAt: null, disabledUntil: null, disabledNote: null }).where(eq(member.id, existing.id))
      else await tx.insert(member).values({ id: randomUUID(), organizationId: org.id, userId: ownerUserId, role: OWNER_ROLE, createdAt: new Date() })
      for (const old of others) {
        if (data.previousOwner === 'remove') await tx.delete(member).where(eq(member.id, old.memberId))
        else await tx.update(member).set({ role: demotedRole(old.role) }).where(eq(member.id, old.memberId))
      }
    })

    await recordEvent({
      type: 'account.owner_changed',
      actor: principalActor(context.principal),
      tenantId: data.tenantId,
      detail: { owner: data.ownerEmail, previousOwners: others.map((row) => row.email), previousOwnerNow: data.previousOwner === 'remove' ? 'removed' : 'admin', newAccount: isNewAccount },
    })
    if (isNewAccount) await auth.api.requestPasswordReset({ body: { email: data.ownerEmail, redirectTo: '/reset-password' } })
    await notifyOwnerChange({ organization: org, owner: data.ownerEmail, previous: others.map((row) => row.email), removed: data.previousOwner === 'remove' })
    return { ownerEmail: data.ownerEmail, passwordLinkSent: isNewAccount, previousOwners: others.length }
  })

/** The new owner and every previous one hear about the change. The change stands if a mail fails. */
async function notifyOwnerChange(input: { organization: { name: string; slug: string }; owner: string; previous: string[]; removed: boolean }) {
  const url = `${serverEnv().BETTER_AUTH_URL.replace(/\/$/, '')}/t/${input.organization.slug}`
  const mails = [
    {
      to: input.owner,
      subject: `You are now the owner of ${input.organization.name} on the 12iD Console`,
      text: [`A 12iD platform operator made you the owner of ${input.organization.name}. As owner you manage its people and everything else in the organization.`, '', url].join('\n'),
    },
    ...input.previous.map((to) => ({
      to,
      subject: `${input.organization.name} has a new owner on the 12iD Console`,
      text: [
        `A 12iD platform operator made ${input.owner} the owner of ${input.organization.name}.`,
        input.removed ? 'You are no longer a member of the organization.' : 'You stay in the organization as an admin.',
        '',
        'If you did not expect this, contact 12iD support.',
      ].join('\n'),
    })),
  ]
  for (const mail of mails) {
    try {
      await sendMail(mail)
    } catch (error) {
      console.error('could not tell an owner about an owner change', error)
    }
  }
}
