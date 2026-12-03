/**
 * Real-Postgres API verification that all six subtractive leaks from ADR 0032
 * and the `urgent_sms` opt-in gate are structurally closed in ADR 0033.
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeDb } from '../../db/for-org'
import { postgresIdempotency } from '../../db/idempotency'
import { buildApi } from './app'
import { anonymousContext } from '../request-context'
import { forgetTextsForTest, setSmsTransport } from '../sms'
import { today } from '../time'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { DOMAIN_SCOPES, type DomainScope } from '../../shared/domain-scopes'
import { servingRescue } from '../../test/rescue'
import { seedRescueShiftTypes } from '../../test/shift-types'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const LEAKS_BARN = '00000000-0000-0000-0000-0000000000db'
const TIME_ZONE = 'America/New_York'

describe.skipIf(!reachable)('ADR 0033 leak closure & GET /shell (Postgres)', () => {
  const owner = postgres(ownerUrl, { max: 1 })

  function apiAs(volunteerId: string, scopes: readonly DomainScope[] = DOMAIN_SCOPES) {
    return buildApi({
      idempotency: postgresIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: scopes },
      }),
    })
  }

  async function get(api: ReturnType<typeof apiAs>, path: string) {
    const response = await api.fetch(new Request(`http://barn.invalid${API_BASE}${path}`))
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
    }
  }

  async function post(
    api: ReturnType<typeof apiAs>,
    path: string,
    payload: Record<string, unknown> = {},
  ) {
    const response = await api.fetch(
      new Request(`http://barn.invalid${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: newIdempotencyKey() }),
      }),
    )
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
    }
  }

  beforeAll(async () => {
    await wipe()
    await owner`
      insert into orgs (id, name, time_zone)
      values (${LEAKS_BARN}, 'Leak Check Farm', ${TIME_ZONE})
    `
    await seedRescueShiftTypes(owner, LEAKS_BARN)
  })

  beforeEach(() => {
    servingRescue(LEAKS_BARN, { sms: true })
    forgetTextsForTest()
    setSmsTransport(() => Promise.resolve())
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setSmsTransport(null)
    forgetTextsForTest()
    vi.restoreAllMocks()
    await wipe({ keepOrg: true })
    await owner`
      update orgs set
        orientation_required = true, release_required = true, consent_required = true,
        uses_medication_authority = true, uses_leads = true, uses_weather = true,
        uses_supplies = true, uses_board = true, uses_attendance = true,
        uses_horse_records = true, uses_urgent_sms = true
      where id = ${LEAKS_BARN}
    `
  })

  afterAll(async () => {
    await wipe()
    await owner.end()
    await closeDb()
  })

  async function wipe({ keepOrg = false }: { keepOrg?: boolean } = {}): Promise<void> {
    await owner`delete from outbox_sms where org_id = ${LEAKS_BARN}`
    await owner`delete from outbox_email where org_id = ${LEAKS_BARN}`
    await owner`delete from item_outcomes where org_id = ${LEAKS_BARN}`
    await owner`delete from items where org_id = ${LEAKS_BARN}`
    await owner`delete from task_assignments where org_id = ${LEAKS_BARN}`
    await owner`delete from tasks where org_id = ${LEAKS_BARN}`
    await owner`delete from threshold_versions where org_id = ${LEAKS_BARN}`
    await owner`delete from shifts where org_id = ${LEAKS_BARN}`
    await owner`delete from announcements where org_id = ${LEAKS_BARN}`
    await owner`delete from horses where org_id = ${LEAKS_BARN}`
    await owner`delete from audit_entries where org_id = ${LEAKS_BARN}`
    await owner`delete from idempotency_keys where org_id = ${LEAKS_BARN}`
    await owner`delete from volunteers where org_id = ${LEAKS_BARN}`
    if (!keepOrg) {
      await owner`delete from shift_types where org_id = ${LEAKS_BARN}`
      await owner`delete from orgs where id = ${LEAKS_BARN}`
    }
  }

  async function seedActor(): Promise<string> {
    const [row] = await owner`
      insert into volunteers (id, org_id, name, email)
      values (gen_random_uuid(), ${LEAKS_BARN}, 'Mike', ${`mike-${newIdempotencyKey()}@farm.test`})
      returning id
    `
    return String(row?.id)
  }

  async function seedHorse(): Promise<string> {
    const [row] = await owner`
      insert into horses (id, org_id, name)
      values (gen_random_uuid(), ${LEAKS_BARN}, 'Dawson')
      returning id
    `
    return String(row?.id)
  }

  async function setFarmShape(overrides: Record<string, boolean> = {}) {
    await owner`
      update orgs set
        orientation_required = ${overrides.orientation_required ?? false},
        release_required = ${overrides.release_required ?? false},
        consent_required = ${overrides.consent_required ?? false},
        uses_medication_authority = ${overrides.uses_medication_authority ?? false},
        uses_leads = ${overrides.uses_leads ?? false},
        uses_weather = ${overrides.uses_weather ?? false},
        uses_supplies = ${overrides.uses_supplies ?? false},
        uses_board = ${overrides.uses_board ?? false},
        uses_attendance = ${overrides.uses_attendance ?? false},
        uses_horse_records = ${overrides.uses_horse_records ?? false},
        uses_urgent_sms = ${overrides.uses_urgent_sms ?? false}
      where id = ${LEAKS_BARN}
    `
  }

  it('serves GET /shell with capabilities matching FARM_SHAPE and Leak 6 (/admin/products)', async () => {
    const mike = await seedActor()
    await setFarmShape()
    const api = apiAs(mike)

    const farmShell = await get(api, '/shell')
    expect(farmShell.status).toBe(200)
    expect(farmShell.body.activeFeatures).toEqual([])
    expect(farmShell.body.surfaceCapabilities).toEqual({
      allowedTaskSubjects: ['space', 'rescue'],
      allowedWhiteboardPanels: ['hay', 'contacts', 'rules'],
      volunteerTabs: ['details', 'roles', 'departure'],
      volunteerKpis: ['flagged', 'total'],
      volunteerBulkActions: ['role'],
      urgentSmsEnabled: false,
      shiftReportEnabled: true,
      leadsEnabled: false,
      weatherEnabled: false,
      horseRecordsEnabled: false,
      medicationAuthorityEnabled: false,
      perHorseThresholdsEnabled: false,
    })
    const farmPaths = (farmShell.body.groups as { destinations: { to: string }[] }[]).flatMap((g) =>
      g.destinations.map((d) => d.to),
    )
    expect(farmPaths).not.toContain('/admin/products')

    // Enabling Supplies alone brings back /admin/products (Leak 6).
    await setFarmShape({ uses_supplies: true })
    const suppliesShell = await get(api, '/shell')
    const suppliesPaths = (
      suppliesShell.body.groups as { destinations: { to: string }[] }[]
    ).flatMap((g) => g.destinations.map((d) => d.to))
    expect(suppliesPaths).toContain('/admin/products')
    expect(suppliesPaths).not.toContain('/horses')
  })

  it('closes Leak 1 (Thresholds): GET /thresholds omits horses & POST refuses per-horse when horse_records is off', async () => {
    const mike = await seedActor()
    const horseId = await seedHorse()
    await setFarmShape({ uses_weather: true })
    const api = apiAs(mike)

    const listed = await get(api, '/thresholds')
    expect(listed.status).toBe(200)
    expect(listed.body.perHorseEnabled).toBe(false)
    expect(listed.body.horses).toEqual([])

    const refusedHorse = await post(api, '/thresholds', {
      horseId,
      kind: 'sheet',
      stance: 'overridden',
      value: 45,
      validFrom: today(TIME_ZONE),
    })
    expect(refusedHorse.status).toBe(403)
    expect(refusedHorse.body).toMatchObject({ error: 'feature_not_used', feature: 'horse_records' })

    const orgDefaultOk = await post(api, '/thresholds', {
      horseId: null,
      kind: 'sheet',
      stance: 'overridden',
      value: 40,
      validFrom: today(TIME_ZONE),
    })
    expect(orgDefaultOk.status).toBe(201)
  })

  it('closes Leak 2 (Whiteboard Read) and Leak 3 & 4 (horse Tasks, Assignments, Hand items) when horse_records is off', async () => {
    const mike = await seedActor()
    const horseId = await seedHorse()
    const api = apiAs(mike)

    // Pre-create a horse-subject Task while horse_records is ON.
    const createdTask = await post(api, '/tasks', {
      subjectKind: 'horse',
      priority: 'essential',
      period: 'shift',
      requiresMedicationAuthority: false,
      closing: false,
      instructionText: 'Check hooves.',
    })
    expect(createdTask.status).toBe(201)
    const horseTaskId = String(createdTask.body.taskId)

    const [shiftRow] = await owner`
      insert into shifts (id, org_id, day, shift_type, start_time, target_headcount, staffing_mode)
      values (gen_random_uuid(), ${LEAKS_BARN}, ${today(TIME_ZONE)}, 'feed_am', '07:00', 1, 'standing_roster')
      returning id
    `
    const shiftId = String(shiftRow?.id)

    // Switch horse_records OFF.
    await setFarmShape({ uses_weather: true })

    // Leak 2: grid panel refused 403
    const gridRead = await post(api, '/whiteboard-read', {
      panel: 'grid',
      mediaType: 'image/png',
      image: 'dGVzdA==',
    })
    expect(gridRead.status).toBe(403)
    expect(gridRead.body).toMatchObject({ error: 'feature_not_used', feature: 'horse_records' })

    // Leak 3a: creating a horse Task refused 403
    const newHorseTask = await post(api, '/tasks', {
      subjectKind: 'horse',
      priority: 'essential',
      period: 'shift',
      requiresMedicationAuthority: false,
      closing: false,
      instructionText: 'Blanket horses.',
    })
    expect(newHorseTask.status).toBe(403)
    expect(newHorseTask.body).toMatchObject({ error: 'feature_not_used', feature: 'horse_records' })

    // Leak 3b: publishing a Task Assignment for the pre-existing horse Task refused 403
    const assignHorse = await post(api, '/task-assignments', {
      taskId: horseTaskId,
      horseId,
      spaceId: null,
      stance: 'assigned',
      shiftType: 'feed_am',
      validFrom: today(TIME_ZONE),
    })
    expect(assignHorse.status).toBe(403)
    expect(assignHorse.body).toMatchObject({ error: 'feature_not_used', feature: 'horse_records' })

    // Leak 3c: GET /task-assignments exposes zero horses/undecided for horse Tasks
    const assignments = await get(api, '/task-assignments')
    expect(assignments.status).toBe(200)
    const entry = (
      assignments.body.tasks as { taskId: string; assignments: unknown[]; undecided: unknown[] }[]
    ).find((t) => t.taskId === horseTaskId)
    expect(entry).toEqual({ taskId: horseTaskId, assignments: [], undecided: [] })

    // Leak 4: POST /items/hand for pre-existing horse Task refused 403
    const handHorse = await post(api, '/items/hand', {
      shiftId,
      taskId: horseTaskId,
      subjectId: horseId,
      note: null,
    })
    expect(handHorse.status).toBe(403)
    expect(handHorse.body).toMatchObject({ error: 'feature_not_used', feature: 'horse_records' })
  })

  it('closes urgent_sms feature gate: GET /reach texts=false and Urgent SMS mutations refuse 403', async () => {
    const mike = await seedActor()
    const [shift] = await owner`
      insert into shifts (id, org_id, day, shift_type, start_time, target_headcount, staffing_mode, short_declared_at)
      values (gen_random_uuid(), ${LEAKS_BARN}, ${today(TIME_ZONE)}, 'feed_am', '07:00', 1, 'standing_roster', now())
      returning id
    `
    const [ann] = await owner`
      insert into announcements (id, org_id, text, expires_on, authored_by)
      values (gen_random_uuid(), ${LEAKS_BARN}, 'Urgent', ${today(TIME_ZONE)}, ${mike})
      returning id
    `
    await setFarmShape({ uses_urgent_sms: false })
    const api = apiAs(mike)

    const reach = await get(api, '/reach')
    expect(reach.status).toBe(200)
    expect(reach.body.texts).toBe(false)

    const shortText = await post(api, '/shifts/short/text', { shiftId: String(shift?.id) })
    expect(shortText.status).toBe(403)
    expect(shortText.body).toMatchObject({ error: 'feature_not_used', feature: 'urgent_sms' })

    const annText = await post(api, '/announcements/text', { announcementId: String(ann?.id) })
    expect(annText.status).toBe(403)
    expect(annText.body).toMatchObject({ error: 'feature_not_used', feature: 'urgent_sms' })
  })
})
