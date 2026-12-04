/**
 * Browser IndexedDB persistence for the barn offline island (ADR 0033).
 *
 * Holds cached shift/board snapshots and pending barn mutations across app
 * reloads on poor connectivity, degrading cleanly to no-ops in SSR, jsdom, or
 * restricted browser storage contexts.
 */
import type { SyncBatchPath } from './api-contract'

export interface SyncSnapshot<T = unknown> {
  readonly key: string
  readonly cursor: number
  readonly savedAt: number
  readonly data: T
}

export interface QueuedSyncMutation {
  readonly idempotencyKey: string
  readonly path: SyncBatchPath
  readonly body: Record<string, unknown>
  readonly queuedAt: number
}

export interface SyncStore {
  loadSnapshot<T = unknown>(key: string): Promise<SyncSnapshot<T> | null>
  saveSnapshot<T = unknown>(snapshot: SyncSnapshot<T>): Promise<void>
  listMutations(): Promise<QueuedSyncMutation[]>
  putMutation(mutation: QueuedSyncMutation): Promise<void>
  removeMutations(keys: readonly string[]): Promise<void>
}

const DB_NAME = 'caballus-sync'
const DB_VERSION = 1
const SNAPSHOTS_STORE = 'snapshots'
const MUTATIONS_STORE = 'mutations'

function idbFactory(): IDBFactory | null {
  try {
    if (typeof globalThis === 'undefined' || !('indexedDB' in globalThis)) return null
    return globalThis.indexedDB ?? null
  } catch {
    return null
  }
}

function openSyncDb(): Promise<IDBDatabase | null> {
  const factory = idbFactory()
  if (factory === null) return Promise.resolve(null)

  return new Promise((resolve) => {
    try {
      const request = factory.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(SNAPSHOTS_STORE)) {
          db.createObjectStore(SNAPSHOTS_STORE, { keyPath: 'key' })
        }
        if (!db.objectStoreNames.contains(MUTATIONS_STORE)) {
          db.createObjectStore(MUTATIONS_STORE, { keyPath: 'idempotencyKey' })
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

function wrapRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

export const browserSyncStore: SyncStore = {
  async loadSnapshot<T = unknown>(key: string): Promise<SyncSnapshot<T> | null> {
    const db = await openSyncDb()
    if (db === null) return null
    try {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readonly')
      const found = (await wrapRequest(tx.objectStore(SNAPSHOTS_STORE).get(key))) as
        SyncSnapshot<T> | undefined
      return found ?? null
    } catch {
      return null
    } finally {
      db.close()
    }
  },

  async saveSnapshot<T = unknown>(snapshot: SyncSnapshot<T>): Promise<void> {
    const db = await openSyncDb()
    if (db === null) return
    try {
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite')
      await wrapRequest(tx.objectStore(SNAPSHOTS_STORE).put(snapshot))
    } catch {
      // Best-effort offline cache: ignore quota or private-mode failures.
    } finally {
      db.close()
    }
  },

  async listMutations(): Promise<QueuedSyncMutation[]> {
    const db = await openSyncDb()
    if (db === null) return []
    try {
      const tx = db.transaction(MUTATIONS_STORE, 'readonly')
      const rows = (await wrapRequest(tx.objectStore(MUTATIONS_STORE).getAll())) as
        QueuedSyncMutation[] | undefined
      return (rows ?? []).slice().sort((a, b) => a.queuedAt - b.queuedAt)
    } catch {
      return []
    } finally {
      db.close()
    }
  },

  async putMutation(mutation: QueuedSyncMutation): Promise<void> {
    const db = await openSyncDb()
    if (db === null) return
    try {
      const tx = db.transaction(MUTATIONS_STORE, 'readwrite')
      await wrapRequest(tx.objectStore(MUTATIONS_STORE).put(mutation))
    } catch {
      // Best-effort offline cache.
    } finally {
      db.close()
    }
  },

  async removeMutations(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return
    const db = await openSyncDb()
    if (db === null) return
    try {
      const tx = db.transaction(MUTATIONS_STORE, 'readwrite')
      const store = tx.objectStore(MUTATIONS_STORE)
      await Promise.all(keys.map((key) => wrapRequest(store.delete(key))))
    } catch {
      // Best-effort offline cache.
    } finally {
      db.close()
    }
  },
}
