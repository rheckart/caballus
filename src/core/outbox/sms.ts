/**
 * Org-local transactional SMS outbox (ADR 0033).
 *
 * Rows are enqueued inside the mutation transaction so database state (such as
 * `urgent_sent_at`) and outbound intent commit atomically, and drained only
 * **after** commit so carrier HTTP latency never pins a Postgres connection.
 * Also enforces the rolling 24-hour daily cap durably per Organisation across
 * process restarts.
 */
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'

import { forOrg, type OrgId, type OrgScopedDatabase } from '../../db/for-org'
import { outboxSms, volunteers } from '../../db/schema'
import { log } from '../../server/observability'
import { DAILY_CAP, TextNotSentError, sendText, wasUnsubscribed } from '../../server/sms'
import { timestampOf } from '../../server/time'
import { instant, now } from '../../shared/time'
import { OUTBOX_CONCURRENCY, runBounded } from './pool'

const WINDOW_MILLIS = 24 * 60 * 60 * 1000

export interface OutboxSmsItem {
  readonly kind: string
  readonly volunteerId: string | null
  readonly recipient: string
  readonly body: string
}

export interface EnqueuedSmsBatch {
  readonly batchId: string
  readonly queued: number
  readonly refusedByCap: number
}

export interface DrainedSmsBatch {
  readonly sent: number
  readonly failed: number
  readonly unsubscribed: number
}

export async function enqueueSmsBatch(
  db: OrgScopedDatabase,
  orgId: OrgId,
  items: readonly OutboxSmsItem[],
  options: {
    readonly cap?: number
    readonly about?: Record<string, unknown>
    readonly logEvent?: string
  } = {},
): Promise<EnqueuedSmsBatch> {
  const batchId = uuidv7()
  if (items.length === 0) return { batchId, queued: 0, refusedByCap: 0 }

  const cap = options.cap ?? DAILY_CAP
  const cutoff = timestampOf(instant(now() - WINDOW_MILLIS))
  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(outboxSms)
    .where(
      and(
        eq(outboxSms.orgId, orgId),
        inArray(outboxSms.status, ['pending', 'sent']),
        gte(outboxSms.createdAt, cutoff),
      ),
    )
    .limit(1)

  const recentCount = countRow?.count ?? 0
  const remaining = Math.max(0, cap - recentCount)
  const toQueue = items.slice(0, remaining)
  const capped = items.slice(remaining)
  const capReason = `the cap of ${String(cap)} in twenty-four hours is spent`
  const logEvent = options.logEvent ?? 'urgent_send_not_sent'

  const rows = [
    ...toQueue.map((item) => ({
      id: uuidv7(),
      orgId,
      batchId,
      kind: item.kind,
      volunteerId: item.volunteerId,
      recipient: item.recipient,
      body: item.body,
      status: 'pending',
      attempts: 0,
      lastError: null,
    })),
    ...capped.map((item) => ({
      id: uuidv7(),
      orgId,
      batchId,
      kind: item.kind,
      volunteerId: item.volunteerId,
      recipient: item.recipient,
      body: item.body,
      status: 'failed',
      attempts: 1,
      lastError: capReason,
    })),
  ]

  await db.insert(outboxSms).values(rows)

  for (const item of capped) {
    log('warn', logEvent, {
      ...(options.about ?? {}),
      volunteerId: item.volunteerId,
      because: capReason,
    })
  }

  return { batchId, queued: toQueue.length, refusedByCap: capped.length }
}

export async function drainSmsBatch(
  orgId: OrgId,
  batchId: string,
  options: { readonly about?: Record<string, unknown>; readonly logEvent?: string } = {},
): Promise<DrainedSmsBatch> {
  const pendingRows = await forOrg(orgId).run((db) =>
    db
      .select({
        id: outboxSms.id,
        volunteerId: outboxSms.volunteerId,
        recipient: outboxSms.recipient,
        body: outboxSms.body,
        attempts: outboxSms.attempts,
      })
      .from(outboxSms)
      .where(and(eq(outboxSms.batchId, batchId), eq(outboxSms.status, 'pending')))
      .orderBy(asc(outboxSms.createdAt), asc(outboxSms.id)),
  )

  let sent = 0
  let failed = 0
  let unsubscribed = 0
  const logEvent = options.logEvent ?? 'urgent_send_not_sent'
  const about = options.about ?? {}

  await runBounded(pendingRows, OUTBOX_CONCURRENCY, async (row) => {
    try {
      await sendText(orgId, { to: row.recipient, text: row.body })
      sent += 1
      await forOrg(orgId).run((db) =>
        db
          .update(outboxSms)
          .set({
            status: 'sent',
            attempts: row.attempts + 1,
            sentAt: timestampOf(now()),
            lastError: null,
          })
          .where(eq(outboxSms.id, row.id)),
      )
    } catch (cause) {
      const because = cause instanceof TextNotSentError ? cause.because : String(cause)
      const isStop = wasUnsubscribed(cause)
      if (isStop) unsubscribed += 1
      else failed += 1

      log('warn', logEvent, {
        ...about,
        volunteerId: row.volunteerId,
        because,
      })

      await forOrg(orgId).run(async (db) => {
        await db
          .update(outboxSms)
          .set({
            status: isStop ? 'unsubscribed' : 'failed',
            attempts: row.attempts + 1,
            lastError: because,
          })
          .where(eq(outboxSms.id, row.id))
        if (isStop && row.volunteerId !== null) {
          await db
            .update(volunteers)
            .set({ smsStoppedAt: timestampOf(now()) })
            .where(and(eq(volunteers.id, row.volunteerId), isNull(volunteers.smsStoppedAt)))
          log('info', 'sms_stop_recorded', { volunteerId: row.volunteerId })
        }
      })
    }
  })

  return { sent, failed, unsubscribed }
}

/** Recovery sweeper: drains any leftover `'pending'` SMS batches without resending `'sent'` rows. */
export async function drainPendingSmsOutbox(orgId: OrgId): Promise<{
  readonly batches: number
  readonly sent: number
  readonly failed: number
  readonly unsubscribed: number
}> {
  const pendingBatches = await forOrg(orgId).run((db) =>
    db
      .selectDistinct({ batchId: outboxSms.batchId })
      .from(outboxSms)
      .where(eq(outboxSms.status, 'pending')),
  )

  let sent = 0
  let failed = 0
  let unsubscribed = 0
  for (const { batchId } of pendingBatches) {
    const result = await drainSmsBatch(orgId, batchId)
    sent += result.sent
    failed += result.failed
    unsubscribed += result.unsubscribed
  }

  return { batches: pendingBatches.length, sent, failed, unsubscribed }
}
