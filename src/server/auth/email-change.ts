/**
 * Changing the address you sign in with (#68, ADR 0027, ADR 0033).
 *
 * Runs directly on the transaction `mutation` opened using shared OTP helpers
 * in `./auth.ts`, isolated under `change-email-otp-<email>` so a code minted
 * here is never accepted at the login door (`sign-in-otp-<volunteerId>`).
 */
import { and, desc, eq, isNull, ne } from 'drizzle-orm'

import type { OrgScopedDatabase } from '../../db/for-org'
import { sessions, verifications, volunteerAccounts, volunteers } from '../../db/schema'
import { normaliseEmail } from '../roster/records'
import { issueOtpIn, verifyOtpIn } from './auth'

function otpIdentifier(email: string): string {
  return `change-email-otp-${email}`
}

/** Whether a code was minted, or why it was not. */
export type CodeRefusal =
  'volunteer_not_found' | 'email_unchanged' | 'email_taken' | 'email_not_sent' | 'too_many_codes'

/** Mints a verification OTP for moving `volunteerId`'s sign-in email to `rawEmail`. */
export async function mintEmailChangeCode(
  db: OrgScopedDatabase,
  volunteerId: string,
  rawEmail: string,
): Promise<
  | { readonly ok: true; readonly email: string; readonly otp: string }
  | { readonly ok: false; readonly because: CodeRefusal }
> {
  const email = normaliseEmail(rawEmail)

  const [mine] = await db
    .select({ email: volunteers.email })
    .from(volunteers)
    .where(eq(volunteers.id, volunteerId))
    .limit(1)
  if (mine === undefined) return { ok: false, because: 'volunteer_not_found' }
  if (mine.email === email) return { ok: false, because: 'email_unchanged' }

  if (await addressIsTaken(db, email)) return { ok: false, because: 'email_taken' }

  const otp = await issueOtpIn(db, otpIdentifier(email))
  return { ok: true, email, otp }
}

/** Why a submitted code did not move the address. */
export type ChangeRefusal = CodeRefusal | 'no_code' | 'wrong_code' | 'account_not_claimed'

export interface EmailChanged {
  /** Null for a Worker adding their first address (#134): nobody to tell. */
  readonly from: string | null
  readonly to: string
  /** How many other devices were signed out with it (ADR 0008, ADR 0027). */
  readonly sessionsEnded: number
}

/** Verifies the OTP, moves `volunteers.email`, and ends every other session. */
export async function applyEmailChange(
  db: OrgScopedDatabase,
  volunteerId: string,
  keepSessionToken: string | null,
  rawEmail: string,
  code: string,
): Promise<
  | { readonly ok: true; readonly value: EmailChanged }
  | { readonly ok: false; readonly because: ChangeRefusal }
> {
  const email = normaliseEmail(rawEmail)

  const [mine] = await db
    .select({ email: volunteers.email })
    .from(volunteers)
    .where(eq(volunteers.id, volunteerId))
    .limit(1)
  if (mine === undefined) return { ok: false, because: 'volunteer_not_found' }
  if (mine.email === email) return { ok: false, because: 'email_unchanged' }
  if (await addressIsTaken(db, email)) return { ok: false, because: 'email_taken' }

  const [claimed] = await db
    .select({ volunteerId: volunteerAccounts.volunteerId })
    .from(volunteerAccounts)
    .where(eq(volunteerAccounts.volunteerId, volunteerId))
    .limit(1)
  if (claimed === undefined) return { ok: false, because: 'account_not_claimed' }

  const checked = await verifyOtpIn(db, otpIdentifier(email), code)
  if (checked !== 'ok') return { ok: false, because: checked }

  await db.update(volunteers).set({ email }).where(eq(volunteers.id, volunteerId))

  const ended = await db
    .delete(sessions)
    .where(
      keepSessionToken === null
        ? eq(sessions.volunteerId, claimed.volunteerId)
        : and(eq(sessions.volunteerId, claimed.volunteerId), ne(sessions.token, keepSessionToken)),
    )
    .returning({ id: sessions.id })

  return { ok: true, value: { from: mine.email, to: email, sessionsEnded: ended.length } }
}

async function addressIsTaken(db: OrgScopedDatabase, email: string): Promise<boolean> {
  const [heldByVolunteer] = await db
    .select({ id: volunteers.id })
    .from(volunteers)
    .where(and(eq(volunteers.email, email), isNull(volunteers.removedAt)))
    .limit(1)
  return heldByVolunteer !== undefined
}

/** Exposes the stored verification row for OTP key-isolation tests. */
export async function changeEmailVerificationForTest(
  db: OrgScopedDatabase,
  rawEmail: string,
): Promise<{ readonly identifier: string; readonly value: string } | null> {
  const identifier = otpIdentifier(normaliseEmail(rawEmail))
  const [row] = await db
    .select({ identifier: verifications.identifier, value: verifications.value })
    .from(verifications)
    .where(eq(verifications.identifier, identifier))
    .orderBy(desc(verifications.createdAt))
    .limit(1)
  return row ?? null
}
