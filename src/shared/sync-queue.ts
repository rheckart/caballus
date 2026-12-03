/**
 * Offline barn mutation batcher & snapshot cache coordinator (ADR 0033).
 *
 * Uses `now()` from `src/shared/time.ts` so client timestamps obey the
 * `dayBoundary` guardrail (`Date` global banned).
 */
import type { SyncBatchPath, SyncBatchResponse } from './api-contract'
import { now } from './time'
import type { QueuedSyncMutation, SyncSnapshot, SyncStore } from './sync-store.browser'

const MAX_BATCH_SIZE = 50

export interface EnqueueSyncInput {
  readonly idempotencyKey: string
  readonly path: SyncBatchPath
  readonly body: Record<string, unknown>
}

export type SyncBatchDispatcher = (
  mutations: readonly Pick<QueuedSyncMutation, 'idempotencyKey' | 'path' | 'body'>[],
) => Promise<SyncBatchResponse>

export interface FlushSyncResult {
  readonly sent: number
  readonly dropped: number
  readonly retained: number
  readonly cursor: number | null
}

export async function cacheSnapshot<T>(
  store: SyncStore,
  key: string,
  data: T,
  cursor = 0,
): Promise<SyncSnapshot<T>> {
  const snapshot: SyncSnapshot<T> = {
    key,
    cursor,
    savedAt: now(),
    data,
  }
  await store.saveSnapshot(snapshot)
  return snapshot
}

export async function readCachedSnapshot<T>(
  store: SyncStore,
  key: string,
): Promise<SyncSnapshot<T> | null> {
  return store.loadSnapshot<T>(key)
}

export async function enqueueSyncMutation(
  store: SyncStore,
  input: EnqueueSyncInput,
): Promise<QueuedSyncMutation> {
  const mutation: QueuedSyncMutation = {
    idempotencyKey: input.idempotencyKey,
    path: input.path,
    body: input.body,
    queuedAt: now(),
  }
  await store.putMutation(mutation)
  return mutation
}

export async function flushSyncMutations(
  store: SyncStore,
  dispatchBatch: SyncBatchDispatcher,
): Promise<FlushSyncResult> {
  const pending = await store.listMutations()
  if (pending.length === 0) {
    return { sent: 0, dropped: 0, retained: 0, cursor: null }
  }

  let sent = 0
  let dropped = 0
  let retained = 0
  let latestCursor: number | null = null

  for (let offset = 0; offset < pending.length; offset += MAX_BATCH_SIZE) {
    const chunk = pending.slice(offset, offset + MAX_BATCH_SIZE)
    let answer: SyncBatchResponse
    try {
      answer = await dispatchBatch(
        chunk.map((item) => ({
          idempotencyKey: item.idempotencyKey,
          path: item.path,
          body: item.body,
        })),
      )
    } catch {
      retained += pending.length - offset
      break
    }

    latestCursor = answer.cursor
    const settledKeys: string[] = []
    for (const item of answer.results) {
      if (item.status >= 200 && item.status < 300) {
        sent += 1
        settledKeys.push(item.idempotencyKey)
      } else if (item.status >= 400 && item.status < 500) {
        // 4xx (including 409 domain refusals) never become true on retry.
        dropped += 1
        settledKeys.push(item.idempotencyKey)
      } else {
        retained += 1
      }
    }
    await store.removeMutations(settledKeys)
  }

  return { sent, dropped, retained, cursor: latestCursor }
}
