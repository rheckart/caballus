/**
 * History: past Shifts and their outcomes, through the API (#140).
 *
 * Skipped, loudly, on a machine with no database.
 */
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { itemOutcomes, items, shiftRoster, shifts, volunteers } from '../../db/schema'
import { sqliteNow } from '../../db/sqlite-time'
import { API_BASE } from '../../shared/api-client'
import { history } from '../../shared/api-contract'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { addDays, today } from '../time'
import { buildApi } from './app'

const HISTORY_FARM = '00000000-0000-0000-0000-000000000140'
const ZONE = 'America/New_York'

describe('History, through the API', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return HISTORY_FARM as OrgId
  }

  function apiAs(volunteerId: string) {
    return buildApi({
      idempotency: sqliteIdempotency(),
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
    dataDir = createTestDataDir()
    servingRescue(HISTORY_FARM)
    await dataDir.provisionOrg(orgId(), {
      name: 'History Farm',
      timeZone: ZONE,
      seedShiftTypes: true,
    })
  })

  afterEach(async () => {
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function worker(name: string): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(volunteers).values({
        id,
        name,
        email: `${name.toLowerCase()}@farm.test`,
      }),
    )
    return id
  }

  async function shift(day: string, closedBy: string | null = null): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(shifts).values({
        id,
        day,
        shiftType: 'feed_am',
        startTime: '07:00',
        targetHeadcount: 1,
        staffingMode: 'standing_roster',
        closedAt: closedBy === null ? null : sqliteNow,
        closedBy,
      }),
    )
    return id
  }

  async function rostered(shiftId: string, volunteerId: string, endedKind: string | null = null) {
    await forOrg(orgId()).run((db) =>
      db.insert(shiftRoster).values({
        id: uuidv7(),
        shiftId,
        volunteerId,
        position: 'volunteer',
        origin: 'assigned',
        endedAt: endedKind === null ? null : sqliteNow,
        endedKind,
      }),
    )
  }

  async function item(shiftId: string, day: string, instruction: string): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(items).values({
        id,
        day,
        shiftId,
        kind: 'task',
        subjectKind: 'rescue',
        priority: 'essential',
        instructionText: instruction,
        materializationKey: `test:${instruction}:${shiftId}`,
      }),
    )
    return id
  }

  async function outcome(
    itemId: string,
    shiftId: string,
    by: string,
    what: string,
    late = false,
  ): Promise<void> {
    await forOrg(orgId()).run((db) =>
      db.insert(itemOutcomes).values({
        id: uuidv7(),
        itemId,
        shiftId,
        outcome: what,
        claimedBy: by,
        late,
        reason: what === 'done' ? null : 'It rained.',
      }),
    )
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
