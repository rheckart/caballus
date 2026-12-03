/**
 * In-process per-Organisation post-commit pub/sub fan-out for SSE streams (ADR 0033).
 *
 * Subscribers receive only events published after their transaction commits via
 * `afterCommit`, preventing uncommitted state from ever reaching connected barn
 * devices or kiosks.
 */
import type { OrgId } from '../../db/for-org'
import type { SyncEventRecord, SyncTopic } from './events'

export interface SyncSubscriptionFilter {
  readonly topics?: readonly SyncTopic[]
  readonly entityId?: string
}

export type SyncListener = (event: SyncEventRecord) => void

interface Subscriber {
  readonly filter: SyncSubscriptionFilter
  readonly listener: SyncListener
}

function matchesFilter(filter: SyncSubscriptionFilter, event: SyncEventRecord): boolean {
  if (filter.topics !== undefined && !filter.topics.includes(event.topic)) return false
  if (filter.entityId !== undefined && filter.entityId !== event.entityId) return false
  return true
}

export class OrgSyncBus {
  private readonly listeners = new Map<string, Set<Subscriber>>()

  subscribe(orgId: OrgId, filter: SyncSubscriptionFilter, listener: SyncListener): () => void {
    const entry: Subscriber = { filter, listener }
    let orgSet = this.listeners.get(orgId)
    if (orgSet === undefined) {
      orgSet = new Set()
      this.listeners.set(orgId, orgSet)
    }
    orgSet.add(entry)

    let active = true
    return () => {
      if (!active) return
      active = false
      const set = this.listeners.get(orgId)
      if (set === undefined) return
      set.delete(entry)
      if (set.size === 0) this.listeners.delete(orgId)
    }
  }

  publish(orgId: OrgId, events: readonly SyncEventRecord[]): void {
    if (events.length === 0) return
    const orgSet = this.listeners.get(orgId)
    if (orgSet === undefined || orgSet.size === 0) return

    const snapshot = [...orgSet]
    for (const event of events) {
      for (const subscriber of snapshot) {
        if (!matchesFilter(subscriber.filter, event)) continue
        try {
          subscriber.listener(event)
        } catch {
          // One broken SSE consumer never interrupts sibling streams.
        }
      }
    }
  }

  subscriberCount(orgId?: OrgId): number {
    if (orgId !== undefined) return this.listeners.get(orgId)?.size ?? 0
    let total = 0
    for (const set of this.listeners.values()) total += set.size
    return total
  }

  clear(): void {
    this.listeners.clear()
  }
}

export const syncBus = new OrgSyncBus()

export function resetSyncBusForTest(): void {
  syncBus.clear()
}
