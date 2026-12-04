/**
 * Unit tests for offline barn mutation batcher and snapshot cache (ADR 0033).
 */
import { describe, expect, it, vi } from 'vitest'

import type { SyncBatchResponse } from './api-contract'
import {
  cacheSnapshot,
  enqueueSyncMutation,
  flushSyncMutations,
  readCachedSnapshot,
} from './sync-queue'
import type { QueuedSyncMutation, SyncSnapshot, SyncStore } from './sync-store.browser'

function memorySyncStore(): SyncStore {
  const snapshots = new Map<string, SyncSnapshot>()
  const mutations = new Map<string, QueuedSyncMutation>()
  return {
    loadSnapshot<T>(key: string) {
      return Promise.resolve((snapshots.get(key) as SyncSnapshot<T> | undefined) ?? null)
    },
    saveSnapshot<T>(snapshot: SyncSnapshot<T>) {
      snapshots.set(snapshot.key, snapshot)
      return Promise.resolve()
    },
    listMutations() {
      return Promise.resolve([...mutations.values()].sort((a, b) => a.queuedAt - b.queuedAt))
    },
    putMutation(mutation) {
      mutations.set(mutation.idempotencyKey, mutation)
      return Promise.resolve()
    },
    removeMutations(keys) {
      for (const key of keys) mutations.delete(key)
      return Promise.resolve()
    },
  }
}

describe('sync-queue', () => {
  it('stores and reads cached snapshots with monotonic savedAt timestamp', async () => {
    const store = memorySyncStore()
    const saved = await cacheSnapshot(store, 'board', { horses: ['Apollo'] }, 7)
    expect(saved.key).toBe('board')
    expect(saved.cursor).toBe(7)

    const loaded = await readCachedSnapshot<{ horses: string[] }>(store, 'board')
    expect(loaded?.data).toEqual({ horses: ['Apollo'] })
    expect(loaded?.cursor).toBe(7)
  })

  it('drops 2xx and 4xx/409 settled mutations while retaining 5xx failures', async () => {
    const store = memorySyncStore()
    await enqueueSyncMutation(store, {
      idempotencyKey: 'k-ok',
      path: '/items/done',
      body: { shiftId: 's1', itemId: 'i1' },
    })
    await enqueueSyncMutation(store, {
      idempotencyKey: 'k-conflict',
      path: '/items/done',
      body: { shiftId: 's1', itemId: 'i2' },
    })
    await enqueueSyncMutation(store, {
      idempotencyKey: 'k-server-err',
      path: '/shifts/notes',
      body: { shiftId: 's1', text: 'Retry me' },
    })

    const dispatch = vi.fn<() => Promise<SyncBatchResponse>>().mockResolvedValue({
      cursor: 12,
      results: [
        { idempotencyKey: 'k-ok', status: 201, body: { itemOutcomeId: 'o1' } },
        { idempotencyKey: 'k-conflict', status: 409, body: { error: 'already_done' } },
        { idempotencyKey: 'k-server-err', status: 503, body: { error: 'unavailable' } },
      ],
    })

    const outcome = await flushSyncMutations(store, dispatch)
    expect(outcome).toEqual({ sent: 1, dropped: 1, retained: 1, cursor: 12 })

    const remaining = await store.listMutations()
    expect(remaining.map((m) => m.idempotencyKey)).toEqual(['k-server-err'])
  })

  it('retains all mutations when dispatch fails on network error', async () => {
    const store = memorySyncStore()
    await enqueueSyncMutation(store, {
      idempotencyKey: 'k-net',
      path: '/items/done',
      body: { shiftId: 's1', itemId: 'i1' },
    })

    const dispatch = vi
      .fn<() => Promise<SyncBatchResponse>>()
      .mockRejectedValue(new Error('offline'))
    const outcome = await flushSyncMutations(store, dispatch)
    expect(outcome).toEqual({ sent: 0, dropped: 0, retained: 1, cursor: null })
    expect(await store.listMutations()).toHaveLength(1)
  })
})
