/**
 * Tasks, Task Assignments and Item materialization, through the API
 * application's own fetch entry — the same primary seam the rest of the
 * domain uses (#32's testing decisions, #41).
 *
 * What only a real request can settle is here: that materializing today
 * writes real Items, that a Feed Schedule splits into Feed and Medicate
 * Items across the wire, that Task Assignment's tri-state reads as three
 * states rather than two on `/task-assignments`, and — the claim the ticket
 * names — that **materializing twice creates nothing twice**. The pure
 * arithmetic of what materializes is not retested here:
 * `src/shared/materialization.test.ts` is the exhaustive table.
 *
 * Skipped, loudly, on a machine with no database: `docker compose up -d`,
 * then `psql -f scripts/provision-database.sql` and `npm run db:migrate`.
 */
import { and, eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { forOrg, OrgDatabaseNotProvisionedError, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { auditEntries, contacts, orgs, tasks, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { shiftChecklist, shiftList, taskAssignmentList, taskList } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { today, weekdayOf } from '../time'
import { buildApi } from './app'

const FIELD_BARN = '00000000-0000-0000-0000-0000000000ee'
const TIME_ZONE = 'America/New_York'

describe('Tasks, Task Assignments and Items, through the API', () => {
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
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await api.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: newIdempotencyKey() }),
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

  beforeEach(() => {
    orgId()
  })

  afterEach(async () => {
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  function day(): DayString {
    return today(TIME_ZONE)
  }

  async function seedVolunteer(name: string): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(volunteers).values({
        id,
        name,
        email: `${name}-${newIdempotencyKey()}@barn.test`,
      }),
    )
    return id
  }

  /** Whoever edits the catalogue: every write here is behind `horse_care`. */
  async function holder() {
    const id = await seedVolunteer('Priya Chandra')
    return apiAs(id, ['horse_care'])
  }

  async function reader() {
    const id = await seedVolunteer('Reader Volunteer')
    return apiAs(id, [])
  }

  async function seedHorse(api: ReturnType<typeof apiAs>, name: string): Promise<string> {
    const created = await post(api, '/horses', { name })
    return created.body.horseId as string
  }

  async function seedSpace(api: ReturnType<typeof apiAs>, name: string): Promise<string> {
    const created = await post(api, '/spaces', { kind: 'pasture', name })
    return created.body.spaceId as string
  }

  async function seedProduct(
    api: ReturnType<typeof apiAs>,
    name: string,
    kind: 'feed' | 'medication',
  ): Promise<string> {
    const created = await post(api, '/products', { name, kind, prescription: false })
    return created.body.productId as string
  }

  /** A Shift on today, generated from a Pattern whose weekday is today's — materialization's whole subject. */
  async function todaysShift(): Promise<string> {
    const roster = apiAs(await seedVolunteer('The Coordinator'), ['roster'])
    const created = await post(roster, '/shift-patterns', {
      weekday: weekdayOf(day(), TIME_ZONE),
      shiftType: 'feed_am',
      startTime: '06:30',
      targetHeadcount: 3,
    })
    expect(created.status).toBe(201)
    const generated = await post(roster, '/shifts/generation')
    expect(generated.status).toBe(201)

    const listed = shiftList.parse((await get(roster, '/shifts')).body)
    const shift = listed.shifts.find((each) => each.day === day())
    if (shift === undefined) throw new Error('Generation did not make today’s Shift.')
    return shift.id
  }

  describe('Tasks', () => {
    it('creates a Task with exactly the fields the rescue may choose among', async () => {
      const created = await post(await holder(), '/tasks', {
        subjectKind: 'space',
        priority: 'essential',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText: 'Muck the stalls.',
      })
      expect(created.status).toBe(201)

      const listed = taskList.parse((await get(await reader(), '/tasks')).body)
      expect(listed.tasks).toEqual([
        expect.objectContaining({ subjectKind: 'space', period: 'day', priority: 'essential' }),
      ])
    })

    it('refuses to create a Task without horse_care', async () => {
      const created = await post(await reader(), '/tasks', {
        subjectKind: 'rescue',
        priority: 'discretionary',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText: 'Sweep the barn.',
      })
      expect(created.status).toBe(403)
    })
  })

  describe("A Task's place in the list (#136)", () => {
    async function chore(desk: ReturnType<typeof apiAs>, instructionText: string): Promise<string> {
      const created = await post(desk, '/tasks', {
        subjectKind: 'rescue',
        priority: 'essential',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText,
      })
      expect(created.status).toBe(201)
      return created.body.taskId as string
    }

    it('numbers new Tasks in the order they were made', async () => {
      const desk = await holder()
      await chore(desk, 'Water horses.')
      await chore(desk, 'Water cattle.')

      const listed = taskList.parse((await get(desk, '/tasks')).body)
      expect(listed.tasks.map((task) => [task.position, task.instructionText])).toEqual([
        [1, 'Water horses.'],
        [2, 'Water cattle.'],
      ])
    })

    it("moves today's already-materialized Work Surface when the desk reorders, with an audit entry", async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      await chore(desk, 'Water horses.')
      await chore(desk, 'Water cattle.')
      const pigs = await chore(desk, 'Feed pigs.')
      expect((await post(desk, '/items/materialization')).status).toBe(200)

      const moved = await post(desk, '/tasks/position', { taskId: pigs, position: 1 })
      expect(moved.status).toBe(204)

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.items.map((item) => item.instructionText)).toEqual([
        'Feed pigs.',
        'Water horses.',
        'Water cattle.',
      ])
      const listed = taskList.parse((await get(desk, '/tasks')).body)
      expect(listed.tasks.map((task) => task.position)).toEqual([1, 2, 3])
      const [entry] = await forOrg(orgId()).run((db) =>
        db
          .select({
            field: auditEntries.field,
            before: auditEntries.before,
            after: auditEntries.after,
          })
          .from(auditEntries)
          .where(and(eq(auditEntries.entity, 'task'), eq(auditEntries.field, 'position'))),
      )
      expect(entry).toEqual({ field: 'position', before: '3', after: '1' })
    })

    it('carries the pinned Contact on every Shift, and nobody when none is pinned (#141)', async () => {
      const shiftId = await todaysShift()
      const desk = await holder()
      expect(shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body).boss).toBeNull()

      await forOrg(orgId()).run((db) =>
        db.insert(contacts).values({
          id: uuidv7(),
          name: 'Mike',
          number: '555-0110',
          purpose: 'The Boss',
          pinned: true,
        }),
      )

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.boss).toMatchObject({ name: 'Mike', number: '555-0110', pinned: true })
    })

    it('refuses a reorder without horse_care', async () => {
      const pigs = await chore(await holder(), 'Feed pigs.')

      const moved = await post(await reader(), '/tasks/position', { taskId: pigs, position: 1 })

      expect(moved.status).toBe(403)
    })
  })

  describe('Task Assignments', () => {
    async function muckTask(api: ReturnType<typeof apiAs>): Promise<string> {
      const created = await post(api, '/tasks', {
        subjectKind: 'space',
        priority: 'essential',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText: 'Muck the stalls.',
      })
      return created.body.taskId as string
    }

    it('publishes an assignment naming a Shift Type', async () => {
      const desk = await holder()
      const taskId = await muckTask(desk)
      const fieldC = await seedSpace(desk, 'Field C')

      const published = await post(desk, '/task-assignments', {
        taskId,
        horseId: null,
        spaceId: fieldC,
        stance: 'assigned',
        shiftType: 'feed_am',
        validFrom: day(),
      })
      expect(published.status).toBe(201)

      const listed = taskAssignmentList.parse((await get(await reader(), '/task-assignments')).body)
      const forTask = listed.tasks.find((each) => each.taskId === taskId)
      expect(forTask?.assignments).toEqual([
        expect.objectContaining({ spaceId: fieldC, stance: 'assigned', shiftType: 'feed_am' }),
      ])
      expect(forTask?.undecided).toEqual([])
    })

    it('renders a Subject nobody has decided for as an unanswered question, not as no work', async () => {
      const desk = await holder()
      const taskId = await muckTask(desk)
      await seedSpace(desk, 'Field D')

      const listed = taskAssignmentList.parse((await get(await reader(), '/task-assignments')).body)
      const forTask = listed.tasks.find((each) => each.taskId === taskId)
      expect(forTask?.assignments).toEqual([])
      expect(forTask?.undecided).toEqual([expect.objectContaining({ name: 'Field D' })])
    })

    it('refuses a Subject that does not match the Task’s subject kind', async () => {
      const desk = await holder()
      const taskId = await muckTask(desk)
      const horseId = await seedHorse(desk, 'Apollo')

      const refused = await post(desk, '/task-assignments', {
        taskId,
        horseId,
        spaceId: null,
        stance: 'assigned',
        shiftType: 'feed_am',
        validFrom: day(),
      })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('subject_kind_mismatch')
    })
  })

  describe('Features switched off (#132, ADR 0031)', () => {
    async function task(
      desk: ReturnType<typeof apiAs>,
      subjectKind: 'horse' | 'space' | 'rescue',
      instructionText: string,
      conditionName: string | null = null,
    ): Promise<void> {
      const created = await post(desk, '/tasks', {
        subjectKind,
        priority: 'essential',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText,
        conditionName,
      })
      expect(created.status).toBe(201)
    }

    it('makes Items only from Organisation-wide and Space Tasks without horse records', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      const horseId = await seedHorse(desk, 'Dawson')
      await seedSpace(desk, 'Field C')
      const grain = await seedProduct(desk, 'Senior', 'feed')
      await post(desk, '/feed-schedules', {
        horseId,
        shiftType: 'feed_am',
        validFrom: '2020-01-01',
        lines: [{ productId: grain, amount: '2 scoops', route: 'in_feed' }],
      })
      await task(desk, 'rescue', 'Feed the pigs.')
      await task(desk, 'space', 'Water the field.')
      await task(desk, 'horse', 'Groom.')
      await forOrg(orgId()).run((db) =>
        db
          .update(orgs)
          .set({
            usesBoard: false,
            usesMedicationAuthority: false,
            usesHorseRecords: false,
          })
          .where(eq(orgs.id, FIELD_BARN)),
      )

      expect((await post(desk, '/items/materialization')).status).toBe(200)

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.items.map((item) => item.subjectKind).sort()).toEqual(['rescue', 'space'])
    })

    it('materializes a Condition-gated Task as though ungated without Weather', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      await task(desk, 'rescue', 'Close the barn doors.', 'staying_in')
      await forOrg(orgId()).run((db) =>
        db.update(orgs).set({ usesWeather: false }).where(eq(orgs.id, FIELD_BARN)),
      )

      expect((await post(desk, '/items/materialization')).status).toBe(200)

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.items.map((item) => item.instructionText)).toEqual(['Close the barn doors.'])
    })

    it('leaves a Condition-gated Task unmade on a day with no Reading while Weather is on', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      await task(desk, 'rescue', 'Close the barn doors.', 'staying_in')

      await post(desk, '/items/materialization')

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.items).toEqual([])
    })
  })

  describe('Materialization', () => {
    it('splits a Feed Schedule into Feed and Medicate Items, and Medicate needs Medication Authority', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      const horseId = await seedHorse(desk, 'Dawson')
      const grain = await seedProduct(desk, 'Senior', 'feed')
      const bute = await seedProduct(desk, 'Bute', 'medication')

      await post(desk, '/feed-schedules', {
        horseId,
        shiftType: 'feed_am',
        validFrom: '2020-01-01',
        lines: [
          { productId: grain, amount: '2 scoops', route: 'in_feed' },
          { productId: bute, amount: '1 g', route: 'oral_syringe' },
        ],
      })

      const materialized = await post(desk, '/items/materialization')
      expect(materialized.status).toBe(200)
      expect(materialized.body.created).toBeGreaterThanOrEqual(2)
      expect(materialized.body.day).toBe(day())

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.materialized).toBe(true)
      expect(checklist.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'feed',
            horseId,
            horseName: 'Dawson',
            requiresMedicationAuthority: false,
          }),
          expect.objectContaining({
            kind: 'medicate',
            horseId,
            horseName: 'Dawson',
            requiresMedicationAuthority: true,
          }),
        ]),
      )
    })

    it('creates nothing twice on a second run', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      const horseId = await seedHorse(desk, 'Apollo')
      const grain = await seedProduct(desk, 'Senior', 'feed')
      await post(desk, '/feed-schedules', {
        horseId,
        shiftType: 'feed_am',
        validFrom: '2020-01-01',
        lines: [{ productId: grain, amount: '2 scoops', route: 'in_feed' }],
      })

      const first = await post(desk, '/items/materialization')
      expect(first.status).toBe(200)
      expect(Number(first.body.created)).toBeGreaterThan(0)

      const second = await post(desk, '/items/materialization')
      expect(second.status).toBe(200)
      expect(second.body.created).toBe(0)

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      const feedItems = checklist.items.filter(
        (item) => item.kind === 'feed' && item.horseId === horseId,
      )
      expect(feedItems).toHaveLength(1)
    })

    it('shows a Shift whose day nothing has materialized yet as honestly unmaterialized', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()

      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.materialized).toBe(false)
      expect(checklist.items).toEqual([])
    })

    it('gives no Item for a Task deliberately assigned to none', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      const created = await post(desk, '/tasks', {
        subjectKind: 'space',
        priority: 'discretionary',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText: 'Groom.',
      })
      const taskId = created.body.taskId as string
      const fieldC = await seedSpace(desk, 'Field C')
      await post(desk, '/task-assignments', {
        taskId,
        horseId: null,
        spaceId: fieldC,
        stance: 'deliberately_none',
        shiftType: null,
        validFrom: day(),
      })

      await post(desk, '/items/materialization')
      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      expect(checklist.items.some((item) => item.spaceId === fieldC)).toBe(false)
    })

    it('still materializes work for a Subject nobody has decided for, flagged rather than dropped', async () => {
      const desk = await holder()
      const shiftId = await todaysShift()
      const created = await post(desk, '/tasks', {
        subjectKind: 'space',
        priority: 'essential',
        period: 'day',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText: 'Muck the stalls.',
      })
      const taskId = created.body.taskId as string
      const fieldC = await seedSpace(desk, 'Field C')
      void taskId

      await post(desk, '/items/materialization')
      const checklist = shiftChecklist.parse((await get(desk, `/shifts/${shiftId}`)).body)
      const item = checklist.items.find((each) => each.spaceId === fieldC)
      expect(item).toMatchObject({ assignmentUndecided: true, assignedShiftType: null })
    })
  })

  describe('the tenancy guarantee', () => {
    it('fails closed when another organisation database is not provisioned', async () => {
      const unprovisioned = '00000000-0000-0000-0000-0000000000ea' as OrgId
      await expect(
        forOrg(unprovisioned).run((db) => db.select().from(tasks)),
      ).rejects.toBeInstanceOf(OrgDatabaseNotProvisionedError)
    })

    it('sees no Task of another organisation', async () => {
      const elsewhere = '00000000-0000-0000-0000-0000000000e9' as OrgId
      await dataDir.provisionOrg(elsewhere, {
        name: 'Somebody Else',
        timeZone: 'America/Chicago',
        seedShiftTypes: true,
      })
      try {
        await forOrg(elsewhere).run((db) =>
          db.insert(tasks).values({
            id: uuidv7(),
            subjectKind: 'rescue',
            priority: 'discretionary',
            period: 'day',
            requiresMedicationAuthority: false,
            closing: false,
            instructionText: 'A task from another rescue entirely',
            position: 1,
          }),
        )

        const listed = taskList.parse((await get(await reader(), '/tasks')).body)
        expect(listed.tasks.some((task) => task.instructionText.includes('another rescue'))).toBe(
          false,
        )
      } finally {
        await dataDir.wipeOrg(elsewhere)
      }
    })
  })
})
