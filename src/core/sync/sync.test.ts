/**
 * Unit tests for Core delta-sync event persistence and in-process pub/sub bus (ADR 0033).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { OrgSyncBus } from './bus'
import {
  appendSyncEvent,
  latestSyncCursor,
  readSyncEventsSince,
  type SyncEventRecord,
} from './events'

const SYNC_ORG = '00000000-0000-0000-0000-000000000210'
const OTHER_ORG = '00000000-0000-0000-0000-000000000211'

describe('core sync log and bus', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return servingRescue(SYNC_ORG)
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), { name: 'Sync Barn', timeZone: 'America/New_York' })
  })

  afterEach(async () => {
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  it('appends monotonic sync events, filters by topic/entityId, and paginates with hasMore', async () => {
    await forOrg(orgId()).run(async (db) => {
      expect(await latestSyncCursor(db)).toBe(0)

      const first = await appendSyncEvent(db, {
        topic: 'shift',
        entityId: 'shift-a',
        kind: 'item.done',
        payload: { itemId: 'i-1' },
      })
      const second = await appendSyncEvent(db, {
        topic: 'board',
        entityId: 'board',
        kind: 'horse.created',
        payload: { horseId: 'h-1' },
      })
      const third = await appendSyncEvent(db, {
        topic: 'shift',
        entityId: 'shift-b',
        kind: 'item.done',
        payload: { itemId: 'i-2' },
      })

      expect(first.seq).toBe(1)
      expect(second.seq).toBe(2)
      expect(third.seq).toBe(3)
      expect(await latestSyncCursor(db)).toBe(3)

      const page1 = await readSyncEventsSince(db, { since: 0, limit: 2 })
      expect(page1.events.map((e) => e.seq)).toEqual([1, 2])
      expect(page1.cursor).toBe(2)
      expect(page1.hasMore).toBe(true)

      const page2 = await readSyncEventsSince(db, { since: page1.cursor, limit: 2 })
      expect(page2.events.map((e) => e.seq)).toEqual([3])
      expect(page2.cursor).toBe(3)
      expect(page2.hasMore).toBe(false)

      const onlyShiftA = await readSyncEventsSince(db, {
        since: 0,
        topics: ['shift'],
        entityId: 'shift-a',
      })
      expect(onlyShiftA.events).toHaveLength(1)
      expect(onlyShiftA.events[0]?.payload).toEqual({ itemId: 'i-1' })

      const caughtUp = await readSyncEventsSince(db, { since: 3 })
      expect(caughtUp.events).toEqual([])
      expect(caughtUp.cursor).toBe(3)
      expect(caughtUp.hasMore).toBe(false)
    })
  })

  it('fans out filtered post-commit events per org and isolates listener errors', () => {
    const bus = new OrgSyncBus()
    const receivedA: SyncEventRecord[] = []
    const receivedBoard: SyncEventRecord[] = []
    const receivedOther: SyncEventRecord[] = []

    const unsubBroken = bus.subscribe(SYNC_ORG as OrgId, {}, () => {
      throw new Error('broken stream')
    })
    const unsubA = bus.subscribe(
      SYNC_ORG as OrgId,
      { topics: ['shift'], entityId: 'shift-a' },
      (e) => {
        receivedA.push(e)
      },
    )
    const unsubBoard = bus.subscribe(SYNC_ORG as OrgId, { topics: ['board'] }, (e) => {
      receivedBoard.push(e)
    })
    const unsubOther = bus.subscribe(OTHER_ORG as OrgId, {}, (e) => {
      receivedOther.push(e)
    })

    expect(bus.subscriberCount(SYNC_ORG as OrgId)).toBe(3)

    const ev1: SyncEventRecord = {
      seq: 1,
      topic: 'shift',
      entityId: 'shift-a',
      kind: 'item.done',
      payload: { ok: true },
      recordedAt: 1000,
    }
    const ev2: SyncEventRecord = {
      seq: 2,
      topic: 'board',
      entityId: 'board',
      kind: 'horse.created',
      payload: { ok: true },
      recordedAt: 2000,
    }

    bus.publish(SYNC_ORG as OrgId, [ev1, ev2])

    expect(receivedA).toEqual([ev1])
    expect(receivedBoard).toEqual([ev2])
    expect(receivedOther).toEqual([])

    unsubBroken()
    unsubA()
    unsubBoard()
    unsubOther()
    expect(bus.subscriberCount()).toBe(0)
  })
})
