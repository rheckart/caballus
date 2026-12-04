/**
 * An Item added by hand to one dated Shift, with a note (#137, ADR 0031),
 * through the API application's own fetch entry: two of one Task on one
 * Shift, ticked independently, untouched by a later materialization run, and
 * refused without `roster` or `horse_care` and on a closed Shift.
 *
 * Skipped, loudly, on a machine with no database.
 */
import { eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { orgs, releaseSignatures, releaseVersions, shifts, volunteers } from '../../db/schema'
import { sqliteNow } from '../../db/sqlite-time'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { shiftChecklist, shiftList } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { today, weekdayOf } from '../time'
import { buildApi } from './app'

const HAND_BARN = '00000000-0000-0000-0000-000000000137'
const TIME_ZONE = 'America/New_York'

describe('An Item added by hand, through the API', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return servingRescue(HAND_BARN)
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

  function url(path: string): string {
    return `http://barn.invalid${API_BASE}${path}`
  }

  async function get(
    api: ReturnType<typeof apiAs>,
    path: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await api.fetch(new Request(url(path)))
    return { status: response.status, body: (await bodyOf(response)) as Record<string, unknown> }
  }

  async function post(
    api: ReturnType<typeof apiAs>,
    path: string,
    payload: Record<string, unknown> = {},
    idempotencyKey?: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await api.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: idempotencyKey ?? newIdempotencyKey() }),
      }),
    )
    return { status: response.status, body: (await bodyOf(response)) as Record<string, unknown> }
  }

  async function bodyOf(response: Response): Promise<unknown> {
    const text = await response.text()
    if (text === '') return {}
    return JSON.parse(text) as unknown
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Hand Barn',
      timeZone: TIME_ZONE,
      seedShiftTypes: true,
    })
  })

  afterEach(async () => {
    versionId = null
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  function day(): DayString {
    return today(TIME_ZONE)
  }

  let versionId: string | null = null

  async function releaseVersion(): Promise<string> {
    if (versionId !== null) {
      const rows = await forOrg(orgId()).run((db) =>
        db
          .select({ id: releaseVersions.id })
          .from(releaseVersions)
          .where(eq(releaseVersions.id, versionId ?? '')),
      )
      if (rows.length > 0) return versionId
    }
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(releaseVersions).values({
        id,
        label: 'The 2026 text',
        validFrom: '2020-01-01',
        obsoletesPrior: false,
        publishedBy: null,
      }),
    )
    versionId = id
    return id
  }

  async function volunteer(name: string): Promise<string> {
    const volunteerId = uuidv7()
    const releaseVersionId = await releaseVersion()
    await forOrg(orgId()).run(async (db) => {
      await db.insert(volunteers).values({
        id: volunteerId,
        name,
        email: `${name.toLowerCase().replace(/\s/g, '-')}-${newIdempotencyKey()}@barn.test`,
        dateOfBirth: '1980-05-04',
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

  async function coordinator() {
    const id = await volunteer('Coordinator Cate')
    return apiAs(id, ['roster'])
  }

  async function horseCareHolder() {
    const id = await volunteer('Priya Chandra')
    return apiAs(id, ['horse_care'])
  }

  /** A Shift today, generated from a Pattern, with nobody rostered on it yet. */
  async function todaysShift(): Promise<string> {
    const desk = await coordinator()
    const created = await post(desk, '/shift-patterns', {
      weekday: weekdayOf(day(), TIME_ZONE),
      shiftType: 'feed_am',
      startTime: '06:30',
      targetHeadcount: 3,
    })
    expect(created.status).toBe(201)
    await post(desk, '/shifts/generation')
    const listed = shiftList.parse((await get(desk, '/shifts')).body)
    const shiftId = listed.shifts.find((shift) => shift.day === day())?.id
    expect(shiftId).toBeDefined()
    return shiftId ?? ''
  }

  async function rosterOnto(
    shiftId: string,
    volunteerId: string,
    position: 'lead' | 'volunteer' = 'volunteer',
  ): Promise<void> {
    const desk = await coordinator()
    const placed = await post(desk, '/shifts/roster', { shiftId, volunteerId, position })
    expect(placed.status).toBe(201)
  }

  /** One Discretionary rescue-wide Task with a tolerance of two, so Drop and overdue are both reachable. */
  async function materialize(): Promise<void> {
    const desk = await horseCareHolder()
    const materialized = await post(desk, '/items/materialization')
    expect(materialized.status).toBe(200)
  }

  async function darTask(): Promise<string> {
    const desk = await horseCareHolder()
    const created = await post(desk, '/tasks', {
      subjectKind: 'rescue',
      priority: 'essential',
      period: 'shift',
      requiresMedicationAuthority: false,
      toleranceCount: 1,
      closing: false,
      instructionText: 'Local DAR.',
    })
    expect(created.status).toBe(201)
    return created.body.taskId as string
  }

  async function checklist(shiftId: string) {
    return shiftChecklist.parse((await get(await coordinator(), `/shifts/${shiftId}`)).body)
  }

  it('adds the same Task twice with different notes, and each is ticked on its own', async () => {
    const shiftId = await todaysShift()
    const taskId = await darTask()
    const desk = await coordinator()

    const first = await post(desk, '/items/hand', { shiftId, taskId, note: '14 Mill Lane' })
    const second = await post(desk, '/items/hand', { shiftId, taskId, note: 'Route 2 lay-by' })
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)

    const listed = (await checklist(shiftId)).items.filter((item) => item.note !== null)
    expect(listed.map((item) => item.note).sort()).toEqual(['14 Mill Lane', 'Route 2 lay-by'])
    expect(listed.every((item) => item.addedByName === 'Coordinator Cate')).toBe(true)

    const workerId = await volunteer('Mike Hand')
    await rosterOnto(shiftId, workerId)
    const ticked = await post(apiAs(workerId, []), '/items/done', {
      shiftId,
      itemId: first.body.itemId,
    })
    expect(ticked.status).toBe(201)

    const after = await checklist(shiftId)
    const byNote = new Map(after.items.map((item) => [item.note, item.done]))
    expect(byNote.get('14 Mill Lane')).toBe(true)
    expect(byNote.get('Route 2 lay-by')).toBe(false)
  })

  it('is neither duplicated nor removed by a later materialization run', async () => {
    const shiftId = await todaysShift()
    const taskId = await darTask()
    const desk = await coordinator()
    await post(desk, '/items/hand', { shiftId, taskId, note: '14 Mill Lane' })

    await materialize()
    await materialize()

    const items = (await checklist(shiftId)).items.filter((item) => item.addedByName !== null)
    expect(items.map((item) => item.note)).toEqual(['14 Mill Lane'])
  })

  it('is refused to a Worker holding neither roster nor horse_care', async () => {
    const shiftId = await todaysShift()
    const taskId = await darTask()
    const workerId = await volunteer('Plain Worker')

    const refused = await post(apiAs(workerId, ['supplies']), '/items/hand', { shiftId, taskId })

    expect(refused.status).toBe(403)
  })

  it('is refused on a closed Shift', async () => {
    const shiftId = await todaysShift()
    const taskId = await darTask()
    await forOrg(orgId()).run((db) =>
      db.update(shifts).set({ closedAt: sqliteNow }).where(eq(shifts.id, shiftId)),
    )

    const refused = await post(await horseCareHolder(), '/items/hand', { shiftId, taskId })

    expect(refused).toEqual({ status: 409, body: { error: 'shift_already_closed' } })
  })

  it('refuses a subject the Task does not cover', async () => {
    const shiftId = await todaysShift()
    const taskId = await darTask()

    const refused = await post(await coordinator(), '/items/hand', {
      shiftId,
      taskId,
      subjectId: newIdempotencyKey(),
    })

    expect(refused).toEqual({ status: 409, body: { error: 'subject_kind_mismatch' } })
  })

  it('refuses a horse-subject Task while horse records are off (#132)', async () => {
    const shiftId = await todaysShift()
    const desk = await horseCareHolder()
    const task = await post(desk, '/tasks', {
      subjectKind: 'horse',
      priority: 'essential',
      period: 'shift',
      requiresMedicationAuthority: false,
      closing: false,
      instructionText: 'Pick hooves.',
    })
    await forOrg(orgId()).run((db) =>
      db
        .update(orgs)
        .set({ usesBoard: false, usesMedicationAuthority: false, usesHorseRecords: false })
        .where(eq(orgs.id, HAND_BARN)),
    )
    try {
      const refused = await post(await coordinator(), '/items/hand', {
        shiftId,
        taskId: task.body.taskId as string,
        subjectId: newIdempotencyKey(),
      })

      expect(refused.status).toBe(403)
      expect(refused.body.error).toBe('feature_not_used')
    } finally {
      await forOrg(orgId()).run((db) =>
        db
          .update(orgs)
          .set({ usesBoard: true, usesMedicationAuthority: true, usesHorseRecords: true })
          .where(eq(orgs.id, HAND_BARN)),
      )
    }
  })

  it('refuses a Pop-up, which writes its own list', async () => {
    const popUpId = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(shifts).values({
        id: popUpId,
        day: day(),
        shiftType: null,
        startTime: '14:00',
        targetHeadcount: 2,
        staffingMode: 'sign_up',
        purpose: 'Hose down',
      }),
    )

    const refused = await post(await coordinator(), '/items/hand', {
      shiftId: popUpId,
      taskId: await darTask(),
    })

    expect(refused).toEqual({ status: 409, body: { error: 'pop_up_authors_its_own' } })
  })
})
