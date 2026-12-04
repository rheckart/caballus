/**
 * Guided Organisation Setup API & live domain derivation tests (ADR 0034).
 *
 * Exercises `/api/v1/setup`, `/api/v1/setup/dismiss`, `/api/v1/setup/reopen`,
 * `/api/v1/setup/skip`, `/api/v1/setup/unskip`, and `/api/v1/home`'s `setup`
 * summary end-to-end against real per-Organisation SQLite databases.
 */
import { desc, eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { auditEntries, orgs, releaseSignatures, releaseVersions, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { homePage, setupPage } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import { now, type DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { setEmailTransport } from '../email'
import { anonymousContext } from '../request-context'
import { setRescues } from '../rescues'
import { setSmsTransport } from '../sms'
import { addDays, timestampOf, today } from '../time'
import { buildApi } from './app'

const SETUP_BARN = '00000000-0000-0000-0000-0000000000c4'
const TIME_ZONE = 'America/New_York'

describe('Guided Organisation Setup, through the API (ADR 0034)', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return servingRescue(SETUP_BARN)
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

  function apiAsNobody() {
    return buildApi({ idempotency: sqliteIdempotency(), context: anonymousContext })
  }

  function url(path: string): string {
    return `http://barn.invalid${API_BASE}${path}`
  }

  async function bodyOf(response: Response): Promise<unknown> {
    const text = await response.text()
    if (text === '') return {}
    return JSON.parse(text) as unknown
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

  function day(): DayString {
    return today(TIME_ZONE)
  }

  function inDays(ahead: number): DayString {
    return addDays(day(), ahead, TIME_ZONE)
  }

  async function seedWorker(
    name: string,
    options: {
      readonly email?: string | null
      readonly mobile?: string | null
      readonly smsConsent?: boolean
      readonly withRelease?: boolean
    } = {},
  ): Promise<string> {
    const id = uuidv7()
    const email =
      options.email === undefined
        ? `${name.toLowerCase().replace(/\s+/g, '-')}-${uuidv7()}@barn.test`
        : options.email
    await forOrg(orgId()).run(async (db) => {
      await db.insert(volunteers).values({
        id,
        name,
        email,
        mobile: options.mobile ?? null,
        smsConsentAt: options.smsConsent ? timestampOf(now()) : null,
        dateOfBirth: '1985-04-12',
        orientedOn: day(),
      })
      if (options.withRelease === true) {
        const [existing] = await db.select({ id: releaseVersions.id }).from(releaseVersions).limit(1)
        const versionId = existing?.id ?? uuidv7()
        if (existing === undefined) {
          await db.insert(releaseVersions).values({
            id: versionId,
            label: 'Initial release',
            validFrom: '2020-01-01',
            obsoletesPrior: false,
            publishedBy: null,
          })
        }
        await db.insert(releaseSignatures).values({
          id: uuidv7(),
          volunteerId: id,
          releaseVersionId: versionId,
          signedOn: day(),
          byParent: false,
          recordedBy: id,
        })
      }
    })
    return id
  }

  async function readSetup(api: ReturnType<typeof apiAs>) {
    const response = await get(api, '/setup')
    expect(response.status).toBe(200)
    return setupPage.parse(response.body)
  }

  async function readHome(api: ReturnType<typeof apiAs>) {
    const response = await get(api, '/home')
    expect(response.status).toBe(200)
    return homePage.parse(response.body)
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Meadow Farm',
      timeZone: TIME_ZONE,
      shape: 'farm',
      seedShiftTypes: false,
    })
  })

  afterEach(async () => {
    setEmailTransport(null)
    setSmsTransport(undefined)
    servingRescue(SETUP_BARN)
    await dataDir.wipeOrg(orgId(), {
      keepOrg: true,
      name: 'Meadow Farm',
      timeZone: TIME_ZONE,
      shape: 'farm',
      seedShiftTypes: false,
    })
  })

  afterAll(async () => {
    setRescues(null)
    await dataDir.cleanup()
  })

  describe('authorization and plain Worker boundary (ADR 0026)', () => {
    it('refuses signed-out callers with 401 and plain Workers or non-setup scopes with 403', async () => {
      const workerId = await seedWorker('Plain Worker')

      expect((await get(apiAsNobody(), '/setup')).status).toBe(401)
      expect((await post(apiAsNobody(), '/setup/dismiss')).status).toBe(401)
      expect((await post(apiAsNobody(), '/setup/reopen')).status).toBe(401)
      expect((await post(apiAsNobody(), '/setup/skip', { stepId: 'contacts_and_rules' })).status).toBe(
        401,
      )
      expect(
        (await post(apiAsNobody(), '/setup/unskip', { stepId: 'contacts_and_rules' })).status,
      ).toBe(401)

      const plainWorker = apiAs(workerId, [])
      expect((await get(plainWorker, '/setup')).status).toBe(403)
      expect((await post(plainWorker, '/setup/dismiss')).status).toBe(403)
      expect((await post(plainWorker, '/setup/reopen')).status).toBe(403)
      expect((await post(plainWorker, '/setup/skip', { stepId: 'contacts_and_rules' })).status).toBe(
        403,
      )
      expect(
        (await post(plainWorker, '/setup/unskip', { stepId: 'contacts_and_rules' })).status,
      ).toBe(403)

      // Non-setup scopes (maintenance, supplies) cannot access /setup either.
      const maintenanceOnly = apiAs(workerId, ['maintenance'])
      expect((await get(maintenanceOnly, '/setup')).status).toBe(403)

      // Setup-capable Officer scopes (grants, roster, horse_care) succeed.
      for (const scope of ['grants', 'roster', 'horse_care'] as const) {
        const officer = apiAs(workerId, [scope])
        const page = await readSetup(officer)
        expect(page.organisation).toBe('Meadow Farm')
      }
    })

    it('exposes orgStillSettingUp to plain Workers on /home without any setup chrome or admin metadata', async () => {
      const workerId = await seedWorker('Plain Worker')
      const officerId = await seedWorker('Owner')

      const beforeShift = await readHome(apiAs(workerId, []))
      expect(beforeShift.setup).toEqual({
        orgStillSettingUp: true,
        hasAnyShift: false,
        officer: null,
      })

      // Once any Shift is scheduled, orgStillSettingUp becomes false while officer stays null.
      const popUp = await post(apiAs(officerId, ['roster']), '/shifts', {
        day: inDays(1),
        startTime: '08:00',
        targetHeadcount: 1,
        purpose: 'Fence check',
      })
      expect(popUp.status).toBe(201)

      const afterShift = await readHome(apiAs(workerId, []))
      expect(afterShift.setup).toEqual({
        orgStillSettingUp: false,
        hasAnyShift: true,
        officer: null,
      })
    })
  })

  describe('live domain derivation on farm preset (zero disabled Feature steps)', () => {
    it('tracks live records through existing domain endpoints from empty farm to operational readiness', async () => {
      const ownerId = await seedWorker('Farm Owner')
      const owner = apiAs(ownerId, ['grants', 'roster', 'horse_care'])

      const initial = await readSetup(owner)
      expect(initial.activeFeatures).toEqual([])
      expect(initial.isOperationallyReady).toBe(false)
      expect(initial.shouldRedirectToSetup).toBe(true)
      expect(initial.showSetupCard).toBe(false)
      expect(initial.starterShiftTypeSuggestions.length).toBeGreaterThan(0)

      // Disabled Features emit zero steps.
      const allStepIds = initial.stages.flatMap((stage) => stage.steps.map((step) => step.id))
      expect(allStepIds).not.toContain('release_version')
      expect(allStepIds).not.toContain('products')
      expect(allStepIds).not.toContain('horses_and_feed')
      expect(allStepIds).not.toContain('weather_thresholds')
      expect(allStepIds).not.toContain('starting_supplies')
      expect(allStepIds).not.toContain('board_tablet')
      expect(allStepIds).not.toContain('urgent_sms_readiness')

      const initialPatternsStep = initial.stages
        .flatMap((s) => s.steps)
        .find((s) => s.id === 'shift_patterns')
      expect(initialPatternsStep?.status).toBe('blocked')
      expect(initialPatternsStep?.blockedReasons).toContain('Name at least one Shift Type first')

      const initialHome = await readHome(owner)
      expect(initialHome.setup.officer?.shouldRedirectToSetup).toBe(true)
      expect(initialHome.setup.officer?.showSetupCard).toBe(false)

      // 1. Create a real Shift Type via existing /shift-types endpoint.
      const shiftTypeRes = await post(owner, '/shift-types', { name: 'Morning Chores' })
      expect(shiftTypeRes.status).toBe(201)
      const shiftTypeId = shiftTypeRes.body.shiftTypeId as string

      // 2. Create a real Task via existing /tasks endpoint.
      const taskRes = await post(owner, '/tasks', {
        subjectKind: 'rescue',
        priority: 'essential',
        period: 'shift',
        requiresMedicationAuthority: false,
        closing: false,
        instructionText: 'Check all water troughs',
      })
      expect(taskRes.status).toBe(201)

      // 3. Create a Shift Pattern via existing /shift-patterns endpoint and generate Shifts.
      const patternRes = await post(owner, '/shift-patterns', {
        weekday: 'monday',
        shiftType: shiftTypeId,
        startTime: '07:30',
        targetHeadcount: 1,
      })
      expect(patternRes.status).toBe(201)

      const generated = await post(owner, '/shifts/generation', {})
      expect(generated.status).toBe(201)
      expect(generated.body.created as number).toBeGreaterThan(0)

      const ready = await readSetup(owner)
      expect(ready.isOperationallyReady).toBe(true)
      expect(ready.shouldRedirectToSetup).toBe(false)
      expect(ready.showSetupCard).toBe(true)
      expect(ready.starterShiftTypeSuggestions).toEqual([])
      expect(ready.nextUpcomingShiftId).not.toBeNull()

      const dryRunStep = ready.stages.flatMap((s) => s.steps).find((s) => s.id === 'dry_run_shift')
      expect(dryRunStep?.to).toBe(`/shifts/${ready.nextUpcomingShiftId!}`)
      expect(dryRunStep?.blocked).toBe(false)

      // Home flips from redirect to compact progress card.
      const readyHome = await readHome(owner)
      expect(readyHome.setup.officer?.shouldRedirectToSetup).toBe(false)
      expect(readyHome.setup.officer?.showSetupCard).toBe(true)
      expect(readyHome.setup.officer?.isOperationallyReady).toBe(true)
      expect(readyHome.setup.officer?.completedCount).toBe(ready.completedCount)
      expect(readyHome.setup.officer?.totalCount).toBe(ready.totalCount)
    })

    it('never points Dry Run nextUpcomingShiftId at a Pop-up shift (which has no /shifts/:shiftId checklist)', async () => {
      const ownerId = await seedWorker('Farm Owner')
      const owner = apiAs(ownerId, ['grants', 'roster', 'horse_care'])

      const popUp = await post(owner, '/shifts', {
        day: inDays(1),
        startTime: '10:00',
        targetHeadcount: 1,
        purpose: 'Deliver hay',
      })
      expect(popUp.status).toBe(201)

      const state = await readSetup(owner)
      expect(state.nextUpcomingShiftId).toBeNull()
    })
  })

  describe('live domain derivation on rescue preset (all Features active)', () => {
    it('surfaces Feature steps, environment readiness, shared products ownership, and live feed schedules', async () => {
      await dataDir.wipeOrg(orgId(), {
        keepOrg: true,
        name: 'Front Barn Horse Rescue',
        timeZone: TIME_ZONE,
        shape: 'rescue',
        barn: { latitude: 39.4143, longitude: -77.4105 },
        seedShiftTypes: true,
      })

      const presidentId = await seedWorker('President Pat', {
        mobile: '+15552223333',
        smsConsent: true,
        withRelease: true,
      })
      const president = apiAs(presidentId, ['grants', 'roster', 'horse_care', 'supplies'])

      setRescues(
        new Map([
          [
            'barn.invalid',
            {
              host: 'barn.invalid',
              orgId: SETUP_BARN,
              boardToken: 'token-123456789012345678901234',
              sms: {
                accountSid: 'AC00000000000000000000000000000001',
                authToken: 'secret-token',
                fromNumber: '+15551234567',
              },
            },
          ],
        ]),
      )

      const page = await readSetup(president)
      expect(page.environment).toEqual({
        hasBarnCoordinates: true,
        boardTokenConfigured: true,
        smsSenderConfigured: true,
        reachableWorkerCount: 1,
        activeWorkerCount: 1,
      })

      const stepsById = new Map(page.stages.flatMap((s) => s.steps).map((s) => [s.id, s]))
      expect(new Set(stepsById.get('products')?.owners)).toEqual(
        new Set(['horse_records', 'supplies']),
      )
      expect(stepsById.get('products')?.skippable).toBe(false)
      expect(stepsById.get('spaces')?.skippable).toBe(false) // prerequisite of horses_and_feed
      expect(stepsById.get('board_tablet')?.completed).toBe(true)
      expect(stepsById.get('urgent_sms_readiness')?.completed).toBe(true)

      // Add a Product, Horse, and current Feed Schedule via existing domain endpoints.
      const product = await post(president, '/products', {
        name: 'Senior Feed',
        kind: 'feed',
        prescription: false,
      })
      expect(product.status).toBe(201)

      const horse = await post(president, '/horses', { name: 'Apollo' })
      expect(horse.status).toBe(201)

      const schedule = await post(president, '/feed-schedules', {
        horseId: horse.body.horseId,
        shiftType: 'feed_am',
        validFrom: day(),
        lines: [{ productId: product.body.productId, amount: '2 scoops', route: 'in_feed' }],
      })
      expect(schedule.status).toBe(201)

      const afterFeed = await readSetup(president)
      const horsesStep = afterFeed.stages
        .flatMap((s) => s.steps)
        .find((s) => s.id === 'horses_and_feed')
      expect(horsesStep?.completed).toBe(true)

      // Changing a Setting via /organisation/settings auto-completes organisation_details
      // and removes the disabled Feature's steps.
      const toggleOff = await post(president, '/organisation/settings', {
        setting: 'supplies',
        on: false,
        reason: 'Not tracking days of supply yet',
      })
      expect(toggleOff.status).toBe(200)

      const afterDisable = await readSetup(president)
      const idsAfterDisable = afterDisable.stages.flatMap((s) => s.steps.map((step) => step.id))
      expect(idsAfterDisable).not.toContain('starting_supplies')
      const orgStep = afterDisable.stages
        .flatMap((s) => s.steps)
        .find((s) => s.id === 'organisation_details')
      expect(orgStep?.completed).toBe(true)
    })
  })

  describe('established organisation guard (never hijack / to /setup)', () => {
    it('never redirects to /setup once any Shift has closed, even with incomplete setup steps', async () => {
      const ownerId = await seedWorker('Established Owner')
      const owner = apiAs(ownerId, ['grants', 'roster', 'horse_care'])

      // Create a Shift and close it (no Shift Types or Tasks exist on this farm org).
      const shiftRes = await post(owner, '/shifts', {
        day: day(),
        startTime: '08:00',
        targetHeadcount: 1,
        purpose: 'Morning check',
      })
      expect(shiftRes.status).toBe(201)
      const shiftId = shiftRes.body.shiftId as string

      expect(
        (await post(owner, '/shifts/roster', { shiftId, volunteerId: ownerId, position: 'lead' }))
          .status,
      ).toBe(201)
      expect((await post(owner, '/shifts/close', { shiftId })).status).toBe(200)

      const setup = await readSetup(owner)
      expect(setup.hasClosedShift).toBe(true)
      expect(setup.isOperationallyReady).toBe(false)
      expect(setup.shouldRedirectToSetup).toBe(false)

      const home = await readHome(owner)
      expect(home.setup.officer?.shouldRedirectToSetup).toBe(false)
    })
  })

  describe('audited dismiss, reopen, skip, and unskip mutations', () => {
    it('dismisses and reopens setup with audit entries and updates Home flags', async () => {
      const ownerId = await seedWorker('Owner')
      const owner = apiAs(ownerId, ['grants', 'roster', 'horse_care'])

      const dismissed = await post(owner, '/setup/dismiss', { reason: 'Ready to use Home' })
      expect(dismissed.status).toBe(200)
      expect(typeof dismissed.body.dismissedAt).toBe('number')

      const setupAfterDismiss = await readSetup(owner)
      expect(setupAfterDismiss.dismissedAt).toBe(dismissed.body.dismissedAt)
      expect(setupAfterDismiss.dismissedBy).toBe(ownerId)
      expect(setupAfterDismiss.shouldRedirectToSetup).toBe(false)
      expect(setupAfterDismiss.showSetupCard).toBe(false)

      const homeAfterDismiss = await readHome(owner)
      expect(homeAfterDismiss.setup.officer?.shouldRedirectToSetup).toBe(false)
      expect(homeAfterDismiss.setup.officer?.showSetupCard).toBe(false)

      // Reopen restores open state.
      const reopened = await post(owner, '/setup/reopen', { reason: 'Finishing setup' })
      expect(reopened.status).toBe(200)
      expect(reopened.body.dismissedAt).toBeNull()

      const setupAfterReopen = await readSetup(owner)
      expect(setupAfterReopen.dismissedAt).toBeNull()
      expect(setupAfterReopen.shouldRedirectToSetup).toBe(true)

      const entries = await forOrg(orgId()).run((db) =>
        db
          .select()
          .from(auditEntries)
          .where(eq(auditEntries.field, 'setup_dismissed'))
          .orderBy(desc(auditEntries.recordedAt)),
      )
      expect(entries).toHaveLength(2)
      expect(entries.map((entry) => [entry.before, entry.after])).toContainEqual([
        'open',
        'dismissed',
      ])
      expect(entries.map((entry) => [entry.before, entry.after])).toContainEqual([
        'dismissed',
        'open',
      ])
    })

    it('allows skipping and unskipping optional steps with audit entries and refuses prerequisite steps', async () => {
      const ownerId = await seedWorker('Owner')
      const owner = apiAs(ownerId, ['grants', 'roster', 'horse_care'])

      // Prerequisite & readiness-required steps CANNOT be skipped.
      for (const nonSkippable of ['shift_types', 'tasks', 'shift_patterns']) {
        const refused = await post(owner, '/setup/skip', { stepId: nonSkippable })
        expect(refused.status).toBe(409)
        expect(refused.body).toEqual({ error: 'setup_step_not_skippable' })
      }

      // Disabled Feature step or unknown step returns 404.
      const inactive = await post(owner, '/setup/skip', { stepId: 'starting_supplies' })
      expect(inactive.status).toBe(404)
      expect(inactive.body).toEqual({ error: 'setup_step_not_found' })

      // On farm preset, `spaces` has no dependent active step so it IS skippable.
      const skippedSpaces = await post(owner, '/setup/skip', {
        stepId: 'spaces',
        reason: 'Org-wide chores only',
      })
      expect(skippedSpaces.status).toBe(200)
      expect(skippedSpaces.body.skippedSteps).toEqual(['spaces'])

      const skippedContacts = await post(owner, '/setup/skip', { stepId: 'contacts_and_rules' })
      expect(skippedContacts.status).toBe(200)
      expect(skippedContacts.body.skippedSteps).toEqual(['spaces', 'contacts_and_rules'])

      const afterSkip = await readSetup(owner)
      const spacesStep = afterSkip.stages.flatMap((s) => s.steps).find((s) => s.id === 'spaces')
      expect(spacesStep?.status).toBe('skipped')
      expect(afterSkip.remainingSteps.map((s) => s.id)).not.toContain('spaces')

      // Unskip restores it.
      const unskipped = await post(owner, '/setup/unskip', { stepId: 'spaces' })
      expect(unskipped.status).toBe(200)
      expect(unskipped.body.skippedSteps).toEqual(['contacts_and_rules'])

      const entries = await forOrg(orgId()).run((db) =>
        db.select().from(auditEntries).where(eq(auditEntries.field, 'setup_skipped_steps')),
      )
      expect(entries).toHaveLength(3)

      // Verify persisted JSON column in orgs table.
      const [orgRow] = await forOrg(orgId()).run((db) =>
        db.select({ skipped: orgs.setupSkippedSteps }).from(orgs).limit(1),
      )
      expect(orgRow?.skipped).toEqual(['contacts_and_rules'])
    })

    it('blocks skipping spaces and products once horse_records is enabled', async () => {
      await dataDir.wipeOrg(orgId(), {
        keepOrg: true,
        name: 'Horse Farm',
        timeZone: TIME_ZONE,
        shape: 'rescue',
        seedShiftTypes: true,
      })

      const ownerId = await seedWorker('Owner')
      const owner = apiAs(ownerId, ['grants', 'roster', 'horse_care'])

      for (const prerequisite of ['spaces', 'products', 'release_version']) {
        const refused = await post(owner, '/setup/skip', { stepId: prerequisite })
        expect(refused.status).toBe(409)
        expect(refused.body).toEqual({ error: 'setup_step_not_skippable' })
      }
    })
  })
})
