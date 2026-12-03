/**
 * The Volunteer, which exists before an Account and after it (ADR 0008).
 *
 * Scoped to one Organisation's SQLite database through `forOrg` (ADR 0033).
 */
import { and, eq, isNotNull, isNull } from 'drizzle-orm'

import { forOrg, type OrgId } from '../../db/for-org'
import { releaseSignatures, volunteerAccounts, volunteers } from '../../db/schema'
import { normaliseMobile } from '../../shared/mobile'
import { todayIn } from '../../shared/time'
import type { Role } from '../api/authorization'
import { grantRoleIn } from '../roster/grants'
import { createVolunteerIn, normaliseEmail, removeVolunteerIn } from '../roster/records'
import {
  publishReleaseVersion,
  recordReleaseSignature,
  releaseVersionList,
} from '../roster/releases'

export interface Volunteer {
  readonly id: string
  readonly name: string
  /** Null for a Worker created from a mobile alone (#134). */
  readonly email: string | null
  readonly mobile: string | null
}

export { normaliseEmail } from '../roster/records'

export interface NewVolunteer {
  readonly name: string
  readonly email: string
  readonly mobile?: string | null
}

/** Creates a Volunteer outside an HTTP request (bootstrap and test helpers). */
export async function createVolunteer(orgId: OrgId, details: NewVolunteer): Promise<Volunteer> {
  const email =
    details.email === undefined || details.email === null ? null : normaliseEmail(details.email)
  const outcome = await forOrg(orgId).run((db) =>
    createVolunteerIn(db, orgId, null, { ...details, email }),
  )
  if (!outcome.ok) {
    throw new Error(`The volunteer ${details.name} was not created: ${outcome.because}`)
  }
  return {
    id: outcome.value.id,
    name: outcome.value.name,
    email: outcome.value.email,
    mobile: details.mobile ?? null,
  }
}

/** The live Volunteer at `rawEmail`, or `null`. */
export async function volunteerByEmail(
  orgId: OrgId,
  rawEmail: string,
): Promise<(Volunteer & { readonly email: string }) | null> {
  const email = normaliseEmail(rawEmail)
  const [found] = await forOrg(orgId).run((db) =>
    db
      .select()
      .from(volunteers)
      .where(and(eq(volunteers.email, email), isNull(volunteers.removedAt)))
      .limit(1),
  )
  if (found === undefined) return null
  return {
    id: found.id,
    name: found.name,
    email: found.email ?? email,
    mobile: found.mobile,
  }
}

/** Whether `rawEmail` belongs to a removed Volunteer in this Organisation. */
export async function hasLeftTheRescue(orgId: OrgId, rawEmail: string): Promise<boolean> {
  const email = normaliseEmail(rawEmail)
  const [gone] = await forOrg(orgId).run((db) =>
    db
      .select({ id: volunteers.id })
      .from(volunteers)
      .where(and(eq(volunteers.email, email), isNotNull(volunteers.removedAt)))
      .limit(1),
  )
  return gone !== undefined
}

/** The live Volunteer at `rawMobile`, or `null` (#78, ADR 0029). */
export async function volunteerByMobile(
  orgId: OrgId,
  rawMobile: string,
): Promise<Volunteer | null> {
  const mobile = normaliseMobile(rawMobile)
  if (mobile === null) return null

  const [found] = await forOrg(orgId).run((db) =>
    db
      .select()
      .from(volunteers)
      .where(and(eq(volunteers.mobile, mobile), isNull(volunteers.removedAt)))
      .limit(1),
  )
  if (found === undefined) return null
  return {
    id: found.id,
    name: found.name,
    email: found.email,
    mobile: found.mobile,
  }
}

/** Whether `rawMobile` belongs to a removed Volunteer in this Organisation. */
export async function hasLeftTheRescueByMobile(orgId: OrgId, rawMobile: string): Promise<boolean> {
  const mobile = normaliseMobile(rawMobile)
  if (mobile === null) return false

  const [gone] = await forOrg(orgId).run((db) =>
    db
      .select({ id: volunteers.id })
      .from(volunteers)
      .where(and(eq(volunteers.mobile, mobile), isNotNull(volunteers.removedAt)))
      .limit(1),
  )
  return gone !== undefined
}

/** Confers a role outside an HTTP request (bootstrap / founding member). */
export async function grantRole(orgId: OrgId, volunteerId: string, role: Role): Promise<void> {
  const outcome = await forOrg(orgId).run((db) =>
    grantRoleIn(db, orgId, null, { volunteerId, role }),
  )
  if (!outcome.ok) {
    throw new Error(`${role} was not granted to ${volunteerId}: ${outcome.because}`)
  }
}

/** Records the founding officer's release idempotently during bootstrap (ADR 0017). */
export async function recordFoundingRelease(
  orgId: OrgId,
  volunteerId: string,
  timeZone: string,
): Promise<void> {
  await forOrg(orgId).run(async (db) => {
    const [already] = await db
      .select({ id: releaseSignatures.id })
      .from(releaseSignatures)
      .where(eq(releaseSignatures.volunteerId, volunteerId))
      .limit(1)
    if (already !== undefined) return

    const today = todayIn(timeZone)
    const versions = await releaseVersionList(db)
    const current =
      versions[0] ??
      (await publishReleaseVersion(db, orgId, null, {
        label: 'Release on file at founding',
        validFrom: today,
        obsoletesPrior: false,
      }))

    const outcome = await recordReleaseSignature(db, orgId, null, {
      volunteerId,
      releaseVersionId: current.id,
      signedOn: today,
      byParent: false,
    })
    if (!outcome.ok) {
      throw new Error(
        `The founding release was not recorded for ${volunteerId}: ${outcome.because}`,
      )
    }
  })
}

/**
 * Claims an Account for `volunteerId` on sign-in, leaving any existing
 * revocation untouched so an officer's revocation is never silently undone.
 */
export async function claimAccount(orgId: OrgId, volunteerId: string): Promise<void> {
  await forOrg(orgId).run((db) =>
    db.insert(volunteerAccounts).values({ volunteerId }).onConflictDoNothing(),
  )
}

/** Marks a Volunteer removed and revokes their role grants inside `orgId`. */
export async function removeVolunteer(orgId: OrgId, volunteerId: string): Promise<void> {
  await forOrg(orgId).run((db) => removeVolunteerIn(db, orgId, null, { volunteerId }))
}
