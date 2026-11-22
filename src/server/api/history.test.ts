/**
 * History: past Shifts and their outcomes, through the API (#140).
 *
 * Skipped, loudly, on a machine with no database.
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { closeDb } from '../../db/for-org'
import { postgresIdempotency } from '../../db/idempotency'
import { API_BASE } from '../../shared/api-client'
import { history } from '../../shared/api-contract'
import { anonymousContext } from '../request-context'
import { addDays, today } from '../time'
import { buildApi } from './app'
import { servingRescue } from '../../test/rescue'
import { seedRescueShiftTypes } from '../../test/shift-types'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const HISTORY_FARM = '00000000-0000-0000-0000-000000000140'
const ZONE = 'America/New_York'

describe.skipIf(!reachable)('History, through the API', () => {
  const owner = postgres(ownerUrl, { max: 1 })

  function apiAs(volunteerId: string) {
    return buildApi({
      idempotency: postgresIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: [] },
      }),
    })
  }

  async function read(volunteerId: string, whose: string, through: string) {
    const response = await apiAs(volunteerId).fetch(
      new Request(`http://barn.invalid${API_BASE}/history/${whose}/${through}`),
    )
    return { status: response.status, body: (await response.json()) as unknown }
  }

  beforeAll(async () => {
    servingRescue(HISTORY_FARM)
    await wipe()
    await owner`
      insert into orgs (id, name, time_zone) values (${HISTORY_FARM}, 'History Farm', ${ZONE})
    `
    await seedRescueShiftTypes(owner, HISTORY_FARM)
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
    await owner`delete from item_outcomes where org_id = ${HISTORY_FARM}`
    await owner`delete from items where org_id = ${HISTORY_FARM}`
    await owner`delete from shift_roster where org_id = ${HISTORY_FARM}`
    await owner`delete from shifts where org_id = ${HISTORY_FARM}`
    await owner`delete from volunteers where org_id = ${HISTORY_FARM}`
    if (!keepOrg) {
      await owner`delete from shift_types where org_id = ${HISTORY_FARM}`
      await owner`delete from orgs where id = ${HISTORY_FARM}`
    }
  }

  async function worker(name: string): Promise<string> {
    const [row] = await owner`
      insert into volunteers (id, org_id, name, email)
      values (gen_random_uuid(), ${HISTORY_FARM}, ${name}, ${`${name.toLowerCase()}@farm.test`})
      returning id
    `
    return String(row?.id)
  }

  async function shift(day: string, closedBy: string | null = null): Promise<string> {
    const [row] = await owner`
      insert into shifts (id, org_id, day, shift_type, start_time, target_headcount, staffing_mode,
        closed_at, closed_by)
      values (gen_random_uuid(), ${HISTORY_FARM}, ${day}, 'feed_am', '07:00', 1, 'standing_roster',
        case when ${closedBy}::uuid is null then null else now() end, ${closedBy})
      returning id
    `
    return String(row?.id)
  }

  async function rostered(shiftId: string, volunteerId: string, endedKind: string | null = null) {
    await owner`
      insert into shift_roster (id, org_id, shift_id, volunteer_id, position, origin, ended_at, ended_kind)
      values (gen_random_uuid(), ${HISTORY_FARM}, ${shiftId}, ${volunteerId}, 'volunteer',
        'assigned', case when ${endedKind}::text is null then null else now() end, ${endedKind})
    `
  }

  async function item(shiftId: string, day: string, instruction: string): Promise<string> {
    const [row] = await owner`
      insert into items (id, org_id, day, shift_id, kind, subject_kind, priority, instruction_text,
        materialization_key)
      values (gen_random_uuid(), ${HISTORY_FARM}, ${day}, ${shiftId}, 'task', 'rescue', 'essential',
        ${instruction}, ${`test:${instruction}:${shiftId}`})
      returning id
    `
    return String(row?.id)
  }

  async function outcome(
    itemId: string,
    shiftId: string,
    by: string,
    what: string,
    late = false,
  ): Promise<void> {
    await owner`
      insert into item_outcomes (id, org_id, item_id, shift_id, outcome, claimed_by, late, reason)
      values (gen_random_uuid(), ${HISTORY_FARM}, ${itemId}, ${shiftId}, ${what}, ${by}, ${late},
        ${what === 'done' ? null : 'It rained.'})
    `
  }

  it("shows last week's Shifts with each Item's outcome and who recorded it", async () => {
    const mike = await worker('Mike')
    const boss = await worker('Boss')
    const now = today(ZONE)
    const tuesday = addDays(now, -3, ZONE)
    const shiftId = await shift(tuesday, mike)
    await rostered(shiftId, mike)
    const pigs = await item(shiftId, tuesday, 'Feed pigs')
    const trailers = await item(shiftId, tuesday, 'Charge dump trailers')
    await outcome(pigs, shiftId, mike, 'done')
    await outcome(trailers, shiftId, mike, 'not_done', true)
    // Today's open Shift is not history yet.
    await shift(now)

    const answered = await read(boss, 'all', 'latest')

    expect(answered.status).toBe(200)
    const page = history.parse(answered.body)
    expect(page.through).toBe(now)
    expect(page.older).toBeNull()
    expect(page.shifts).toHaveLength(1)
    const [past] = page.shifts
    expect(past).toMatchObject({ id: shiftId, day: tuesday, closedByName: 'Mike', yours: false })
    expect(
      past?.items.map((one) => [
        one.instructionText,
        one.outcome,
        one.outcomeByName,
        one.outcomeLate,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['Feed pigs', 'done', 'Mike', false],
        ['Charge dump trailers', 'not_done', 'Mike', true],
      ]),
    )
  })

  it('narrows to Shifts the viewer was rostered on, a Drop included and a removal not', async () => {
    const mike = await worker('Mike')
    const other = await worker('Other')
    const now = today(ZONE)
    const worked = await shift(addDays(now, -1, ZONE))
    const dropped = await shift(addDays(now, -2, ZONE))
    const removed = await shift(addDays(now, -3, ZONE))
    const elsewhere = await shift(addDays(now, -4, ZONE))
    await rostered(worked, mike)
    await rostered(dropped, mike, 'dropped')
    await rostered(removed, mike, 'removed')
    await rostered(elsewhere, other)

    const mine = history.parse((await read(mike, 'mine', 'latest')).body)
    const all = history.parse((await read(mike, 'all', 'latest')).body)

    expect(mine.shifts.map((one) => one.id)).toEqual([worked, dropped])
    expect(all.shifts.map((one) => one.id)).toEqual([worked, dropped, removed, elsewhere])
    expect(all.shifts.map((one) => one.yours)).toEqual([true, true, false, false])
  })

  it('pages a week at a time, and says where the next older page starts', async () => {
    const mike = await worker('Mike')
    const now = today(ZONE)
    const recent = await shift(addDays(now, -2, ZONE))
    const monthAgoDay = addDays(now, -30, ZONE)
    const monthAgo = await shift(monthAgoDay)

    const first = history.parse((await read(mike, 'all', 'latest')).body)
    expect(first.shifts.map((one) => one.id)).toEqual([recent])
    expect(first.older).toBe(monthAgoDay)

    const second = history.parse((await read(mike, 'all', first.older ?? '')).body)
    expect(second.shifts.map((one) => one.id)).toEqual([monthAgo])
    expect(second.older).toBeNull()
  })

  it('refuses a filter it does not know', async () => {
    const mike = await worker('Mike')

    expect((await read(mike, 'theirs', 'latest')).status).toBe(400)
    expect((await read(mike, 'all', 'yesterday')).status).toBe(400)
  })
})
