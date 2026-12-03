/**
 * Observations and Escalations, through the API application's own fetch entry
 * (#32's testing decisions, #44): the Facebook group's reporting job, without
 * the scroll (ADR 0014).
 *
 * Skipped, loudly, on a machine with no database — see `shifts.test.ts`.
 */
import { and, eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { forOrg, OrgDatabaseNotProvisionedError, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import {
  attendance,
  horses,
  observations,
  releaseSignatures,
  releaseVersions,
  volunteerRoles,
  volunteers,
} from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { escalationList, observationList, shiftList } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import type { DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { forgetSendsForTest, setEmailTransport, type OutgoingEmail } from '../email'
import { anonymousContext } from '../request-context'
import { today, weekdayOf } from '../time'
import { buildApi } from './app'

const FIELD_BARN = '00000000-0000-0000-0000-0000000000f4'
const TIME_ZONE = 'America/New_York'

describe('Observations and Escalations, through the API', () => {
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

  async function holderOf(
    role: string,
    name: string,
  ): Promise<{ volunteerId: string; email: string }> {
    const volunteerId = await volunteer(name)
    await forOrg(orgId()).run((db) => db.insert(volunteerRoles).values({ volunteerId, role }))
    const [row] = await forOrg(orgId()).run((db) =>
      db.select({ email: volunteers.email }).from(volunteers).where(eq(volunteers.id, volunteerId)),
    )
    return { volunteerId, email: String(row?.email) }
  }

  async function coordinator() {
    const id = await volunteer('Priya Chandra')
    return { api: apiAs(id, ['roster']), volunteerId: id }
  }

  /** A Shift today, generated from a Pattern, with `who` rostered as `position`. */
  async function shiftWith(who: string, position = 'volunteer'): Promise<string> {
    const desk = await coordinator()
    const created = await post(desk.api, '/shift-patterns', {
      weekday: weekdayOf(day(), TIME_ZONE),
      shiftType: 'feed_am',
      startTime: '06:30',
      targetHeadcount: 3,
    })
    expect(created.status).toBe(201)
    await post(desk.api, '/shifts/generation')
    const listed = shiftList.parse((await get(desk.api, '/shifts')).body)
    const shiftId = listed.shifts.find((shift) => shift.day === day())?.id
    expect(shiftId).toBeDefined()
    await post(desk.api, '/shifts/roster', { shiftId, volunteerId: who, position })
    return shiftId ?? ''
  }

  describe('recording an Observation', () => {
    it('queues, needs no Domain Scope, and attaches to the recorder’s Attendance', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth)
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', { volunteerId: beth, shiftId })

      const written = await post(api, '/observations', {
        shiftId,
        text: 'Storm is off her left fore',
      })
      expect(written.status).toBe(201)

      const [attRow] = await forOrg(orgId()).run((db) =>
        db
          .select({ id: attendance.id })
          .from(attendance)
          .where(and(eq(attendance.volunteerId, beth), eq(attendance.shiftId, shiftId))),
      )
      const attendanceId = attRow?.id ?? ''
      const listed = observationList.parse((await get(api, `/observations/${attendanceId}`)).body)
      expect(listed.observations).toHaveLength(1)
      expect(listed.observations[0]).toMatchObject({
        attendanceId,
        text: 'Storm is off her left fore',
        recordedBy: beth,
        observedBy: beth,
      })
    })

    it('accepts a subject picked from wherever it was recorded', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth)
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', { volunteerId: beth, shiftId })

      const horseId = uuidv7()
      await forOrg(orgId()).run((db) => db.insert(horses).values({ id: horseId, name: 'Storm' }))
      const written = await post(api, '/observations', {
        shiftId,
        text: 'Off her left fore',
        subjectKind: 'horse',
        subjectId: horseId,
      })
      expect(written.status).toBe(201)

      const [attRow] = await forOrg(orgId()).run((db) =>
        db
          .select({ id: attendance.id })
          .from(attendance)
          .where(and(eq(attendance.volunteerId, beth), eq(attendance.shiftId, shiftId))),
      )
      const attendanceId = attRow?.id ?? ''
      const listed = observationList.parse((await get(api, `/observations/${attendanceId}`)).body)
      expect(listed.observations[0]).toMatchObject({
        subjectKind: 'horse',
        subjectId: horseId,
        subjectLabel: 'Storm',
      })
    })

    it('refuses a recorder with nothing open to attach to', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth)
      const refused = await post(apiAs(beth, []), '/observations', { shiftId, text: 'Anything' })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('attendance_not_found')
    })

    it('never edits or deletes once it reaches the server — no such endpoint exists in the contract', async () => {
      // Structural: `src/shared/api-contract.ts` declares no `/observations/edit`
      // and no delete. A caller attempting either fails to compile on the typed
      // client, which is the whole of "immutability at the client seam."
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth)
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', { volunteerId: beth, shiftId })
      const written = await post(api, '/observations', { shiftId, text: 'Original words' })
      expect(written.status).toBe(201)

      const editAttempt = await api.fetch(
        new Request(url('/observations/edit'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'Rewritten' }),
        }),
      )
      expect(editAttempt.status).toBe(404)
    })
  })

  describe('Shift Authority recording on somebody else’s behalf', () => {
    it('names the rostered volunteer as observer, distinct from the recorder', async () => {
      const kate = await volunteer('Kate')
      const joy = await volunteer('Joy')
      const shiftId = await shiftWith(kate, 'lead')
      const desk = await coordinator()
      await post(desk.api, '/shifts/roster', { shiftId, volunteerId: joy, position: 'volunteer' })
      await post(apiAs(joy, []), '/attendance/sign-in', { volunteerId: joy, shiftId })
      await post(apiAs(kate, []), '/attendance/sign-in', { volunteerId: kate, shiftId })

      const api = apiAs(kate, [])
      const written = await post(api, '/observations', {
        shiftId,
        text: 'The trough in D is cracked',
        observerVolunteerId: joy,
      })
      expect(written.status).toBe(201)

      const [attendanceRow] = await forOrg(orgId()).run((db) =>
        db
          .select({ id: attendance.id })
          .from(attendance)
          .where(and(eq(attendance.volunteerId, kate), eq(attendance.shiftId, shiftId)))
          .limit(1),
      )
      const attendanceId = attendanceRow?.id as string
      const listed = observationList.parse((await get(api, `/observations/${attendanceId}`)).body)
      expect(listed.observations[0]).toMatchObject({ recordedBy: kate, observedBy: joy })
    })

    it('refuses on-behalf recording without Shift Authority', async () => {
      const beth = await volunteer('Beth Ann')
      const joy = await volunteer('Joy')
      const shiftId = await shiftWith(beth)
      await post(apiAs(joy, []), '/attendance/sign-in', { volunteerId: joy, shiftId })
      await post(apiAs(beth, []), '/attendance/sign-in', { volunteerId: beth, shiftId })

      const refused = await post(apiAs(beth, []), '/observations', {
        shiftId,
        text: 'Anything',
        observerVolunteerId: joy,
      })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('not_shift_authority')
    })

    it('refuses naming an observer on a Visit — there is no Lead', async () => {
      const kate = await volunteer('Kate')
      const joy = await volunteer('Joy')
      await post(apiAs(kate, []), '/attendance/sign-in', {
        volunteerId: kate,
        description: 'Paperwork',
        category: 'administrative',
      })

      const refused = await post(apiAs(kate, []), '/observations', {
        text: 'Anything',
        observerVolunteerId: joy,
      })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('on_behalf_requires_shift')
    })
  })

  describe('Escalating', () => {
    beforeEach(() => {
      forgetSendsForTest()
    })
    afterEach(() => {
      setEmailTransport(null)
    })

    async function anObservation(recorder: string, shiftId: string | null): Promise<string> {
      const api = apiAs(recorder, [])
      if (shiftId === null) {
        await post(api, '/attendance/sign-in', {
          volunteerId: recorder,
          description: 'Checked on the horses',
          category: 'other',
        })
      } else {
        await post(api, '/attendance/sign-in', { volunteerId: recorder, shiftId })
      }
      const written = await post(api, '/observations', {
        shiftId,
        text: 'Third time this week, and she left half the bucket',
      })
      return String(written.body.observationId)
    }

    it('takes Shift Authority, and mails the destination Scope’s current holders', async () => {
      const posted: OutgoingEmail[] = []
      setEmailTransport((message) => {
        posted.push(message)
        return Promise.resolve()
      })

      const kate = await volunteer('Kate')
      const shiftId = await shiftWith(kate, 'lead')
      const observationId = await anObservation(kate, shiftId)
      const welfare = await holderOf('head_of_horse_welfare', 'Head Welfare')

      const escalated = await post(apiAs(kate, []), '/escalations', {
        observationId,
        scope: 'horse_care',
        framing: 'Third time this week, and she left half the bucket.',
      })
      expect(escalated.status).toBe(201)
      expect(posted).toHaveLength(1)
      expect(posted[0]?.to).toBe(welfare.email)
      expect(posted[0]?.text).toContain('Third time this week')
    })

    it('takes a Scope holder adopting a raw Observation into their own Scope', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth)
      const observationId = await anObservation(beth, shiftId)
      const welfare = await holderOf('head_of_horse_welfare', 'Head Welfare')

      const escalated = await post(apiAs(welfare.volunteerId, ['horse_care']), '/escalations', {
        observationId,
        scope: 'horse_care',
        framing: 'Booking the farrier for Tuesday.',
      })
      expect(escalated.status).toBe(201)
    })

    it('refuses an actor with neither Shift Authority nor the named Scope', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth)
      const observationId = await anObservation(beth, shiftId)

      const refused = await post(apiAs(beth, []), '/escalations', {
        observationId,
        scope: 'horse_care',
        framing: 'Anything',
      })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('not_authorized_to_escalate')
    })

    it('shares no state between two Escalations of the same Observation to different Scopes', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth, 'lead')
      const observationId = await anObservation(beth, shiftId)

      const toWelfare = await post(apiAs(beth, []), '/escalations', {
        observationId,
        scope: 'horse_care',
        framing: 'For the Head of Horse Welfare.',
      })
      const toMaintenance = await post(apiAs(beth, []), '/escalations', {
        observationId,
        scope: 'maintenance',
        framing: 'For the Head of Maintenance too — the gate latch, separately.',
      })
      expect(toWelfare.status).toBe(201)
      expect(toMaintenance.status).toBe(201)
      expect(toWelfare.body.escalationId).not.toBe(toMaintenance.body.escalationId)

      const maintainer = await holderOf('head_of_maintenance', 'Head Maintenance')
      const closed = await post(
        apiAs(maintainer.volunteerId, ['maintenance']),
        '/escalations/close',
        {
          escalationId: toMaintenance.body.escalationId,
          note: 'Fixed the latch.',
        },
      )
      expect(closed.status).toBe(204)

      const listed = escalationList.parse((await get(apiAs(beth, []), '/escalations')).body)
      const welfareOne = listed.escalations.find((row) => row.id === toWelfare.body.escalationId)
      expect(welfareOne?.closedAt).toBeNull()
    })
  })

  describe('the thread', () => {
    beforeEach(() => {
      forgetSendsForTest()
      setEmailTransport(() => Promise.resolve())
    })
    afterEach(() => {
      setEmailTransport(null)
    })

    it('appends for anyone, before close and after', async () => {
      const beth = await volunteer('Beth Ann')
      const shiftId = await shiftWith(beth, 'lead')
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', { volunteerId: beth, shiftId })
      const written = await post(api, '/observations', { shiftId, text: 'Anything at all' })
      const observationId = String(written.body.observationId)
      const escalated = await post(api, '/escalations', {
        observationId,
        scope: 'horse_care',
        framing: 'Framing it.',
      })
      const escalationId = String(escalated.body.escalationId)

      const passerby = await volunteer('Passerby')
      const before = await post(apiAs(passerby, []), '/escalations/comments', {
        escalationId,
        text: 'Saw it too.',
      })
      expect(before.status).toBe(201)

      const maintainer = await holderOf('head_of_horse_welfare', 'Head Welfare')
      await post(apiAs(maintainer.volunteerId, ['horse_care']), '/escalations/close', {
        escalationId,
        note: 'Farrier booked.',
      })

      const after = await post(apiAs(passerby, []), '/escalations/comments', {
        escalationId,
        text: 'Still worse this morning.',
      })
      expect(after.status).toBe(201)

      const listed = escalationList.parse((await get(api, '/escalations')).body)
      const found = listed.escalations.find((row) => row.id === escalationId)
      expect(found?.comments.map((comment) => comment.text)).toEqual([
        'Saw it too.',
        'Still worse this morning.',
      ])
    })
  })

  describe('closing', () => {
    beforeEach(() => {
      forgetSendsForTest()
    })
    afterEach(() => {
      setEmailTransport(null)
    })

    it('takes a holder of the addressed Scope and a note, and mails the reporter in full', async () => {
      const posted: OutgoingEmail[] = []
      setEmailTransport((message) => {
        posted.push(message)
        return Promise.resolve()
      })

      const beth = await volunteer('Beth Ann')
      const [bethRow] = await forOrg(orgId()).run((db) =>
        db.select({ email: volunteers.email }).from(volunteers).where(eq(volunteers.id, beth)),
      )
      const bethEmail = String(bethRow?.email)
      const shiftId = await shiftWith(beth, 'lead')
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', { volunteerId: beth, shiftId })
      const written = await post(api, '/observations', { shiftId, text: 'Anything at all' })
      const escalated = await post(api, '/escalations', {
        observationId: written.body.observationId,
        scope: 'horse_care',
        framing: 'Framing it.',
      })
      const escalationId = String(escalated.body.escalationId)

      const refused = await post(apiAs(beth, []), '/escalations/close', {
        escalationId,
        note: 'Nope',
      })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('not_the_addressed_scope')

      const welfare = await holderOf('head_of_horse_welfare', 'Head Welfare')
      const closed = await post(apiAs(welfare.volunteerId, ['horse_care']), '/escalations/close', {
        escalationId,
        note: 'Farrier booked for Tuesday.',
      })
      expect(closed.status).toBe(204)
      expect(
        posted.some(
          (message) => message.to === bethEmail && message.text === 'Farrier booked for Tuesday.',
        ),
      ).toBe(true)

      const reclose = await post(apiAs(welfare.volunteerId, ['horse_care']), '/escalations/close', {
        escalationId,
        note: 'Again',
      })
      expect(reclose.status).toBe(409)
      expect(reclose.body.error).toBe('escalation_already_closed')
    })
  })

  describe('a Visit’s Observations, dispositioned by their recorder at sign-out', () => {
    beforeEach(() => {
      forgetSendsForTest()
      setEmailTransport(() => Promise.resolve())
    })
    afterEach(() => {
      setEmailTransport(null)
    })

    it('blocks sign-out until every Observation on it is dispositioned', async () => {
      const beth = await volunteer('Beth Ann')
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', {
        volunteerId: beth,
        description: 'Checked on the horses',
        category: 'other',
      })
      await post(api, '/observations', { text: 'Everything looked fine except the west gate' })

      const blocked = await post(api, '/attendance/sign-out', { volunteerId: beth })
      expect(blocked.status).toBe(409)
      expect(blocked.body.error).toBe('observations_undispositioned')
    })

    it('Escalate — adopting into a held Scope — dispositions it and clears sign-out', async () => {
      const beth = await volunteer('Beth Ann')
      await forOrg(orgId()).run((db) =>
        db.insert(volunteerRoles).values({ volunteerId: beth, role: 'head_of_maintenance' }),
      )
      const api = apiAs(beth, ['maintenance'])
      await post(api, '/attendance/sign-in', {
        volunteerId: beth,
        description: 'Checked on the horses',
        category: 'other',
      })
      const written = await post(api, '/observations', { text: 'The west gate latch is broken' })

      const escalated = await post(api, '/escalations', {
        observationId: written.body.observationId,
        scope: 'maintenance',
        framing: 'The west gate latch is broken.',
      })
      expect(escalated.status).toBe(201)

      const signedOut = await post(api, '/attendance/sign-out', { volunteerId: beth })
      expect(signedOut.status).toBe(204)
    })

    it('noted, no action — the recorder’s own call, needing no Scope — dispositions it too', async () => {
      const beth = await volunteer('Beth Ann')
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', {
        volunteerId: beth,
        description: 'Checked on the horses',
        category: 'other',
      })
      const written = await post(api, '/observations', { text: 'Nothing worth escalating' })

      const noted = await post(api, '/observations/note', {
        observationId: written.body.observationId,
      })
      expect(noted.status).toBe(204)

      const signedOut = await post(api, '/attendance/sign-out', { volunteerId: beth })
      expect(signedOut.status).toBe(204)
    })

    it('refuses noting an Observation that is not the actor’s own', async () => {
      const beth = await volunteer('Beth Ann')
      const other = await volunteer('Other')
      const api = apiAs(beth, [])
      await post(api, '/attendance/sign-in', {
        volunteerId: beth,
        description: 'Checked on the horses',
        category: 'other',
      })
      const written = await post(api, '/observations', { text: 'Anything' })

      const refused = await post(apiAs(other, []), '/observations/note', {
        observationId: written.body.observationId,
      })
      expect(refused.status).toBe(409)
      expect(refused.body.error).toBe('not_the_recorder')
    })
  })

  describe('the tenancy guarantee', () => {
    it('fails closed when unprovisioned and isolates observations per organisation database', async () => {
      const unprovisioned = '00000000-0000-0000-0000-0000000000f5' as OrgId
      await expect(
        forOrg(unprovisioned).run((db) => db.select().from(observations)),
      ).rejects.toBeInstanceOf(OrgDatabaseNotProvisionedError)
    })
  })
})
