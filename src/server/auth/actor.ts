/**
 * Who is asking, resolved from the session on every request (ADR 0008, ADR 0033).
 *
 * The signed cookie identifies a `session` row inside this Organisation's own
 * SQLite database, which resolves straight to a `volunteer_id`. Every request
 * verifies that the Volunteer's Account is unrevoked (`volunteer_accounts`),
 * the Volunteer has not left (`volunteers.removed_at IS NULL`), and loads their
 * Roles (`volunteer_roles`) so revoking takes effect on the next request.
 */
import { and, eq, isNull } from 'drizzle-orm'

import { forOrg, type OrgId } from '../../db/for-org'
import { volunteerAccounts, volunteerRoles, volunteers } from '../../db/schema'
import { scopesOf } from '../api/authorization'
import type { Actor } from '../request-context'
import { readSession } from './auth'

/**
 * The actor this request is being made by, or `null` for nobody.
 */
export async function actorFrom(orgId: OrgId, request: Request): Promise<Actor | null> {
  return (await sessionFrom(orgId, request)).actor
}

/**
 * Resolves the actor and current session token together so `/me/email` can keep
 * this device signed in while deleting all other sessions.
 */
export async function sessionFrom(
  orgId: OrgId,
  request: Request,
): Promise<{ readonly actor: Actor | null; readonly token: string | null }> {
  const session = await readSession(orgId, request)
  if (session === null) return { actor: null, token: null }

  return {
    actor: await actorForVolunteer(orgId, session.volunteerId),
    token: session.token,
  }
}

/**
 * Resolves a live, unrevoked Volunteer's Domain Scopes inside `orgId`.
 */
export async function actorForVolunteer(orgId: OrgId, volunteerId: string): Promise<Actor | null> {
  const resolved = await forOrg(orgId).run(async (db) => {
    const [account] = await db
      .select({ volunteerId: volunteerAccounts.volunteerId })
      .from(volunteerAccounts)
      .innerJoin(volunteers, eq(volunteers.id, volunteerAccounts.volunteerId))
      .where(
        and(
          eq(volunteerAccounts.volunteerId, volunteerId),
          isNull(volunteerAccounts.revokedAt),
          isNull(volunteers.removedAt),
        ),
      )
      .limit(1)

    if (account === undefined) return null

    const held = await db
      .select({ role: volunteerRoles.role })
      .from(volunteerRoles)
      .where(eq(volunteerRoles.volunteerId, account.volunteerId))

    return { volunteerId: account.volunteerId, roles: held.map((row) => row.role) }
  })

  if (resolved === null) return null
  return { volunteerId: resolved.volunteerId, domainScopes: scopesOf(resolved.roles) }
}
