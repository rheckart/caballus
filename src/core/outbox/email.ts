/**
 * Org-local transactional email outbox (ADR 0033).
 *
 * Enqueues email batches inside the caller's Postgres transaction and drains
 * them over SMTP outside any transaction so mail latency never holds locks or
 * pool connections.
 */
import { and, asc, eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'

import { forOrg, type OrgId, type OrgScopedDatabase } from '../../db/for-org'
import { outboxEmail } from '../../db/schema'
import { EmailNotSentError, sendEmail } from '../../server/email'
import { log } from '../../server/observability'
import { timestampOf } from '../../server/time'
import { now } from '../../shared/time'
import { OUTBOX_CONCURRENCY, runBounded } from './pool'

export interface OutboxEmailItem {
  readonly kind: string
  readonly recipient: string
  readonly subject: string
  readonly body: string
}

export interface DrainedEmailBatch {
  readonly sent: number
  readonly failed: number
}

export async function enqueueEmailBatch(
  db: OrgScopedDatabase,
  orgId: OrgId,
  items: readonly OutboxEmailItem[],
): Promise<{ readonly batchId: string; readonly queued: number }> {
  const batchId = uuidv7()
  if (items.length === 0) return { batchId, queued: 0 }

  await db.insert(outboxEmail).values(
    items.map((item) => ({
      id: uuidv7(),
      orgId,
      batchId,
      kind: item.kind,
      recipient: item.recipient,
      subject: item.subject,
      body: item.body,
      status: 'pending',
      attempts: 0,
      lastError: null,
    })),
  )

  return { batchId, queued: items.length }
}

export async function drainEmailBatch(
  orgId: OrgId,
  batchId: string,
  options: { readonly logEvent?: string } = {},
): Promise<DrainedEmailBatch> {
  const pendingRows = await forOrg(orgId).run((db) =>
    db
      .select({
        id: outboxEmail.id,
        recipient: outboxEmail.recipient,
        subject: outboxEmail.subject,
        body: outboxEmail.body,
        attempts: outboxEmail.attempts,
      })
      .from(outboxEmail)
      .where(and(eq(outboxEmail.batchId, batchId), eq(outboxEmail.status, 'pending')))
      .orderBy(asc(outboxEmail.createdAt), asc(outboxEmail.id)),
  )

  let sent = 0
  let failed = 0
  const logEvent = options.logEvent ?? 'digest_not_sent'

  await runBounded(pendingRows, OUTBOX_CONCURRENCY, async (row) => {
    try {
      await sendEmail({ to: row.recipient, subject: row.subject, text: row.body })
      sent += 1
      await forOrg(orgId).run((db) =>
        db
          .update(outboxEmail)
          .set({
            status: 'sent',
            attempts: row.attempts + 1,
            sentAt: timestampOf(now()),
            lastError: null,
          })
          .where(eq(outboxEmail.id, row.id)),
      )
    } catch (cause) {
      failed += 1
      const because = cause instanceof EmailNotSentError ? cause.because : String(cause)
      log('warn', logEvent, { to: row.recipient, because })
      await forOrg(orgId).run((db) =>
        db
          .update(outboxEmail)
          .set({
            status: 'failed',
            attempts: row.attempts + 1,
            lastError: because,
          })
          .where(eq(outboxEmail.id, row.id)),
      )
    }
  })

  return { sent, failed }
}

/** Recovery sweeper: drains any leftover `'pending'` email batches without resending `'sent'` rows. */
export async function drainPendingEmailOutbox(orgId: OrgId): Promise<{
  readonly batches: number
  readonly sent: number
  readonly failed: number
}> {
  const pendingBatches = await forOrg(orgId).run((db) =>
    db
      .selectDistinct({ batchId: outboxEmail.batchId })
      .from(outboxEmail)
      .where(eq(outboxEmail.status, 'pending')),
  )

  let sent = 0
  let failed = 0
  for (const { batchId } of pendingBatches) {
    const result = await drainEmailBatch(orgId, batchId)
    sent += result.sent
    failed += result.failed
  }

  return { batches: pendingBatches.length, sent, failed }
}
