/**
 * One owner per organization (implement/34). The owner is set when an operator creates the
 * organization and changed only by an operator's "Change owner", which writes the membership rows
 * itself; every other path is refused by the organization hooks in auth.server.ts.
 * Relative imports only: the Better Auth CLI loads auth.server.ts, which imports this.
 */
import { and, eq } from 'drizzle-orm'
import { APIError } from 'better-auth/api'

import { OWNER_CHANGE_REFUSED, holdsOwner } from '../lib/permissions'
import { consoleDb } from './db.server'
import { member, user } from './db/auth-schema'

/** The organization's owners with their accounts. One, unless the organization predates implement/34. */
export async function organizationOwners(organizationId: string) {
  const rows = await consoleDb()
    .db.select({ memberId: member.id, userId: user.id, role: member.role, name: user.name, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, organizationId))
  return rows.filter((row) => holdsOwner(row.role))
}

/** A member's role in an organization, or null when they are not a member. */
export async function membershipRole(organizationId: string, memberId: string) {
  const [row] = await consoleDb().db.select({ role: member.role }).from(member).where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
  return row?.role ?? null
}

function refuse(): never {
  throw new APIError('FORBIDDEN', { message: OWNER_CHANGE_REFUSED })
}

/** Better Auth organization hooks: nothing outside the operator's change gives, takes or removes `owner`. */
export const ownerHooks = {
  beforeCreateInvitation: async ({ invitation }: { invitation: { role: string } }) => {
    if (holdsOwner(invitation.role)) refuse()
  },
  // An invitation to be owner from before implement/34.
  beforeAcceptInvitation: async ({ invitation }: { invitation: { role: string } }) => {
    if (holdsOwner(invitation.role)) refuse()
  },
  // Creating the organization adds its first owner; any later owner would be a second one.
  beforeAddMember: async ({ member: added }: { member: { role: string; organizationId: string } }) => {
    if (holdsOwner(added.role) && (await organizationOwners(added.organizationId)).length > 0) refuse()
  },
  beforeUpdateMemberRole: async ({ member: updated, newRole }: { member: { role: string }; newRole: string }) => {
    if (holdsOwner(updated.role) || holdsOwner(newRole)) refuse()
  },
  beforeRemoveMember: async ({ member: removed }: { member: { role: string } }) => {
    if (holdsOwner(removed.role)) refuse()
  },
}
