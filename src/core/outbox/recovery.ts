/**
 * Startup outbox recovery worker (ADR 0033).
 *
 * Drains leftover `'pending'` SMS and email batches across provisioned
 * Organisation databases after a crash or restart without blocking HTTP startup
 * and without resending already-`'sent'` rows.
 */
import { OrgDatabaseNotProvisionedError, type OrgId } from '../../db/for-org'
import { log } from '../../server/observability'
import { rescues } from '../../server/rescues'
import { drainPendingEmailOutbox } from './email'
import { drainPendingSmsOutbox } from './sms'

export interface OutboxRecoveryReport {
  readonly orgsChecked: number
  readonly orgsSkipped: number
  readonly smsBatches: number
  readonly smsSent: number
  readonly smsFailed: number
  readonly smsUnsubscribed: number
  readonly emailBatches: number
  readonly emailSent: number
  readonly emailFailed: number
}

let recoveryStarted = false

/**
 * Recovers pending SMS and email outbox batches for each unique `orgId`,
 * skipping unprovisioned databases cleanly and isolating failures per org.
 */
export async function recoverPendingOutboxes(
  orgIds: readonly OrgId[],
): Promise<OutboxRecoveryReport> {
  const uniqueOrgIds: OrgId[] = []
  const seen = new Set<string>()
  for (const orgId of orgIds) {
    if (seen.has(orgId)) continue
    seen.add(orgId)
    uniqueOrgIds.push(orgId)
  }

  let orgsChecked = 0
  let orgsSkipped = 0
  let smsBatches = 0
  let smsSent = 0
  let smsFailed = 0
  let smsUnsubscribed = 0
  let emailBatches = 0
  let emailSent = 0
  let emailFailed = 0

  for (const orgId of uniqueOrgIds) {
    try {
      const sms = await drainPendingSmsOutbox(orgId)
      const email = await drainPendingEmailOutbox(orgId)
      orgsChecked += 1
      smsBatches += sms.batches
      smsSent += sms.sent
      smsFailed += sms.failed
      smsUnsubscribed += sms.unsubscribed
      emailBatches += email.batches
      emailSent += email.sent
      emailFailed += email.failed
    } catch (error) {
      if (error instanceof OrgDatabaseNotProvisionedError) {
        orgsSkipped += 1
        continue
      }
      log('warn', 'outbox_recovery_failed', {
        orgId,
        because: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const report: OutboxRecoveryReport = {
    orgsChecked,
    orgsSkipped,
    smsBatches,
    smsSent,
    smsFailed,
    smsUnsubscribed,
    emailBatches,
    emailSent,
    emailFailed,
  }

  if (smsBatches > 0 || emailBatches > 0) {
    log('info', 'outbox_recovery_complete', { ...report })
  }

  return report
}

/**
 * Schedules a one-shot background sweep of pending outbox batches across all
 * configured Organisations on server boot (no-op under Vitest / test mode).
 */
export function startOutboxRecovery(): void {
  if (recoveryStarted) return
  if (process.env.VITEST !== undefined || process.env.NODE_ENV === 'test') return

  recoveryStarted = true

  let configuredRescues
  try {
    configuredRescues = rescues()
  } catch {
    return
  }

  const orgIds = [
    ...new Set([...configuredRescues.values()].map((rescue) => rescue.orgId)),
  ] as OrgId[]
  if (orgIds.length === 0) return

  queueMicrotask(() => {
    void recoverPendingOutboxes(orgIds).catch((error) => {
      log('warn', 'outbox_recovery_failed', {
        because: error instanceof Error ? error.message : String(error),
      })
    })
  })
}
