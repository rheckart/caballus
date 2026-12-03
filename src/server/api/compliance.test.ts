/**
 * Compliance is three Settings (#128, ADR 0031), through the API application's
 * own fetch entry: an Orientation, a Release and a minor's Consent required
 * only where the Organisation says so, a date of birth asked for by _Consent
 * required_ once no Orientation is carrying it, and a gate switched back on
 * flagging the people who now fail it rather than taking anybody off.
 *
 * Skipped, loudly, on a machine with no database.
 */
import { eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { orgs, volunteerAccounts, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { people, shiftList, shiftPatternList } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { addDays, today, weekdayOf } from '../time'
import { buildApi } from './app'

const PAPERLESS_FARM = '00000000-0000-0000-0000-000000000128'
const TIME_ZONE = 'America/New_York'

describe('Compliance is three Settings, through the API', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return PAPERLESS_FARM as OrgId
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

  async function get(api: ReturnType<typeof apiAs>, path: string) {
    const response = await api.fetch(new Request(url(path)))
    return { status: response.status, body: (await response.json()) as unknown }
  }

  async function post(
    api: ReturnType<typeof apiAs>,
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
    dataDir = createTestDataDir()
    servingRescue(PAPERLESS_FARM)
    await dataDir.provisionOrg(orgId(), {
      name: 'Paperless Farm',
      timeZone: TIME_ZONE,
      seedShiftTypes: true,
    })
  })

  afterEach(async () => {
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function asking(asked: { orientation: boolean; release: boolean; consent: boolean }) {
    await forOrg(orgId()).run((db) =>
      db
        .update(orgs)
        .set({
          orientationRequired: asked.orientation,
          releaseRequired: asked.release,
          consentRequired: asked.consent,
        })
        .where(eq(orgs.id, PAPERLESS_FARM)),
    )
  }

  function inHorizon(ahead: number): { day: DayString; weekday: string } {
    const at = addDays(today(TIME_ZONE), ahead, TIME_ZONE)
    return { day: at, weekday: weekdayOf(at, TIME_ZONE) }
  }

  /** A Worker created from a name and an address, and nothing else recorded. */
  async function newWorker(name: string, dateOfBirth: string | null = null): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(volunteers).values({
        id,
        name,
        email: `${name.toLowerCase()}-${newIdempotencyKey()}@farm.test`,
        dateOfBirth,
      }),
    )
    return id
  }

  /** Signed in once, which is all Cover asks of a Worker where no Orientation is required. */
  async function claimAccount(volunteerId: string): Promise<void> {
    await forOrg(orgId()).run((db) => db.insert(volunteerAccounts).values({ volunteerId }))
  }

  async function desk() {
    const id = await newWorker('Boss', '1970-01-01')
    return apiAs(id, ['roster', 'grants'])
  }

  async function aPatternAndAShift(api: ReturnType<typeof apiAs>) {
    const ahead = inHorizon(2)
    const pattern = await post(api, '/shift-patterns', {
      weekday: ahead.weekday,
      shiftType: 'feed_am',
      startTime: '07:00',
      targetHeadcount: 1,
    })
    expect(pattern.status).toBe(201)
    const shift = await post(api, '/shifts', {
      day: ahead.day,
      startTime: '09:00',
      targetHeadcount: 2,
      purpose: 'Dead animal call',
    })
    expect(shift.status).toBe(201)
    return { patternId: String(pattern.body.shiftPatternId), shiftId: String(shift.body.shiftId) }
  }

  async function personOf(api: ReturnType<typeof apiAs>, id: string) {
    const listed = people.parse((await get(api, '/volunteers')).body)
    return listed.people.find((person) => person.id === id)
  }

  it('lets a newly created Worker onto both doors and Cover with only an Account, where no Orientation is required', async () => {
    await asking({ orientation: false, release: false, consent: true })
    const api = await desk()
    const { patternId, shiftId } = await aPatternAndAShift(api)
    const mike = await newWorker('Mike', '1985-03-02')

    const person = await personOf(api, mike)
    expect(person).toMatchObject({ state: 'volunteer', rosterable: true, gaps: [] })

    const standing = await post(api, '/shift-patterns/roster', {
      shiftPatternId: patternId,
      volunteerId: mike,
      position: 'volunteer',
      applyToScheduled: false,
    })
    expect(standing.status).toBeLessThan(300)
    const dated = await post(api, '/shifts/roster', {
      shiftId,
      volunteerId: mike,
      position: 'volunteer',
    })
    expect(dated.status).toBe(201)

    // Cover needs an Account and nothing else.
    const hand = await newWorker('Hand', '1990-01-01')
    const before = await post(apiAs(hand, []), '/shifts/cover', { shiftId })
    expect(before).toEqual({ status: 409, body: { error: 'no_account' } })
    await claimAccount(hand)
    const covered = await post(apiAs(hand, []), '/shifts/cover', { shiftId })
    expect(covered.status).toBe(201)
  })

  it('refuses a Worker with no date of birth at both doors once Consent stands alone', async () => {
    await asking({ orientation: false, release: false, consent: true })
    const api = await desk()
    const { patternId, shiftId } = await aPatternAndAShift(api)
    const undated = await newWorker('Undated')
    const minor = await newWorker(
      'Minor',
      `${String(Number(today(TIME_ZONE).slice(0, 4)) - 15)}-01-01`,
    )

    expect(await personOf(api, undated)).toMatchObject({
      rosterable: false,
      gaps: ['no_date_of_birth'],
    })
    expect(await personOf(api, minor)).toMatchObject({ rosterable: false, gaps: ['no_consent'] })

    for (const volunteerId of [undated, minor]) {
      const standing = await post(api, '/shift-patterns/roster', {
        shiftPatternId: patternId,
        volunteerId,
        position: 'volunteer',
        applyToScheduled: false,
      })
      expect(standing).toEqual({ status: 409, body: { error: 'not_rosterable' } })
      const dated = await post(api, '/shifts/roster', {
        shiftId,
        volunteerId,
        position: 'volunteer',
      })
      expect(dated).toEqual({ status: 409, body: { error: 'not_rosterable' } })
    }
  })

  it('flags everybody without a release when Release required comes back on, and removes nobody', async () => {
    await asking({ orientation: false, release: false, consent: false })
    const api = await desk()
    const { patternId, shiftId } = await aPatternAndAShift(api)
    const mike = await newWorker('Mike', '1985-03-02')
    await post(api, '/shift-patterns/roster', {
      shiftPatternId: patternId,
      volunteerId: mike,
      position: 'volunteer',
      applyToScheduled: false,
    })
    await post(api, '/shifts/roster', { shiftId, volunteerId: mike, position: 'volunteer' })

    const armed = await post(api, '/organisation/settings', {
      setting: 'release_required',
      on: true,
      reason: 'The insurer asked for signed releases.',
    })
    expect(armed.status).toBe(200)

    expect(await personOf(api, mike)).toMatchObject({
      rosterable: false,
      gaps: ['no_current_release'],
    })
    const patterns = shiftPatternList.parse((await get(api, '/shift-patterns')).body)
    const standing = patterns.patterns
      .find((pattern) => pattern.id === patternId)
      ?.roster.find((row) => row.volunteerId === mike)
    expect(standing).toMatchObject({ gaps: ['no_current_release'] })
    const schedule = shiftList.parse((await get(api, '/shifts')).body)
    const row = schedule.shifts
      .find((shift) => shift.id === shiftId)
      ?.roster.find((entry) => entry.volunteerId === mike)
    expect(row).toMatchObject({ endedAs: null, gaps: ['no_current_release'] })
  })
})
