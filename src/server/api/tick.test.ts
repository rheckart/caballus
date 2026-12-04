/**
 * Ticking an Item Done, through the API application's own fetch entry (#32's
 * testing decisions, #42): the round trip against real Postgres that a queue
 * test at the typed-client seam cannot stand in for — the roster join, the
 * Medication Authority gate, credit to the actor, and the tenancy guarantee
 * on the new table (ADR 0005, ADR 0013).
 *
 * Skipped, loudly, on a machine with no database — see `shifts.test.ts`.
 */
import { eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { forOrg, OrgDatabaseNotProvisionedError, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import {
  itemOutcomes,
  items,
  orgs,
  releaseSignatures,
  releaseVersions,
  shifts,
  volunteers,
} from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { shiftChecklist, shiftList } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { today, weekdayOf } from '../time'
import { buildApi } from './app'

const FIELD_BARN = '00000000-0000-0000-0000-0000000000c1'
const TIME_ZONE = 'America/New_York'

describe('Ticking an Item, through the API', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return servingRescue(FIELD_BARN)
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
      name: 'Field Barn Horse Rescue',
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
    return forOrg(orgId()).run(async (db) => {
      if (versionId !== null) {
        const rows = await db
          .select({ id: releaseVersions.id })
          .from(releaseVersions)
          .where(eq(releaseVersions.id, versionId))
        if (rows.length > 0) return versionId
      }
      const id = uuidv7()
      await db.insert(releaseVersions).values({
        id,
        label: 'The 2026 text',
        validFrom: '2020-01-01',
        obsoletesPrior: false,
        publishedBy: null,
      })
      versionId = id
      return id
    })
  }

  /** Fully rosterable — the gates #34 stands at both doors this file uses. */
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

  async function rosterOnto(shiftId: string, volunteerId: string): Promise<void> {
    const desk = await coordinator()
    const placed = await post(desk, '/shifts/roster', {
      shiftId,
      volunteerId,
      position: 'volunteer',
    })
    expect(placed.status).toBe(201)
  }

  /** One rescue-wide Task, so an Item exists to tick without a Feed Schedule's Products in play. */
  async function sweepTask(): Promise<string> {
    const desk = await horseCareHolder()
    const created = await post(desk, '/tasks', {
      subjectKind: 'rescue',
      priority: 'essential',
      period: 'day',
      requiresMedicationAuthority: false,
      closing: false,
      instructionText: 'Sweep the barn.',
    })
    return created.body.taskId as string
  }

  async function materialize(): Promise<void> {
    const desk = await horseCareHolder()
    const materialized = await post(desk, '/items/materialization')
    expect(materialized.status).toBe(200)
  }

  async function sweepItemId(shiftId: string): Promise<string> {
    const checklist = shiftChecklist.parse(
      (await get(await coordinator(), `/shifts/${shiftId}`)).body,
    )
    const item = checklist.items.find((each) => each.subjectKind === 'rescue')
    if (item === undefined) throw new Error('The rescue-wide sweep Item did not materialize.')
    return item.id
  }

  it('lets a Worker with only a mobile number be rostered and tick (#134)', async () => {
    const shiftId = await todaysShift()
    await sweepTask()
    await materialize()
    // Signing in by text is `src/server/api/me.test.ts`'s; this is the rest of
    // the acceptance — the same Worker, with no address at all, on a Shift.
    const mike = uuidv7()
    const releaseVersionId = await releaseVersion()
    await forOrg(orgId()).run(async (db) => {
      await db.insert(volunteers).values({
        id: mike,
        name: 'Mike Farmhand',
        email: null,
        mobile: '+14105550177',
        dateOfBirth: '1980-05-04',
        orientedOn: day(),
      })
      await db.insert(releaseSignatures).values({
        id: uuidv7(),
        volunteerId: mike,
        releaseVersionId,
        signedOn: day(),
        byParent: false,
        recordedBy: mike,
      })
    })
    await rosterOnto(shiftId, mike)

    const ticked = await post(apiAs(mike, []), '/items/done', {
      shiftId,
      itemId: await sweepItemId(shiftId),
    })

    expect(ticked.status).toBe(201)
  })

  it('ticks an Item Done, credited to the actor who ticked it', async () => {
    const shiftId = await todaysShift()
    await sweepTask()
    await materialize()
    const beth = await volunteer('Beth Ann')
    await rosterOnto(shiftId, beth)
    const itemId = await sweepItemId(shiftId)

    const ticked = await post(apiAs(beth, []), '/items/done', { shiftId, itemId })
    expect(ticked.status).toBe(201)
    expect(typeof ticked.body.itemOutcomeId).toBe('string')

    const checklist = shiftChecklist.parse(
      (await get(await coordinator(), `/shifts/${shiftId}`)).body,
    )
    const item = checklist.items.find((each) => each.id === itemId)
    expect(item).toMatchObject({ done: true, doneByName: 'Beth Ann' })
    expect(item?.doneAt).not.toBeNull()
  })

  it('records exactly one outcome for a repeated key, and lets a second real tap append a second claim', async () => {
    const shiftId = await todaysShift()
    await sweepTask()
    await materialize()
    const beth = await volunteer('Beth Ann')
    await rosterOnto(shiftId, beth)
    const itemId = await sweepItemId(shiftId)
    const api = apiAs(beth, [])
    const key = newIdempotencyKey()

    const first = await post(api, '/items/done', { shiftId, itemId }, key)
    const replayed = await post(api, '/items/done', { shiftId, itemId }, key)
    expect(first.status).toBe(201)
    expect(replayed.status).toBe(201)
    expect(replayed.body.itemOutcomeId).toBe(first.body.itemOutcomeId)

    const counted = await forOrg(orgId()).run((db) =>
      db.select({ id: itemOutcomes.id }).from(itemOutcomes).where(eq(itemOutcomes.itemId, itemId)),
    )
    expect(counted).toHaveLength(1)

    // A second real tap — its own key — appends rather than being blocked:
    // ADR 0013 gives ticking no authorship axis to police re-ticking with.
    const second = await post(api, '/items/done', { shiftId, itemId })
    expect(second.status).toBe(201)
    expect(second.body.itemOutcomeId).not.toBe(first.body.itemOutcomeId)
  })

  it('refuses a Volunteer who is not rostered on the Shift named', async () => {
    const shiftId = await todaysShift()
    await sweepTask()
    await materialize()
    const itemId = await sweepItemId(shiftId)
    const stranger = await volunteer('Stranger Sam')

    const refused = await post(apiAs(stranger, []), '/items/done', { shiftId, itemId })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toBe('not_rostered')
  })

  it('refuses a Medicate Item to a Volunteer with no Medication Authority, and takes a holder’s tick', async () => {
    const shiftId = await todaysShift()
    const desk = await horseCareHolder()
    const horseId = (await post(desk, '/horses', { name: 'Dawson' })).body.horseId as string
    const bute = (
      await post(desk, '/products', { name: 'Bute', kind: 'medication', prescription: false })
    ).body.productId as string
    await post(desk, '/feed-schedules', {
      horseId,
      shiftType: 'feed_am',
      validFrom: '2020-01-01',
      lines: [{ productId: bute, amount: '1 g', route: 'oral_syringe' }],
    })
    await materialize()

    const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
    const medicateItem = checklist.items.find((each) => each.kind === 'medicate')
    if (medicateItem === undefined) throw new Error('The Medicate Item did not materialize.')

    const unqualified = await volunteer('Unqualified Uma')
    await rosterOnto(shiftId, unqualified)
    const refused = await post(apiAs(unqualified, []), '/items/done', {
      shiftId,
      itemId: medicateItem.id,
    })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toBe('medication_authority_required')

    const qualified = await volunteer('Qualified Quinn')
    await rosterOnto(shiftId, qualified)
    // Medication Authority is `horse_care`'s to grant (ADR 0010).
    const grantor = await horseCareHolder()
    const granted = await post(grantor, '/volunteers/medication-authority', {
      volunteerId: qualified,
      granted: true,
    })
    expect(granted.status).toBe(204)

    const ticked = await post(apiAs(qualified, []), '/items/done', {
      shiftId,
      itemId: medicateItem.id,
    })
    expect(ticked.status).toBe(201)
  })

  it('lets anybody rostered tick a Medicate Item where the Organisation does not use Medication Authority (ADR 0031)', async () => {
    const shiftId = await todaysShift()
    const desk = await horseCareHolder()
    const horseId = (await post(desk, '/horses', { name: 'Dawson' })).body.horseId as string
    const bute = (
      await post(desk, '/products', { name: 'Bute', kind: 'medication', prescription: false })
    ).body.productId as string
    await post(desk, '/feed-schedules', {
      horseId,
      shiftType: 'feed_am',
      validFrom: '2020-01-01',
      lines: [{ productId: bute, amount: '1 g', route: 'oral_syringe' }],
    })
    await forOrg(orgId()).run((db) =>
      db.update(orgs).set({ usesMedicationAuthority: false }).where(eq(orgs.id, FIELD_BARN)),
    )
    await materialize()

    // The dose is still its own Item, still asking for the qualification where
    // an Organisation asks for it — this one does not.
    const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
    const medicateItem = checklist.items.find((each) => each.kind === 'medicate')
    if (medicateItem === undefined) throw new Error('The Medicate Item did not materialize.')
    expect(medicateItem.requiresMedicationAuthority).toBe(true)

    const unqualified = await volunteer('Unqualified Uma')
    await rosterOnto(shiftId, unqualified)
    const ticked = await post(apiAs(unqualified, []), '/items/done', {
      shiftId,
      itemId: medicateItem.id,
    })
    expect(ticked.status).toBe(201)
  })

  it('lets a per-Day Item be ticked from either Shift that shares its day', async () => {
    const morning = await todaysShift()

    const desk = await coordinator()
    const afternoon = await post(desk, '/shift-patterns', {
      weekday: weekdayOf(day(), TIME_ZONE),
      shiftType: 'feed_pm',
      startTime: '17:00',
      targetHeadcount: 2,
    })
    expect(afternoon.status).toBe(201)
    await post(desk, '/shifts/generation')
    const listed = shiftList.parse((await get(desk, '/shifts')).body)
    const eveningId = listed.shifts.find(
      (shift) => shift.day === day() && shift.shiftType === 'feed_pm',
    )?.id
    if (eveningId === undefined) throw new Error('The PM Shift did not generate.')

    await sweepTask()
    await materialize()

    const beth = await volunteer('Beth Ann')
    // Rostered on the evening Shift only — the sweep Item belongs to the day.
    await rosterOnto(eveningId, beth)
    const itemId = await sweepItemId(morning)

    const ticked = await post(apiAs(beth, []), '/items/done', { shiftId: eveningId, itemId })
    expect(ticked.status).toBe(201)
  })

  it('refuses an Item that belongs to a different Shift entirely', async () => {
    const shiftId = await todaysShift()
    const stray = crypto.randomUUID()

    const refused = await post(apiAs(await volunteer('Beth Ann'), []), '/items/done', {
      shiftId,
      itemId: stray,
    })
    expect(refused.status).toBe(404)
    expect(refused.body.error).toBe('item_not_found')
  })

  describe('the tenancy guarantee', () => {
    it('fails closed when another organisation database is not provisioned', async () => {
      const unprovisioned = '00000000-0000-0000-0000-0000000000c9' as OrgId
      await expect(
        forOrg(unprovisioned).run((db) => db.select().from(itemOutcomes)),
      ).rejects.toBeInstanceOf(OrgDatabaseNotProvisionedError)
    })

    it('sees no claim from another organisation', async () => {
      const shiftId = await todaysShift()
      await sweepTask()
      await materialize()
      const itemId = await sweepItemId(shiftId)

      const elsewhere = '00000000-0000-0000-0000-0000000000c2' as OrgId
      await dataDir.provisionOrg(elsewhere, {
        name: 'Somebody Else',
        timeZone: 'America/Chicago',
        seedShiftTypes: true,
      })
      try {
        const otherVolunteer = uuidv7()
        await forOrg(elsewhere).run(async (db) => {
          await db.insert(volunteers).values({
            id: otherVolunteer,
            name: 'Other Person',
            email: `other-${newIdempotencyKey()}@barn.test`,
          })
          await db.insert(shifts).values({
            id: shiftId,
            day: day(),
            shiftType: 'feed_am',
            startTime: '06:30',
            targetHeadcount: 3,
            staffingMode: 'standing_roster',
          })
          await db.insert(items).values({
            id: itemId,
            day: day(),
            shiftId,
            kind: 'task',
            subjectKind: 'general',
            priority: 'routine',
            instructionText: 'Sweep',
            materializationKey: `elsewhere:${itemId}`,
          })
          await db.insert(itemOutcomes).values({
            id: uuidv7(),
            itemId,
            shiftId,
            outcome: 'done',
            claimedBy: otherVolunteer,
          })
        })

        const checklist = shiftChecklist.parse(
          (await get(await coordinator(), `/shifts/${shiftId}`)).body,
        )
        const item = checklist.items.find((each) => each.id === itemId)
        expect(item?.done).toBe(false)
      } finally {
        await dataDir.wipeOrg(elsewhere)
      }
    })
  })
})
