/**
 * Delta-sync snapshot, delta pull, batch push, SSE stream, and kiosk isolation
 * tests through the API application's own fetch seam (ADR 0022, ADR 0033).
 */
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { resetSyncBusForTest, syncBus } from '../../core/sync/bus'
import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { releaseSignatures, releaseVersions, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import {
  shiftChecklist,
  shiftList,
  syncBatchResponse,
  syncDeltaResponse,
  syncEventSchema,
  syncSnapshotResponse,
} from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { today, weekdayOf } from '../time'
import { buildApi } from './app'

const SYNC_BARN = '00000000-0000-0000-0000-000000000220'
const TIME_ZONE = 'America/New_York'

describe('delta sync and SSE events, through the API', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return servingRescue(SYNC_BARN)
  }

  function apiAs(volunteerId: string, scopes: readonly DomainScope[]) {
    return buildApi({
      idempotency: sqliteIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: scopes },
      }),
    })
  }

  function apiAsKiosk() {
    return buildApi({
      idempotency: sqliteIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: null,
        kiosk: true,
      }),
    })
  }

  function url(path: string): string {
    return `http://barn.invalid${API_BASE}${path}`
  }

  async function get(api: ReturnType<typeof apiAs>, path: string) {
    const response = await api.fetch(new Request(url(path)))
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
    }
  }

  async function post(
    api: ReturnType<typeof apiAs>,
    path: string,
    payload: Record<string, unknown> = {},
    idempotencyKey?: string,
  ) {
    const response = await api.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: idempotencyKey ?? newIdempotencyKey() }),
      }),
    )
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
    }
  }

  async function postBatch(api: ReturnType<typeof apiAs>, path: string, body: unknown) {
    const response = await api.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
    }
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Sync Barn Horse Rescue',
      timeZone: TIME_ZONE,
      seedShiftTypes: true,
    })
  })

  afterEach(async () => {
    resetSyncBusForTest()
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    resetSyncBusForTest()
    await dataDir.cleanup()
  })

  function day(): DayString {
    return today(TIME_ZONE)
  }

  async function seedRosterable(name: string): Promise<string> {
    const volunteerId = uuidv7()
    const versionId = uuidv7()
    await forOrg(orgId()).run(async (db) => {
      const existing = await db.select({ id: releaseVersions.id }).from(releaseVersions).limit(1)
      const releaseVersionId = existing[0]?.id ?? versionId
      if (existing.length === 0) {
        await db.insert(releaseVersions).values({
          id: versionId,
          label: 'Release 2026',
          validFrom: '2020-01-01',
          obsoletesPrior: false,
          publishedBy: null,
        })
      }
      await db.insert(volunteers).values({
        id: volunteerId,
        name,
        email: `${name.toLowerCase().replace(/\s/g, '-')}-${newIdempotencyKey()}@barn.test`,
        dateOfBirth: '1985-04-01',
        orientedOn: day(),
      })
      await db.insert(releaseSignatures).values({
        id: uuidv7(),
        volunteerId,
        releaseVersionId,
        signedOn: day(),
        byParent: false,
        recordedBy: volunteerId,
      })
    })
    return volunteerId
  }

  async function seedShiftWithItem() {
    const officerId = await seedRosterable('Coordinator Cate')
    const workerId = await seedRosterable('Worker Will')
    const desk = apiAs(officerId, ['roster', 'horse_care'])

    await post(desk, '/shift-patterns', {
      weekday: weekdayOf(day(), TIME_ZONE),
      shiftType: 'feed_am',
      startTime: '06:30',
      targetHeadcount: 2,
    })
    await post(desk, '/shifts/generation')
    const listed = shiftList.parse((await get(desk, '/shifts')).body)
    const shiftId = listed.shifts.find((shift) => shift.day === day())?.id
    if (shiftId === undefined) throw new Error('Expected generated shift for today')

    await post(desk, '/shifts/roster', {
      shiftId,
      volunteerId: workerId,
      position: 'lead',
    })
    await post(desk, '/tasks', {
      subjectKind: 'rescue',
      priority: 'essential',
      period: 'day',
      requiresMedicationAuthority: false,
      closing: false,
      instructionText: 'Sweep the aisle',
    })
    await post(desk, '/items/materialization')
    const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
    const itemId = checklist.items[0]?.id
    if (itemId === undefined) throw new Error('Expected materialized item')

    return { desk, worker: apiAs(workerId, []), officerId, workerId, shiftId, itemId }
  }

  it('serves atomic shift and board snapshots with cursor and enforces kiosk isolation', async () => {
    const { desk, shiftId, itemId, worker } = await seedShiftWithItem()
    await post(desk, '/horses', { name: 'Apollo' })
    await post(worker, '/items/done', { shiftId, itemId })

    const shiftSnapRes = await get(worker, `/sync/snapshot?topic=shift&shiftId=${shiftId}`)
    expect(shiftSnapRes.status).toBe(200)
    const shiftSnap = syncSnapshotResponse.parse(shiftSnapRes.body)
    expect(shiftSnap.topic).toBe('shift')
    if (shiftSnap.topic === 'shift') {
      expect(shiftSnap.cursor).toBe(2)
      expect(shiftSnap.shift.shiftId).toBe(shiftId)
      expect(shiftSnap.shift.items[0]?.done).toBe(true)
    }

    const kiosk = apiAsKiosk()
    const boardSnapRes = await get(kiosk, '/sync/snapshot?topic=board')
    expect(boardSnapRes.status).toBe(200)
    const boardSnap = syncSnapshotResponse.parse(boardSnapRes.body)
    expect(boardSnap.topic).toBe('board')
    if (boardSnap.topic === 'board') {
      expect(boardSnap.cursor).toBe(2)
      expect(
        boardSnap.board.sections.some((s) => s.rows.some((r) => r.horse?.name === 'Apollo')),
      ).toBe(true)
    }

    const deniedShift = await get(kiosk, `/sync/snapshot?topic=shift&shiftId=${shiftId}`)
    expect(deniedShift.status).toBe(403)
    expect(deniedShift.body).toEqual({ error: 'not_authorized', wanted: 'person' })
  })

  it('returns filtered delta events strictly after since and enforces kiosk isolation on GET /sync', async () => {
    const { desk, worker, shiftId, itemId } = await seedShiftWithItem()
    await post(desk, '/horses', { name: 'Comet' })
    await post(worker, '/items/done', { shiftId, itemId })

    const allDeltasRes = await get(worker, '/sync?since=0')
    expect(allDeltasRes.status).toBe(200)
    const allDeltas = syncDeltaResponse.parse(allDeltasRes.body)
    expect(allDeltas.cursor).toBe(2)
    expect(allDeltas.events.map((e) => e.kind)).toEqual(['horse.created', 'item.done'])

    const shiftOnly = syncDeltaResponse.parse(
      (await get(worker, `/sync?since=1&topic=shift&entityId=${shiftId}`)).body,
    )
    expect(shiftOnly.events).toHaveLength(1)
    expect(shiftOnly.events[0]?.kind).toBe('item.done')
    expect(shiftOnly.cursor).toBe(2)

    const kiosk = apiAsKiosk()
    const kioskBoard = await get(kiosk, '/sync?since=0&topic=board')
    expect(kioskBoard.status).toBe(200)
    expect(syncDeltaResponse.parse(kioskBoard.body).events.map((e) => e.topic)).toEqual(['board'])

    expect((await get(kiosk, '/sync?since=0&topic=shift')).status).toBe(403)
    expect((await get(kiosk, '/sync?since=0')).status).toBe(403)
  })

  it('executes mixed POST /sync batch sequentially with per-item idempotency and no lock deadlocks', async () => {
    const { worker, shiftId, itemId } = await seedShiftWithItem()
    const okKey = newIdempotencyKey()
    const failKey = newIdempotencyKey()
    const noteKey = newIdempotencyKey()
    const missingItemId = uuidv7()

    const pushed = await postBatch(worker, '/sync', {
      mutations: [
        { idempotencyKey: okKey, path: '/items/done', body: { shiftId, itemId } },
        {
          idempotencyKey: failKey,
          path: '/items/not-done',
          body: { shiftId, itemId: missingItemId, reason: 'missing item' },
        },
        { idempotencyKey: noteKey, path: '/shifts/notes', body: { shiftId, text: 'Batch note' } },
      ],
    })
    expect(pushed.status).toBe(200)
    const parsed = syncBatchResponse.parse(pushed.body)
    expect(parsed.cursor).toBe(2)
    expect(parsed.results.map((r) => ({ key: r.idempotencyKey, status: r.status }))).toEqual([
      { key: okKey, status: 201 },
      { key: failKey, status: 404 },
      { key: noteKey, status: 201 },
    ])

    // Replaying the same batch with the same keys returns the cached results and emits no extra events.
    const replayed = syncBatchResponse.parse(
      (
        await postBatch(worker, '/sync', {
          mutations: [
            { idempotencyKey: okKey, path: '/items/done', body: { shiftId, itemId } },
            {
              idempotencyKey: failKey,
              path: '/items/not-done',
              body: { shiftId, itemId: missingItemId, reason: 'missing item' },
            },
            {
              idempotencyKey: noteKey,
              path: '/shifts/notes',
              body: { shiftId, text: 'Batch note' },
            },
          ],
        })
      ).body,
    )
    expect(replayed).toEqual(parsed)

    // Kiosk cannot push mutations through POST /sync.
    const kioskDenied = await postBatch(apiAsKiosk(), '/sync', { mutations: [] })
    expect(kioskDenied.status).toBe(401)
  })

  it('streams catch-up and live SSE delta frames, cleans up on abort, and gates kiosk streams', async () => {
    const { desk, worker, shiftId, itemId } = await seedShiftWithItem()
    // Record one initial board mutation before opening the stream.
    await post(desk, '/horses', { name: 'Initial' })

    const kiosk = apiAsKiosk()
    const deniedStream = await kiosk.fetch(
      new Request(url(`/sync/events?topic=shift&entityId=${shiftId}`)),
    )
    expect(deniedStream.status).toBe(403)

    const controller = new AbortController()
    const response = await worker.fetch(
      new Request(url('/sync/events?since=0'), { signal: controller.signal }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()

    let collected = ''
    async function readUntil(marker: string): Promise<void> {
      for (let i = 0; i < 40 && !collected.includes(marker); i += 1) {
        const next = await reader.read()
        if (next.done) break
        collected += decoder.decode(next.value, { stream: true })
      }
    }

    // Receives initial heartbeat/comment + catch-up horse.created event.
    await readUntil('horse.created')
    expect(collected).toContain(': connected')
    expect(syncBus.subscriberCount(orgId())).toBe(1)

    // Trigger live shift mutation while SSE stream is open.
    await post(worker, '/items/done', { shiftId, itemId })
    await readUntil('item.done')

    const parsedEvents = collected
      .split('\n\n')
      .map((frame) => {
        const dataLine = frame.split('\n').find((line) => line.startsWith('data:'))
        return dataLine === undefined
          ? null
          : syncEventSchema.parse(JSON.parse(dataLine.slice('data:'.length).trimStart()))
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)

    expect(parsedEvents.map((e) => e.kind)).toEqual(['horse.created', 'item.done'])

    controller.abort()
    await reader.cancel().catch(() => {})
    expect(syncBus.subscriberCount(orgId())).toBe(0)
  })
})
