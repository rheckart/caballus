/**
 * Revocation, which with permanent sessions is the entire security model
 * (ADR 0008, ADR 0033).
 *
 * Marks `volunteer_accounts.revoked_at` and deletes every session row held by
 * that Volunteer in the same `BEGIN IMMEDIATE` SQLite transaction.
 */
import { and, eq, isNotNull, isNull } from 'drizzle-orm'

import { forOrg, type OrgId } from '../../db/for-org'
import { volunteerAccounts } from '../../db/schema'
import { sqliteNow } from '../../db/sqlite-time'
import { log } from '../observability'
import { deleteAllVolunteerSessionsIn } from './auth'

export interface Revocation {
  /** Whether there was a live Account to revoke at all. */
  readonly revoked: boolean
  /** How many session rows were deleted, for the line the operator reads. */
  readonly sessionsEnded: number
}

/** Revokes a Volunteer's Account idempotently and ends all of their sessions. */
export async function revokeAccount(orgId: OrgId, volunteerId: string): Promise<Revocation> {
  const result = await forOrg(orgId).run(async (db) => {
    const revokedRows = await db
      .update(volunteerAccounts)
      .set({ revokedAt: sqliteNow })
      .where(
        and(eq(volunteerAccounts.volunteerId, volunteerId), isNull(volunteerAccounts.revokedAt)),
      )
      .returning({ volunteerId: volunteerAccounts.volunteerId })

    if (revokedRows.length === 0) return { revoked: false, sessionsEnded: 0 } as const

    const sessionsEnded = await deleteAllVolunteerSessionsIn(db, volunteerId)
    return { revoked: true, sessionsEnded } as const
  })

  if (!result.revoked) {
    log('info', 'account_revocation', { volunteerId, orgId, outcome: 'nothing_live' })
    return result
  }

  log('warn', 'account_revocation', {
    volunteerId,
    orgId,
    outcome: 'revoked',
    sessionsEnded: result.sessionsEnded,
  })
  return result
}

/** Un-revokes an Account so the volunteer may sign in again with a fresh code. */
export async function restoreAccount(orgId: OrgId, volunteerId: string): Promise<boolean> {
  const restored = await forOrg(orgId).run((db) =>
    db
      .update(volunteerAccounts)
      .set({ revokedAt: null })
      .where(
        and(eq(volunteerAccounts.volunteerId, volunteerId), isNotNull(volunteerAccounts.revokedAt)),
      )
      .returning({ volunteerId: volunteerAccounts.volunteerId }),
  )
  if (restored.length > 0) {
    log('warn', 'account_restored', { volunteerId, orgId })
  }
  return restored.length > 0
}
