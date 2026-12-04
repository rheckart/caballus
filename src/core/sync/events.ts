/**
 * Append-only per-Organisation delta-sync event log (ADR 0033).
 *
 * Strictly Core: stores topic/entity deltas inside the same SQLite transaction
 * as the domain mutation so cursors advance monotonically and atomically with
 * committed state. Feature-blind by `CORE_BOUNDARY`.
 */
import { and, asc, eq, gt, inArray, max, type SQL } from 'drizzle-orm'

import type { OrgScopedDatabase } from '../../db/for-org'
import { syncEvents } from '../../db/schema'

export const SYNC_TOPICS = ['shift', 'board'] as const

export type SyncTopic = (typeof SYNC_TOPICS)[number]

export function isSyncTopic(value: unknown): value is SyncTopic {
  return value === 'shift' || value === 'board'
}

export interface SyncEventRecord {
  readonly seq: number
  readonly topic: SyncTopic
  readonly entityId: string
  readonly kind: string
  readonly payload: unknown
  readonly recordedAt: number
}

export interface NewSyncEvent {
  readonly topic: SyncTopic
  readonly entityId: string
  readonly kind: string
  readonly payload: unknown
}

export interface SyncReadOptions {
  readonly since: number
  readonly topics?: readonly SyncTopic[]
  readonly entityId?: string
  readonly limit?: number
}

export interface SyncReadResult {
  readonly events: SyncEventRecord[]
  readonly cursor: number
  readonly hasMore: boolean
}

const DEFAULT_SYNC_LIMIT = 200
const MAX_SYNC_LIMIT = 500

/** Appends a sequential sync event inside the caller's active transaction. */
export async function appendSyncEvent(
  db: OrgScopedDatabase,
  input: NewSyncEvent,
): Promise<SyncEventRecord> {
  const [row] = await db
    .insert(syncEvents)
    .values({
      topic: input.topic,
      entityId: input.entityId,
      kind: input.kind,
      payload: JSON.stringify(input.payload),
    })
    .returning()

  if (row === undefined) {
    throw new Error(`Failed to append sync event (${input.topic}:${input.kind}).`)
  }

  return {
    seq: row.seq,
    topic: input.topic,
    entityId: row.entityId,
    kind: row.kind,
    payload: input.payload,
    recordedAt: row.recordedAt.getTime(),
  }
}

/** Returns the highest committed sequence number in this Organisation DB, or `0`. */
export async function latestSyncCursor(db: OrgScopedDatabase): Promise<number> {
  const [row] = await db.select({ cursor: max(syncEvents.seq) }).from(syncEvents)
  return row?.cursor ?? 0
}

/** Reads committed delta events strictly newer than `since` in sequence order. */
export async function readSyncEventsSince(
  db: OrgScopedDatabase,
  opts: SyncReadOptions,
): Promise<SyncReadResult> {
  const limit = Math.max(1, Math.min(Math.trunc(opts.limit ?? DEFAULT_SYNC_LIMIT), MAX_SYNC_LIMIT))
  if (opts.topics !== undefined && opts.topics.length === 0) {
    return { events: [], cursor: await latestSyncCursor(db), hasMore: false }
  }

  const conditions: SQL[] = [gt(syncEvents.seq, opts.since)]
  if (opts.topics !== undefined && opts.topics.length > 0) {
    conditions.push(inArray(syncEvents.topic, [...opts.topics]))
  }
  if (opts.entityId !== undefined) {
    conditions.push(eq(syncEvents.entityId, opts.entityId))
  }

  const rows = await db
    .select()
    .from(syncEvents)
    .where(and(...conditions))
    .orderBy(asc(syncEvents.seq))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows

  const events: SyncEventRecord[] = page.map((row) => ({
    seq: row.seq,
    topic: row.topic as SyncTopic,
    entityId: row.entityId,
    kind: row.kind,
    payload: parsePayload(row.payload),
    recordedAt: row.recordedAt.getTime(),
  }))

  const last = events[events.length - 1]
  const cursor = last !== undefined ? last.seq : await latestSyncCursor(db)

  return { events, cursor, hasMore }
}

function parsePayload(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}
