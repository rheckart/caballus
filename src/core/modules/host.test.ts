/**
 * Tests for `CoreModuleHost`, `ActiveModulePipeline`, the nine additive Feature
 * slices registered in `src/server/composition.ts`, and `buildDeskApp()` SSR
 * HTML slots (ADR 0033).
 */
import { describe, expect, it } from 'vitest'

import { buildDeskApp } from '../html/desk'
import { pipelineFor } from '../../server/composition'
import { DOMAIN_SCOPES } from '../../shared/domain-scopes'
import { FARM_SHAPE, RESCUE_SHAPE } from '../../shared/settings'
import { dayString } from '../../shared/time'

describe('CoreModuleHost & ActiveModulePipeline', () => {
  it('activates nothing on FARM_SHAPE and keeps only Core navigation, subjects, panels, and defaults', () => {
    const pipeline = pipelineFor(FARM_SHAPE)

    expect(pipeline.activeFeatures).toEqual([])
    expect(pipeline.allowedTaskSubjects).toEqual(['space', 'rescue'])
    expect(pipeline.allowedWhiteboardPanels).toEqual(['hay', 'contacts', 'rules'])
    expect(pipeline.volunteerTabs).toEqual(['details', 'roles', 'departure'])
    expect(pipeline.volunteerKpis).toEqual(['flagged', 'total'])
    expect(pipeline.volunteerBulkActions).toEqual(['role'])
    expect(pipeline.observationAttachmentMode).toBe('shift')
    expect(pipeline.includesHorseMaterialization).toBe(false)
    expect(pipeline.evaluatesWeatherConditions).toBe(false)
    expect(pipeline.carriesShiftAuthority('volunteer')).toBe(true)

    const paths = pipeline
      .navigationFor(DOMAIN_SCOPES)
      .flatMap((group) => group.destinations)
      .map((dest) => dest.to)

    expect(paths).not.toContain('/horses')
    expect(paths).not.toContain('/board')
    expect(paths).not.toContain('/supplies')
    expect(paths).not.toContain('/attendance')
    expect(paths).not.toContain('/admin/horses')
    expect(paths).not.toContain('/admin/products')
    expect(paths).not.toContain('/admin/thresholds')
    expect(paths).not.toContain('/admin/attendance')
    expect(paths).not.toContain('/admin/release-versions')
    expect(paths).toContain('/admin/tasks')
    expect(paths).toContain('/admin/spaces')
    expect(paths).toContain('/admin/whiteboard-read')
  })

  it('activates all nine Features on RESCUE_SHAPE and reproduces the full rescue surface', () => {
    const pipeline = pipelineFor(RESCUE_SHAPE)

    expect(pipeline.activeFeatures).toHaveLength(9)
    expect(pipeline.allowedTaskSubjects).toEqual(['horse', 'space', 'rescue'])
    expect(pipeline.allowedWhiteboardPanels).toEqual(['grid', 'hay', 'contacts', 'rules'])
    expect(pipeline.volunteerTabs).toEqual(['details', 'paperwork', 'roles', 'departure'])
    expect(pipeline.volunteerKpis).toEqual(['awaiting_orientation', 'flagged', 'total'])
    expect(pipeline.volunteerBulkActions).toEqual([
      'orientation',
      'release',
      'role',
      'medication_on',
      'medication_off',
      'sms_off',
    ])
    expect(pipeline.observationAttachmentMode).toBe('attendance')
    expect(pipeline.includesHorseMaterialization).toBe(true)
    expect(pipeline.evaluatesWeatherConditions).toBe(true)
    expect(pipeline.carriesShiftAuthority('volunteer')).toBe(false)
    expect(pipeline.carriesShiftAuthority('lead')).toBe(true)
  })

  it('offers /admin/products once whether horse_records, supplies, or both are on', () => {
    const navPaths = (settings: typeof RESCUE_SHAPE) =>
      pipelineFor(settings)
        .navigationFor(DOMAIN_SCOPES)
        .flatMap((group) => group.destinations)
        .map((dest) => dest.to)

    const productsOnHorseOnly = navPaths({ ...FARM_SHAPE, horse_records: true }).filter(
      (to) => to === '/admin/products',
    )
    const productsOnSuppliesOnly = navPaths({ ...FARM_SHAPE, supplies: true }).filter(
      (to) => to === '/admin/products',
    )
    const productsOnBoth = navPaths({ ...FARM_SHAPE, horse_records: true, supplies: true }).filter(
      (to) => to === '/admin/products',
    )

    expect(productsOnHorseOnly).toEqual(['/admin/products'])
    expect(productsOnSuppliesOnly).toEqual(['/admin/products'])
    expect(productsOnBoth).toEqual(['/admin/products'])
  })

  it('supports Weather without Horse Records and hides per-horse threshold capabilities', () => {
    const pipeline = pipelineFor({ ...FARM_SHAPE, weather: true })

    expect(pipeline.hasCapability('weather_conditions')).toBe(true)
    expect(pipeline.hasCapability('per_horse_thresholds')).toBe(false)
    expect(
      pipeline
        .navigationFor(DOMAIN_SCOPES)
        .flatMap((g) => g.destinations)
        .some((d) => d.to === '/admin/thresholds'),
    ).toBe(true)
  })

  it('handles partial Compliance settings individually', () => {
    const consentOnly = pipelineFor({ ...FARM_SHAPE, consent_required: true })
    expect(consentOnly.volunteerTabs).toEqual(['details', 'paperwork', 'roles', 'departure'])
    expect(consentOnly.volunteerKpis).toEqual(['flagged', 'total'])
    expect(consentOnly.volunteerBulkActions).toEqual(['role'])
    expect(
      consentOnly
        .navigationFor(DOMAIN_SCOPES)
        .flatMap((g) => g.destinations)
        .some((d) => d.to === '/admin/release-versions'),
    ).toBe(false)

    const gapResult = consentOnly.rosterability(
      {
        orientedOn: null,
        dateOfBirth: null,
        signatures: [],
        obsoletingVersionsFrom: [],
        consentedOn: null,
      },
      dayString('2026-08-18'),
    )
    expect(gapResult.gaps).toEqual(['no_date_of_birth'])

    const coverWithoutOrientation = consentOnly.mayCover({ gaps: [], hasAccount: false })
    expect(coverWithoutOrientation).toEqual({ ok: false, because: 'no_account' })
  })

  it('delegates staffingGaps, closeBlockers, and tickGuards cleanly', () => {
    const rescue = pipelineFor(RESCUE_SHAPE)
    const farm = pipelineFor(FARM_SHAPE)

    expect(
      farm.staffingGaps({
        targetHeadcount: 1,
        needsMedication: true,
        roster: [
          {
            volunteerId: 'mike',
            position: 'volunteer',
            endedAs: null,
            medicationAuthority: false,
            since: null,
          },
        ],
      }),
    ).toEqual([])

    expect(
      rescue.closeBlockers({
        unsentCount: 0,
        openAttendanceCount: 2,
        undispositionedObservationCount: 1,
      }),
    ).toEqual([
      { kind: 'open_attendance', count: 2 },
      { kind: 'undispositioned_observation', count: 1 },
    ])
    expect(
      farm.closeBlockers({
        unsentCount: 0,
        openAttendanceCount: 2,
        undispositionedObservationCount: 1,
      }),
    ).toEqual([{ kind: 'undispositioned_observation', count: 1 }])

    expect(
      rescue.checkTickGuards({
        requiresMedicationAuthority: true,
        actorHasMedicationAuthority: false,
      }),
    ).toBe('medication_authority_required')
    expect(
      farm.checkTickGuards({
        requiresMedicationAuthority: true,
        actorHasMedicationAuthority: false,
      }),
    ).toBeNull()
  })
})

describe('buildDeskApp SSR HTML & slot composition', () => {
  it('renders feature slots only for active modules and HTML-escapes organisation names', async () => {
    let settings = { ...FARM_SHAPE, weather: true }
    const app = buildDeskApp(() => ({
      organisation: 'Oak <script>alert(1)</script> Farm',
      pipeline: pipelineFor(settings),
      scopes: DOMAIN_SCOPES,
    }))

    const homeFarm = await app.request('http://barn.invalid/')
    const homeFarmHtml = await homeFarm.text()
    expect(homeFarm.status).toBe(200)
    expect(homeFarmHtml).toContain('Oak &lt;script&gt;alert(1)&lt;/script&gt; Farm')
    expect(homeFarmHtml).not.toContain('<script>alert(1)</script>')
    expect(homeFarmHtml).not.toContain('data-feature="board"')

    const thresholdsWeatherOnly = await (
      await app.request('http://barn.invalid/admin/thresholds')
    ).text()
    expect(thresholdsWeatherOnly).toContain('Organisation numbers')
    expect(thresholdsWeatherOnly).not.toContain('Per-horse thresholds')

    settings = { ...RESCUE_SHAPE }
    const thresholdsFull = await (await app.request('http://barn.invalid/admin/thresholds')).text()
    expect(thresholdsFull).toContain('Per-horse thresholds')

    settings = { ...FARM_SHAPE }
    const thresholdsOff = await app.request('http://barn.invalid/admin/thresholds')
    expect(thresholdsOff.status).toBe(404)
  })
})
