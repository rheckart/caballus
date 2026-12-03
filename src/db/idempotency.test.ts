/**
 * ADR 0007's mandatory path: tick a checklist item with the network cut,
 * restore it, replay the queue, assert the tick was recorded exactly once.
 */
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { eq } from 'drizzle-orm'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { floor } from '../server/api/authorization'
import { createApi, json, noContent, type Api } from '../server/api/route'
import { API_BASE } from '../shared/api-client'
import { type Contract } from '../shared/api-contract'
import { createTestDataDir, type TestDataDir } from '../test/org-db'
import { servingRescue } from '../test/rescue'
import { closeOrgDb, forOrg, orgDbPath, type OrgId } from './for-org'
import { forgetKeysPastRetention, sqliteIdempotency } from './idempotency'
import { idempotencyKeys } from './schema'
import { sqliteNowOffsetMs } from './sqlite-time'

const FRONT_BARN = '00000000-0000-0000-0000-0000000000c3'
const OTHER_BARN = '00000000-0000-0000-0000-0000000000c4'

/** The effect a queued write has, standing in for a Shift's checklist. */
const checklistTicks = sqliteTable('checklist_ticks', {
  id: text('id').primaryKey(),
  item: text('item').notNull(),
})

const testContract = {
  reads: {},
  writes: {
    '/ticks': {
      feature: null,
      accepts: z.object({ tickId: z.uuid(), item: z.string() }),
      answers: z.looseObject({}),
    },
    '/quiet': {
      feature: null,
      accepts: z.object({ tickId: z.uuid(), item: z.string() }),
      answers: z.void(),
    },
  },
} as const satisfies Contract

describe('idempotency, against SQLite', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return servingRescue(FRONT_BARN)
  }

  async function ensureTicksTable(): Promise<void> {
    await closeOrgDb(FRONT_BARN)
    const raw = new DatabaseSync(orgDbPath(FRONT_BARN))
    try {
      raw.exec(
        'CREATE TABLE IF NOT EXISTS checklist_ticks (id TEXT PRIMARY KEY NOT NULL, item TEXT NOT NULL);',
      )
    } finally {
      raw.close()
    }
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
      seedShiftTypes: true,
    })
    await dataDir.provisionOrg(servingRescue(OTHER_BARN), {
      name: 'Other Barn',
      timeZone: 'America/New_York',
    })
    servingRescue(FRONT_BARN)
    await ensureTicksTable()
  })

  beforeEach(() => {
    servingRescue(FRONT_BARN)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await forOrg(orgId()).run(async (db) => {
      await db.delete(checklistTicks)
      await db.delete(idempotencyKeys)
    })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  function barn(): { api: Api<typeof testContract>; ran: () => number } {
    let ran = 0
    const api = createApi({
      contract: testContract,
      idempotency: sqliteIdempotency(),
      context: (request) => ({
        orgId: orgId(),
        requestId: request.headers.get('x-request-id') ?? randomUUID(),
        actor: { volunteerId: 'v_01J8', domainScopes: [] },
        kiosk: false,
        sessionToken: null,
      }),
    })

    api.mutation('/ticks', floor('work-on-a-shift-you-are-rostered-on'), async (input, { db }) => {
      ran += 1
      await db.insert(checklistTicks).values({ id: input.tickId, item: input.item })
      return json({ tickId: input.tickId }, 201)
    })

    return { api, ran: () => ran }
  }

  function queued(item: string) {
    return { idempotencyKey: randomUUID(), tickId: randomUUID(), item }
  }

  async function send(
    api: Api<typeof testContract>,
    write: Record<string, unknown>,
    { online = true, to = '/ticks' }: { online?: boolean; to?: string } = {},
  ): Promise<Response | null> {
    if (!online) return null
    return api.fetch(
      new Request(`http://barn.invalid${API_BASE}${to}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(write),
      }),
    )
  }

  async function ticks(): Promise<{ id: string; item: string }[]> {
    return forOrg(orgId()).run((db) =>
      db.select({ id: checklistTicks.id, item: checklistTicks.item }).from(checklistTicks),
    )
  }

  it('records the tick exactly once when the queue is replayed', async () => {
    const { api, ran } = barn()
    const write = queued('muck the paddock')

    expect(await send(api, write, { online: false })).toBeNull()
    expect(await ticks()).toEqual([])

    const first = await send(api, write)
    const replay = await send(api, write)

    expect(first?.status).toBe(201)
    expect(replay?.status).toBe(201)
    await expect(replay?.json()).resolves.toEqual({ tickId: write.tickId })

    expect(await ticks()).toEqual([{ id: write.tickId, item: 'muck the paddock' }])
    expect(ran()).toBe(1)
  })

  it('records the key in the same transaction as the tick, so a rollback takes both', async () => {
    let attempts = 0
    const api = createApi({
      contract: testContract,
      idempotency: sqliteIdempotency(),
      context: () => ({
        orgId: orgId(),
        requestId: randomUUID(),
        actor: { volunteerId: 'v_01J8', domainScopes: [] },
        kiosk: false,
        sessionToken: null,
      }),
    })
    api.mutation('/ticks', floor('work-on-a-shift-you-are-rostered-on'), async (input, { db }) => {
      attempts += 1
      await db.insert(checklistTicks).values({ id: input.tickId, item: input.item })
      if (attempts === 1) throw new Error('the barn lost power')
      return json({ tickId: input.tickId }, 201)
    })

    const write = queued('fill the water trough')

    expect((await send(api, write))?.status).toBe(500)
    const keys = await forOrg(orgId()).run((db) =>
      db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, write.idempotencyKey)),
    )
    expect(keys).toEqual([])
    expect(await ticks()).toEqual([])

    expect((await send(api, write))?.status).toBe(201)
    expect(await ticks()).toHaveLength(1)
  })

  it('runs the work once when two attempts arrive at the same moment', async () => {
    const { api, ran } = barn()
    const write = queued('turn out the geldings')

    const [first, second] = await Promise.all([send(api, write), send(api, write)])

    expect([first?.status, second?.status]).toEqual([201, 201])
    expect(await ticks()).toHaveLength(1)
    expect(ran()).toBe(1)
  })

  it('refuses the same key carrying a different tick', async () => {
    const { api, ran } = barn()
    const write = queued('sweep the barn')

    expect((await send(api, write))?.status).toBe(201)
    const different = await send(api, { ...write, item: 'groom the mares' })

    expect(different?.status).toBe(409)
    await expect(different?.json()).resolves.toEqual({ error: 'idempotency_key_reused' })
    expect(await ticks()).toEqual([{ id: write.tickId, item: 'sweep the barn' }])
    expect(ran()).toBe(1)
  })

  it('replays an answer that had no body as the answer it was', async () => {
    let ran = 0
    const api = createApi({
      contract: testContract,
      idempotency: sqliteIdempotency(),
      context: (request) => ({
        orgId: orgId(),
        requestId: request.headers.get('x-request-id') ?? randomUUID(),
        actor: { volunteerId: 'v_01J8', domainScopes: [] },
        kiosk: false,
        sessionToken: null,
      }),
    })
    api.mutation('/quiet', floor('work-on-a-shift-you-are-rostered-on'), () => {
      ran += 1
      return noContent()
    })

    const write = queued('sweep the barn')
    const first = await send(api, write, { to: '/quiet' })
    const replay = await send(api, write, { to: '/quiet' })

    expect(first?.status).toBe(204)
    expect(replay?.status).toBe(204)
    expect([...(replay?.headers ?? [])]).toEqual([...(first?.headers ?? [])])
    expect(replay?.headers.get('content-type')).toBeNull()
    expect(ran).toBe(1)
  })

  it('will not let one organisation replay another organisation’s key', async () => {
    const { api, ran } = barn()
    const write = queued('hay in every field')
    expect((await send(api, write))?.status).toBe(201)

    const elsewhere = await forOrg(servingRescue(OTHER_BARN)).run((db) =>
      db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, write.idempotencyKey)),
    )
    servingRescue(FRONT_BARN)

    expect(elsewhere).toEqual([])
    expect(ran()).toBe(1)
  })

  it('forgets keys past their retention, and keeps the ones inside it', async () => {
    const { api } = barn()
    const recent = queued('check the water heaters')
    expect((await send(api, recent))?.status).toBe(201)

    const stale = randomUUID()
    await forOrg(orgId()).run((db) =>
      db.insert(idempotencyKeys).values({
        key: stale,
        route: 'POST /ticks',
        fingerprint: 'whatever',
        status: 201,
        response: '{}',
        recordedAt: sqliteNowOffsetMs(-31 * 86_400_000),
      }),
    )

    const dropped = await forgetKeysPastRetention(orgId())

    expect(dropped).toBe(1)
    const left = await forOrg(orgId()).run((db) =>
      db.select({ key: idempotencyKeys.key }).from(idempotencyKeys),
    )
    expect(left).toEqual([{ key: recent.idempotencyKey }])
  })
})
