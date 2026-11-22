/**
 * Each Organisation names its own Shift Types, through the API application's
 * own fetch entry (#135, ADR 0031): a farm with none creates _Job_, a Pattern
 * on it and its Shifts; a rename reaches every Shift already standing because
 * nothing copied the name; retiring is refused while a Pattern or a Feed
 * Schedule names the type; and another Organisation's type is refused in words.
 *
 * Skipped, loudly, on a machine with no database.
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { closeDb } from '../../db/for-org'
import { postgresIdempotency } from '../../db/idempotency'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import type { DomainScope } from '../../shared/domain-scopes'
import { refusalText } from '../../shared/refusals'
import { ApiError } from '../../shared/api-client'
import { anonymousContext } from '../request-context'
import { buildApi } from './app'
import { servingRescue } from '../../test/rescue'
import { seedRescueShiftTypes } from '../../test/shift-types'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const JOB_FARM = '00000000-0000-0000-0000-000000000135'
const OTHER_FARM = '00000000-0000-0000-0000-000000000136'

const EVERY_DAY = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

describe.skipIf(!reachable)('Shift Types an Organisation names, through the API', () => {
  const owner = postgres(ownerUrl, { max: 1 })

  function apiAs(volunteerId: string, scopes: readonly DomainScope[]) {
    return buildApi({
      idempotency: postgresIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: scopes },
      }),
    })
  }

  type Api = ReturnType<typeof apiAs>

  function url(path: string): string {
    return `http://barn.invalid${API_BASE}${path}`
  }

  async function get(api: Api, path: string) {
    const response = await api.fetch(new Request(url(path)))
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }

  async function post(
    api: Api,
    path: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await api.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: newIdempotencyKey() }),
      }),
    )
    const text = await response.text()
    return {
      status: response.status,
      body: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
    }
  }

  beforeAll(async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    servingRescue(JOB_FARM)
    await wipe()
    await owner`
      insert into orgs (id, name, time_zone)
      values (${JOB_FARM}, 'Job Farm', 'America/New_York')
    `
    await owner`
      insert into orgs (id, name, time_zone)
      values (${OTHER_FARM}, 'Somebody Else', 'America/Chicago')
    `
    await seedRescueShiftTypes(owner, OTHER_FARM)
  })

  afterEach(async () => {
    await wipe({ keepOrgs: true })
  })

  afterAll(async () => {
    await wipe()
    await owner.end()
    await closeDb()
    vi.restoreAllMocks()
  })

  async function wipe({ keepOrgs = false }: { keepOrgs?: boolean } = {}): Promise<void> {
    await owner`delete from audit_entries where org_id = ${JOB_FARM}`
    await owner`delete from shift_roster where org_id = ${JOB_FARM}`
    await owner`delete from shifts where org_id = ${JOB_FARM}`
    await owner`delete from shift_pattern_roster where org_id = ${JOB_FARM}`
    await owner`delete from shift_patterns where org_id = ${JOB_FARM}`
    await owner`delete from feed_schedule_lines where org_id = ${JOB_FARM}`
    await owner`delete from feed_schedule_versions where org_id = ${JOB_FARM}`
    await owner`delete from horses where org_id = ${JOB_FARM}`
    await owner`delete from products where org_id = ${JOB_FARM}`
    await owner`delete from idempotency_keys where org_id = ${JOB_FARM}`
    await owner`delete from shift_types where org_id = ${JOB_FARM}`
    await owner`delete from volunteers where org_id = ${JOB_FARM}`
    if (!keepOrgs) {
      await owner`delete from shift_types where org_id = ${OTHER_FARM}`
      await owner`delete from orgs where id in (${JOB_FARM}, ${OTHER_FARM})`
    }
  }

  async function officer(scopes: readonly DomainScope[] = ['roster', 'horse_care']): Promise<Api> {
    const [row] = await owner`
      insert into volunteers (id, org_id, name, email)
      values (gen_random_uuid(), ${JOB_FARM}, 'Mike', ${`mike-${newIdempotencyKey()}@farm.test`})
      returning id
    `
    return apiAs(String(row?.id), scopes)
  }

  async function job(api: Api): Promise<string> {
    const created = await post(api, '/shift-types', { name: 'Job' })
    expect(created.status).toBe(201)
    return created.body.shiftTypeId as string
  }

  it('starts an Organisation nobody seeded with no Shift Types at all', async () => {
    const api = await officer()

    expect((await get(api, '/shift-types')).body).toEqual({ shiftTypes: [] })
  })

  it('creates a type called Job, a Pattern on it, and generates its Shifts', async () => {
    const api = await officer()
    const id = await job(api)

    const patterns = await post(api, '/shift-patterns/batch', {
      shiftType: id,
      weekdays: EVERY_DAY,
      startTime: '07:00',
      targetHeadcount: 1,
    })
    expect(patterns.status).toBe(201)
    const generated = await post(api, '/shifts/generation', {})
    expect(generated.status).toBe(201)
    expect(generated.body.created).toBeGreaterThan(0)

    const schedule = await get(api, '/shifts')
    const shifts = schedule.body.shifts as { shiftType: string }[]
    expect(shifts.length).toBeGreaterThan(0)
    expect(shifts.every((shift) => shift.shiftType === id)).toBe(true)
    expect(schedule.body.shiftTypes).toEqual([{ id, name: 'Job', position: 1, retired: false }])
  })

  it('shows a rename on every Shift already standing, because nothing copied the name', async () => {
    const api = await officer()
    const id = await job(api)
    await post(api, '/shift-patterns/batch', {
      shiftType: id,
      weekdays: EVERY_DAY,
      startTime: '07:00',
      targetHeadcount: 1,
    })
    await post(api, '/shifts/generation', {})

    const renamed = await post(api, '/shift-types/edit', { shiftTypeId: id, name: 'Morning job' })

    expect(renamed.status).toBe(204)
    const schedule = await get(api, '/shifts')
    const shifts = schedule.body.shifts as { id: string; shiftType: string }[]
    expect(shifts.every((shift) => shift.shiftType === id)).toBe(true)
    expect(schedule.body.shiftTypes).toEqual([
      { id, name: 'Morning job', position: 1, retired: false },
    ])
    const opened = await get(api, `/shifts/${shifts[0]?.id ?? ''}`)
    expect(opened.body.shiftTypes).toEqual([
      { id, name: 'Morning job', position: 1, retired: false },
    ])
    const [entry] = await owner`
      select entity, field, before, after from audit_entries
      where org_id = ${JOB_FARM} and field = 'name' and before is not null
    `
    expect(entry).toEqual({
      entity: 'shift_type',
      field: 'name',
      before: 'Job',
      after: 'Morning job',
    })
  })

  it('refuses retiring a type a live Pattern names, and says which', async () => {
    const api = await officer()
    const id = await job(api)
    await post(api, '/shift-patterns', {
      weekday: 'tuesday',
      shiftType: id,
      startTime: '07:00',
      targetHeadcount: 1,
    })

    const refused = await post(api, '/shift-types/retirement', { shiftTypeId: id })

    expect(refused).toEqual({
      status: 409,
      body: { error: 'shift_type_in_use', patterns: ['Tuesday Job'], horses: [] },
    })
    expect(refusalText(new ApiError(409, refused.body))).toBe(
      'Still in use by Tuesday Job. Move those to another Shift type first.',
    )
  })

  it("refuses retiring a type a horse's current Feed Schedule names, and says whose", async () => {
    const api = await officer()
    const id = await job(api)
    const product = await post(api, '/products', { name: 'Hay', kind: 'feed', prescription: false })
    const horse = await post(api, '/horses', { name: 'Dawson' })
    const fed = await post(api, '/feed-schedules', {
      horseId: horse.body.horseId,
      shiftType: id,
      validFrom: '2026-01-01',
      lines: [{ productId: product.body.productId, amount: '1 flake', route: 'in_feed' }],
    })
    expect(fed.status).toBe(201)

    const refused = await post(api, '/shift-types/retirement', { shiftTypeId: id })

    expect(refused.body).toEqual({ error: 'shift_type_in_use', patterns: [], horses: ['Dawson'] })
  })

  it('retires a type nothing names, keeps it listed, and names it on nothing new', async () => {
    const api = await officer()
    const id = await job(api)

    expect((await post(api, '/shift-types/retirement', { shiftTypeId: id })).status).toBe(204)

    expect((await get(api, '/shift-types')).body.shiftTypes).toEqual([
      { id, name: 'Job', position: 1, retired: true },
    ])
    const refused = await post(api, '/shift-patterns', {
      weekday: 'monday',
      shiftType: id,
      startTime: '07:00',
      targetHeadcount: 1,
    })
    expect(refused).toEqual({ status: 409, body: { error: 'shift_type_retired' } })
  })

  it("refuses another Organisation's type in words", async () => {
    const api = await officer()

    const refused = await post(api, '/shift-patterns', {
      weekday: 'monday',
      shiftType: 'feed_am',
      startTime: '07:00',
      targetHeadcount: 1,
    })

    // `feed_am` is a row — of the Organisation next door, which this one's
    // policy cannot see.
    expect(refused).toEqual({ status: 409, body: { error: 'shift_type_not_found' } })
    expect(refusalText(new ApiError(409, refused.body))).toBe(
      'That Shift type is not one this organisation has.',
    )
  })

  it('reorders, and only a roster holder names them', async () => {
    const api = await officer()
    const first = await job(api)
    const second = (await post(api, '/shift-types', { name: 'Evening check' })).body
      .shiftTypeId as string

    expect(
      (await post(api, '/shift-types/position', { shiftTypeId: second, position: 1 })).status,
    ).toBe(204)
    expect((await get(api, '/shift-types')).body.shiftTypes).toEqual([
      { id: second, name: 'Evening check', position: 1, retired: false },
      { id: first, name: 'Job', position: 2, retired: false },
    ])

    const hand = await officer(['horse_care'])
    expect((await post(hand, '/shift-types', { name: 'Nope' })).status).toBe(403)
  })
})
