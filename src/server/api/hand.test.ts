/**
 * An Item added by hand to one dated Shift, with a note (#137, ADR 0031),
 * through the API application's own fetch entry: two of one Task on one
 * Shift, ticked independently, untouched by a later materialization run, and
 * refused without `roster` or `horse_care` and on a closed Shift.
 *
 * Skipped, loudly, on a machine with no database.
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { closeDb, type OrgId } from '../../db/for-org'
import { postgresIdempotency } from '../../db/idempotency'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { shiftChecklist, shiftList } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { anonymousContext } from '../request-context'
import { today, weekdayOf } from '../time'
import { buildApi } from './app'
import { servingRescue } from '../../test/rescue'
import { seedRescueShiftTypes } from '../../test/shift-types'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const HAND_BARN = '00000000-0000-0000-0000-000000000137'
const TIME_ZONE = 'America/New_York'

describe.skipIf(!reachable)('An Item added by hand, through the API', () => {
  const owner = postgres(ownerUrl, { max: 1 })

  function orgId(): OrgId {
    return servingRescue(HAND_BARN)
  }

  function apiAs(volunteerId: string, scopes: readonly DomainScope[]) {
    return buildApi({
      idempotency: postgresIdempotency(),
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
    orgId()
    await wipe()
    await owner`
      insert into orgs (id, name, time_zone)
      values (${HAND_BARN}, 'Hand Barn', ${TIME_ZONE})
    `
    await seedRescueShiftTypes(owner, HAND_BARN)
  })

  afterEach(async () => {
    await wipe({ keepOrg: true })
  })

  afterAll(async () => {
    await wipe()
    await owner.end()
    await closeDb()
  })

  async function wipe({ keepOrg = false }: { keepOrg?: boolean } = {}): Promise<void> {
    await owner`delete from shift_notes where org_id = ${HAND_BARN}`
    await owner`delete from escalation_comments where org_id = ${HAND_BARN}`
    await owner`delete from escalations where org_id = ${HAND_BARN}`
    await owner`delete from observations where org_id = ${HAND_BARN}`
    await owner`delete from attendance where org_id = ${HAND_BARN}`
    await owner`delete from item_outcomes where org_id = ${HAND_BARN}`
    await owner`delete from items where org_id = ${HAND_BARN}`
    await owner`delete from task_assignments where org_id = ${HAND_BARN}`
    await owner`delete from tasks where org_id = ${HAND_BARN}`
    await owner`delete from feed_schedule_lines where org_id = ${HAND_BARN}`
    await owner`delete from feed_schedule_versions where org_id = ${HAND_BARN}`
    await owner`delete from products where org_id = ${HAND_BARN}`
    await owner`delete from medication_authority where org_id = ${HAND_BARN}`
    await owner`delete from audit_entries where org_id = ${HAND_BARN}`
    await owner`delete from shift_roster where org_id = ${HAND_BARN}`
    await owner`delete from shifts where org_id = ${HAND_BARN}`
    await owner`delete from shift_pattern_roster where org_id = ${HAND_BARN}`
    await owner`delete from shift_patterns where org_id = ${HAND_BARN}`
    await owner`delete from horses where org_id = ${HAND_BARN}`
    await owner`delete from release_signatures where org_id = ${HAND_BARN}`
    await owner`delete from release_versions where org_id = ${HAND_BARN}`
    await owner`delete from idempotency_keys where org_id = ${HAND_BARN}`
    await owner`delete from volunteers where org_id = ${HAND_BARN}`
    if (!keepOrg) {
      await owner`delete from shift_types where org_id = ${HAND_BARN}`
      await owner`delete from orgs where id = ${HAND_BARN}`
    }
  }

  function day(): DayString {
    return today(TIME_ZONE)
  }

  let versionId: string | null = null

  async function releaseVersion(): Promise<string> {
    if (versionId !== null) {
      const rows = await owner`
        select id from release_versions where id = ${versionId} and org_id = ${HAND_BARN}
      `
      if (rows.length > 0) return versionId
    }
    const [row] = await owner`
      insert into release_versions (id, org_id, label, valid_from, obsoletes_prior, published_by)
      values (gen_random_uuid(), ${HAND_BARN}, 'The 2026 text', '2020-01-01', false, null)
      returning id
    `
    versionId = String(row?.id)
    return versionId
  }

  /** Fully rosterable — the gates #34 stands at both doors this file uses. */
  async function volunteer(name: string): Promise<string> {
    const [row] = await owner`
      insert into volunteers (id, org_id, name, email, date_of_birth, oriented_on)
      values (gen_random_uuid(), ${HAND_BARN}, ${name},
              ${`${name.toLowerCase().replace(/\s/g, '-')}-${newIdempotencyKey()}@barn.test`},
              '1980-05-04', ${day()})
      returning id
    `
    const volunteerId = String(row?.id)
    const releaseVersionId = await releaseVersion()
    await owner`
      insert into release_signatures
        (id, org_id, volunteer_id, release_version_id, signed_on, by_parent, recorded_by)
      values (gen_random_uuid(), ${HAND_BARN}, ${volunteerId}, ${releaseVersionId}, ${day()}, false,
              ${volunteerId})
    `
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
    await owner`update shifts set closed_at = now() where id = ${shiftId}`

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
    await owner`update orgs set uses_board = false, uses_medication_authority = false,
      uses_horse_records = false where id = ${HAND_BARN}`
    try {
      const refused = await post(await coordinator(), '/items/hand', {
        shiftId,
        taskId: task.body.taskId as string,
        subjectId: newIdempotencyKey(),
      })

      expect(refused.status).toBe(403)
      expect(refused.body.error).toBe('feature_not_used')
    } finally {
      await owner`update orgs set uses_board = true, uses_medication_authority = true,
        uses_horse_records = true where id = ${HAND_BARN}`
    }
  })

  it('refuses a Pop-up, which writes its own list', async () => {
    const [popUp] = await owner`
      insert into shifts (id, org_id, day, shift_type, start_time, target_headcount, staffing_mode, purpose)
      values (gen_random_uuid(), ${HAND_BARN}, ${day()}, null, '14:00', 2, 'sign_up', 'Hose down')
      returning id
    `

    const refused = await post(await coordinator(), '/items/hand', {
      shiftId: String(popUp?.id),
      taskId: await darTask(),
    })

    expect(refused).toEqual({ status: 409, body: { error: 'pop_up_authors_its_own' } })
  })
})
