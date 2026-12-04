/**
 * Real-Postgres API verification that all six subtractive leaks from ADR 0032
 * and the `urgent_sms` opt-in gate are structurally closed in ADR 0033.
 */
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { announcements, horses, shifts, volunteers } from '../../db/schema'
import { sqliteNow } from '../../db/sqlite-time'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { DOMAIN_SCOPES, type DomainScope } from '../../shared/domain-scopes'
import { FARM_SHAPE } from '../../shared/settings'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { applyShape } from '../organisation/settings'
import { anonymousContext } from '../request-context'
import { setSmsTransport } from '../sms'
import { today } from '../time'
import { buildApi } from './app'

const LEAKS_BARN = '00000000-0000-0000-0000-0000000000db'
const TIME_ZONE = 'America/New_York'

describe('ADR 0033 leak closure & GET /shell (SQLite)', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return LEAKS_BARN as OrgId
  }

  function apiAs(volunteerId: string, scopes: readonly DomainScope[] = DOMAIN_SCOPES) {
    return buildApi({
      idempotency: sqliteIdempotency(),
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
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Leak Check Farm',
      timeZone: TIME_ZONE,
      seedShiftTypes: true,
    })
  })

  beforeEach(() => {
    servingRescue(LEAKS_BARN, { sms: true })
    setSmsTransport(() => Promise.resolve())
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setSmsTransport(null)
    vi.restoreAllMocks()
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function seedActor(): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(volunteers).values({
        id,
        name: 'Mike',
        email: `mike-${newIdempotencyKey()}@farm.test`,
      }),
    )
    return id
  }

  async function seedHorse(): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) => db.insert(horses).values({ id, name: 'Dawson' }))
    return id
  }

  async function setFarmShape(
    overrides: Partial<{
      uses_supplies: boolean
      uses_weather: boolean
      uses_urgent_sms: boolean
    }> = {},
  ) {
    await applyShape(orgId(), {
      ...FARM_SHAPE,
      ...(overrides.uses_supplies !== undefined ? { supplies: overrides.uses_supplies } : {}),
      ...(overrides.uses_weather !== undefined ? { weather: overrides.uses_weather } : {}),
      ...(overrides.uses_urgent_sms !== undefined ? { urgent_sms: overrides.uses_urgent_sms } : {}),
    })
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

    const shiftId = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(shifts).values({
        id: shiftId,
        day: today(TIME_ZONE),
        shiftType: 'feed_am',
        startTime: '07:00',
        targetHeadcount: 1,
        staffingMode: 'standing_roster',
      }),
    )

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
    const shiftId = uuidv7()
    const annId = uuidv7()
    await forOrg(orgId()).run(async (db) => {
      await db.insert(shifts).values({
        id: shiftId,
        day: today(TIME_ZONE),
        shiftType: 'feed_am',
        startTime: '07:00',
        targetHeadcount: 1,
        staffingMode: 'standing_roster',
        shortDeclaredAt: sqliteNow,
      })
      await db.insert(announcements).values({
        id: annId,
        text: 'Urgent',
        expiresOn: today(TIME_ZONE),
        authoredBy: mike,
      })
    })
    await setFarmShape({ uses_urgent_sms: false })
    const api = apiAs(mike)

    const reach = await get(api, '/reach')
    expect(reach.status).toBe(200)
    expect(reach.body.texts).toBe(false)

    const shortText = await post(api, '/shifts/short/text', { shiftId })
    expect(shortText.status).toBe(403)
    expect(shortText.body).toMatchObject({ error: 'feature_not_used', feature: 'urgent_sms' })

    const annText = await post(api, '/announcements/text', { announcementId: annId })
    expect(annText.status).toBe(403)
    expect(annText.body).toMatchObject({ error: 'feature_not_used', feature: 'urgent_sms' })
  })
})
