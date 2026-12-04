/**
 * Audited Organisation Setup mutations (ADR 0034).
 *
 * Zero domain records are created here — inline setup forms submit directly to
 * the existing Core/Feature endpoints. Only the two small persisted setup
 * attributes on `orgs` (`setup_dismissed_at`/`setup_dismissed_by` and
 * `setup_skipped_steps`) change here, each carrying an audit entry.
 */
import { eq } from 'drizzle-orm'

import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import { orgs } from '../../db/schema'
import type { DomainScope } from '../../shared/domain-scopes'
import { validateSkipStep } from '../../shared/setup'
import { now, type DayString } from '../../shared/time'
import { pipelineFor } from '../composition'
import { settingsIn } from '../organisation/settings'
import { audit } from '../roster/audit'
import { timestampOf } from '../time'
import { loadSetupDomainSnapshot, orgSetupMeta } from './state'

export type SetupRefusal =
  | 'organisation_not_found'
  | 'setup_step_not_found'
  | 'setup_step_not_skippable'

export type SetupOutcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly because: SetupRefusal }

function cleanReason(reason: string | null | undefined): string | null {
  if (reason === undefined || reason === null) return null
  const trimmed = reason.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Dismisses the post-readiness setup card on `/` (ADR 0034).
 * Idempotent if already dismissed; reopening `/setup` remains available later.
 */
export async function dismissSetup(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  reason?: string | null,
): Promise<SetupOutcome<{ readonly dismissedAt: number }>> {
  const org = await orgSetupMeta(db, orgId)
  if (org === null) return { ok: false, because: 'organisation_not_found' }

  if (org.setupDismissedAt !== null) {
    return { ok: true, value: { dismissedAt: org.setupDismissedAt.getTime() } }
  }

  const at = timestampOf(now())
  await db
    .update(orgs)
    .set({ setupDismissedAt: at, setupDismissedBy: actorVolunteerId })
    .where(eq(orgs.id, orgId))

  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'organisation',
      entityId: orgId,
      field: 'setup_dismissed',
      before: 'open',
      after: 'dismissed',
      reason: cleanReason(reason),
    },
  ])

  return { ok: true, value: { dismissedAt: at.getTime() } }
}

/**
 * Reopens previously dismissed Organisation Setup state (ADR 0034).
 * Idempotent if already open.
 */
export async function reopenSetup(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  reason?: string | null,
): Promise<SetupOutcome<{ readonly dismissedAt: null }>> {
  const org = await orgSetupMeta(db, orgId)
  if (org === null) return { ok: false, because: 'organisation_not_found' }

  if (org.setupDismissedAt === null) {
    return { ok: true, value: { dismissedAt: null } }
  }

  await db
    .update(orgs)
    .set({ setupDismissedAt: null, setupDismissedBy: null })
    .where(eq(orgs.id, orgId))

  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'organisation',
      entityId: orgId,
      field: 'setup_dismissed',
      before: 'dismissed',
      after: 'open',
      reason: cleanReason(reason),
    },
  ])

  return { ok: true, value: { dismissedAt: null } }
}

/**
 * Marks an optional setup step "Not right now" (ADR 0034).
 *
 * Refuses unknown/inactive steps (`setup_step_not_found`) and prerequisite or
 * readiness-required steps (`setup_step_not_skippable`).
 */
export async function skipSetupStep(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  heldScopes: readonly DomainScope[],
  today: DayString,
  stepId: string,
  reason?: string | null,
): Promise<SetupOutcome<{ readonly skippedSteps: readonly string[] }>> {
  const [loaded, settings] = await Promise.all([
    loadSetupDomainSnapshot(db, orgId, today),
    settingsIn(db, orgId),
  ])
  if (loaded === null) return { ok: false, because: 'organisation_not_found' }

  const pipeline = pipelineFor(settings)
  const state = pipeline.evaluateSetup(loaded.snapshot, heldScopes)
  const check = validateSkipStep(stepId, state.steps)
  if (!check.ok) return { ok: false, because: check.because }

  const current = [...loaded.snapshot.setupSkippedSteps]
  if (current.includes(stepId)) {
    return { ok: true, value: { skippedSteps: current } }
  }

  const next = [...current, stepId]
  await db.update(orgs).set({ setupSkippedSteps: next }).where(eq(orgs.id, orgId))

  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'organisation',
      entityId: orgId,
      field: 'setup_skipped_steps',
      before: JSON.stringify(current),
      after: JSON.stringify(next),
      reason: cleanReason(reason),
    },
  ])

  return { ok: true, value: { skippedSteps: next } }
}

/**
 * Clears a previously skipped optional step (ADR 0034).
 * Idempotent if the step is not currently skipped.
 */
export async function unskipSetupStep(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  stepId: string,
  reason?: string | null,
): Promise<SetupOutcome<{ readonly skippedSteps: readonly string[] }>> {
  const org = await orgSetupMeta(db, orgId)
  if (org === null) return { ok: false, because: 'organisation_not_found' }

  const current = [...org.setupSkippedSteps]
  if (!current.includes(stepId)) {
    return { ok: true, value: { skippedSteps: current } }
  }

  const next = current.filter((id) => id !== stepId)
  await db.update(orgs).set({ setupSkippedSteps: next }).where(eq(orgs.id, orgId))

  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'organisation',
      entityId: orgId,
      field: 'setup_skipped_steps',
      before: JSON.stringify(current),
      after: JSON.stringify(next),
      reason: cleanReason(reason),
    },
  ])

  return { ok: true, value: { skippedSteps: next } }
}
