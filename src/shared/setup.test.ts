import { describe, expect, it } from 'vitest'

import {
  FARM_STARTER_SHIFT_TYPES,
  SETUP_STAGE_IDS,
  SETUP_STAGE_TITLES,
  evaluateSetup,
  isOperationallyReady,
  isSetupCapable,
  shouldRedirectHomeToSetup,
  showHomeSetupCard,
  validateSkipStep,
  type SetupDomainSnapshot,
  type SetupStepDefinition,
} from './setup'
import { FARM_SHAPE, RESCUE_SHAPE } from './settings'

function emptySnapshot(overrides: Partial<SetupDomainSnapshot> = {}): SetupDomainSnapshot {
  return {
    activeShiftTypeCount: 0,
    activeSpaceCount: 0,
    taskCount: 0,
    contactCount: 0,
    hasPinnedBoss: false,
    standingRuleCount: 0,
    activeWorkerCount: 1,
    reachableWorkerCount: 0,
    releaseVersionCount: 0,
    activeProductCount: 0,
    activeHorseCount: 0,
    horsesWithFeedScheduleCount: 0,
    hasBarnCoordinates: false,
    defaultThresholdCount: 0,
    suppliesReadingCount: 0,
    boardTokenConfigured: false,
    smsSenderConfigured: false,
    activeShiftPatternCount: 0,
    upcomingShiftCount: 0,
    hasAnyShift: false,
    hasClosedShift: false,
    nextUpcomingShiftId: null,
    hasSettingsAuditEntry: false,
    hasWhiteboardRead: false,
    setupDismissedAt: null,
    setupDismissedBy: null,
    setupSkippedSteps: [],
    ...overrides,
  }
}

const FARM_CONTEXT = {
  includesFeedScheduleWork: false,
  allowedWhiteboardPanels: ['hay', 'contacts', 'rules'] as const,
}

const RESCUE_CONTEXT = {
  includesFeedScheduleWork: true,
  allowedWhiteboardPanels: ['grid', 'hay', 'contacts', 'rules'] as const,
}

describe('isSetupCapable', () => {
  it('allows grants, roster, and horse_care Officers and rejects plain Workers and other scopes', () => {
    expect(isSetupCapable(['grants'])).toBe(true)
    expect(isSetupCapable(['roster'])).toBe(true)
    expect(isSetupCapable(['horse_care'])).toBe(true)
    expect(isSetupCapable(['maintenance', 'roster'])).toBe(true)

    expect(isSetupCapable([])).toBe(false)
    expect(isSetupCapable(['supplies'])).toBe(false)
    expect(isSetupCapable(['maintenance'])).toBe(false)
  })
})

describe('isOperationallyReady', () => {
  it('requires ShiftType + Task + (ShiftPattern or upcoming Shift) on a chore-only farm', () => {
    expect(isOperationallyReady(emptySnapshot(), FARM_CONTEXT)).toBe(false)
    expect(
      isOperationallyReady(emptySnapshot({ activeShiftTypeCount: 1, taskCount: 1 }), FARM_CONTEXT),
    ).toBe(false)
    expect(
      isOperationallyReady(
        emptySnapshot({ activeShiftTypeCount: 1, activeShiftPatternCount: 1 }),
        FARM_CONTEXT,
      ),
    ).toBe(false)
    // Stale feed schedule rows do NOT count when horse_records feeding work is disabled.
    expect(
      isOperationallyReady(
        emptySnapshot({
          activeShiftTypeCount: 1,
          horsesWithFeedScheduleCount: 5,
          activeShiftPatternCount: 1,
        }),
        FARM_CONTEXT,
      ),
    ).toBe(false)

    expect(
      isOperationallyReady(
        emptySnapshot({ activeShiftTypeCount: 1, taskCount: 1, activeShiftPatternCount: 1 }),
        FARM_CONTEXT,
      ),
    ).toBe(true)
    expect(
      isOperationallyReady(
        emptySnapshot({ activeShiftTypeCount: 1, taskCount: 1, upcomingShiftCount: 1 }),
        FARM_CONTEXT,
      ),
    ).toBe(true)
  })

  it('accepts enabled horse feeding work in place of Tasks when horse_records is active', () => {
    expect(
      isOperationallyReady(
        emptySnapshot({
          activeShiftTypeCount: 1,
          taskCount: 0,
          horsesWithFeedScheduleCount: 1,
          upcomingShiftCount: 1,
        }),
        RESCUE_CONTEXT,
      ),
    ).toBe(true)

    expect(
      isOperationallyReady(
        emptySnapshot({
          activeShiftTypeCount: 0,
          horsesWithFeedScheduleCount: 5,
          activeShiftPatternCount: 2,
        }),
        RESCUE_CONTEXT,
      ),
    ).toBe(false)
  })
})

describe('Home redirect and setup card rules (ADR 0034 Section 2)', () => {
  it('redirects setup-capable Officers only before readiness, with zero closed shifts, and not dismissed', () => {
    expect(
      shouldRedirectHomeToSetup({
        heldScopes: ['grants'],
        isOperationallyReady: false,
        hasClosedShift: false,
        setupDismissedAt: null,
      }),
    ).toBe(true)

    // Established live Organisation NEVER redirects even if records drop below bar.
    expect(
      shouldRedirectHomeToSetup({
        heldScopes: ['grants'],
        isOperationallyReady: false,
        hasClosedShift: true,
        setupDismissedAt: null,
      }),
    ).toBe(false)

    // Dismissed Organisation NEVER redirects.
    expect(
      shouldRedirectHomeToSetup({
        heldScopes: ['grants'],
        isOperationallyReady: false,
        hasClosedShift: false,
        setupDismissedAt: 1_700_000_000,
      }),
    ).toBe(false)

    // Operationally ready Organisation lands on normal Home.
    expect(
      shouldRedirectHomeToSetup({
        heldScopes: ['grants'],
        isOperationallyReady: true,
        hasClosedShift: false,
        setupDismissedAt: null,
      }),
    ).toBe(false)

    // Plain Workers never redirect.
    expect(
      shouldRedirectHomeToSetup({
        heldScopes: [],
        isOperationallyReady: false,
        hasClosedShift: false,
        setupDismissedAt: null,
      }),
    ).toBe(false)
  })

  it('shows the compact Home card only after readiness with remaining non-skipped steps', () => {
    expect(
      showHomeSetupCard({
        heldScopes: ['roster'],
        isOperationallyReady: true,
        setupDismissedAt: null,
        remainingStepCount: 2,
      }),
    ).toBe(true)

    expect(
      showHomeSetupCard({
        heldScopes: ['roster'],
        isOperationallyReady: true,
        setupDismissedAt: null,
        remainingStepCount: 0,
      }),
    ).toBe(false)

    expect(
      showHomeSetupCard({
        heldScopes: ['roster'],
        isOperationallyReady: true,
        setupDismissedAt: 1_700_000_000,
        remainingStepCount: 2,
      }),
    ).toBe(false)

    expect(
      showHomeSetupCard({
        heldScopes: [],
        isOperationallyReady: true,
        setupDismissedAt: null,
        remainingStepCount: 2,
      }),
    ).toBe(false)
  })
})

describe('evaluateSetup & dependency / skip enforcement', () => {
  it('groups Core steps into the 4 ADR 0034 stages and blocks dependent steps with clear reasons', () => {
    const state = evaluateSetup({
      featureSteps: [],
      snapshot: emptySnapshot(),
      settings: FARM_SHAPE,
      heldScopes: ['grants', 'roster', 'horse_care'],
      context: FARM_CONTEXT,
    })

    expect(state.stages.map((s) => s.id)).toEqual([...SETUP_STAGE_IDS])
    expect(state.stages.map((s) => s.title)).toEqual(
      SETUP_STAGE_IDS.map((id) => SETUP_STAGE_TITLES[id]),
    )
    expect(state.isOperationallyReady).toBe(false)
    expect(state.shouldRedirectToSetup).toBe(true)
    expect(state.showSetupCard).toBe(false)
    expect(state.starterShiftTypeSuggestions).toEqual(FARM_STARTER_SHIFT_TYPES)

    const shiftPatterns = state.steps.find((s) => s.id === 'shift_patterns')
    expect(shiftPatterns?.blocked).toBe(true)
    expect(shiftPatterns?.status).toBe('blocked')
    expect(shiftPatterns?.blockedReasons).toEqual(['Name at least one Shift Type first'])

    const dryRun = state.steps.find((s) => s.id === 'dry_run_shift')
    expect(dryRun?.blocked).toBe(true)
    expect(dryRun?.to).toBe('/shifts')
  })

  it('unblocks Shift Patterns and Dry Run as live records appear and hides starter suggestions once a Shift Type exists', () => {
    const state = evaluateSetup({
      featureSteps: [],
      snapshot: emptySnapshot({
        activeShiftTypeCount: 1,
        taskCount: 2,
        activeShiftPatternCount: 1,
        upcomingShiftCount: 3,
        hasAnyShift: true,
        nextUpcomingShiftId: 'shift-42',
      }),
      settings: FARM_SHAPE,
      heldScopes: ['roster'],
      context: FARM_CONTEXT,
    })

    expect(state.isOperationallyReady).toBe(true)
    expect(state.shouldRedirectToSetup).toBe(false)
    expect(state.showSetupCard).toBe(true)
    expect(state.starterShiftTypeSuggestions).toEqual([])

    const shiftPatterns = state.steps.find((s) => s.id === 'shift_patterns')
    expect(shiftPatterns?.completed).toBe(true)
    expect(shiftPatterns?.blocked).toBe(false)

    const dryRun = state.steps.find((s) => s.id === 'dry_run_shift')
    expect(dryRun?.blocked).toBe(false)
    expect(dryRun?.status).toBe('available')
    expect(dryRun?.to).toBe('/shifts/shift-42')

    // Actor holds only `roster`, so `horse_care`-only steps report canAct: false.
    expect(state.steps.find((s) => s.id === 'tasks')?.canAct).toBe(false)
    expect(state.steps.find((s) => s.id === 'shift_types')?.canAct).toBe(true)
  })

  it('prevents skipping prerequisite or readiness-required steps, and dynamically locks spaces when a dependent step is active', () => {
    const farmState = evaluateSetup({
      featureSteps: [],
      snapshot: emptySnapshot({ setupSkippedSteps: ['spaces', 'contacts_and_rules'] }),
      settings: FARM_SHAPE,
      heldScopes: ['grants', 'roster', 'horse_care'],
      context: FARM_CONTEXT,
    })

    expect(validateSkipStep('shift_types', farmState.steps)).toEqual({
      ok: false,
      because: 'setup_step_not_skippable',
    })
    expect(validateSkipStep('tasks', farmState.steps)).toEqual({
      ok: false,
      because: 'setup_step_not_skippable',
    })
    expect(validateSkipStep('shift_patterns', farmState.steps)).toEqual({
      ok: false,
      because: 'setup_step_not_skippable',
    })
    expect(validateSkipStep('does_not_exist', farmState.steps)).toEqual({
      ok: false,
      because: 'setup_step_not_found',
    })
    expect(validateSkipStep('spaces', farmState.steps).ok).toBe(true)
    expect(farmState.steps.find((s) => s.id === 'spaces')?.skipped).toBe(true)

    // Now inject an active Feature step that depends on `spaces`.
    const dependentStep: SetupStepDefinition = {
      id: 'horses_and_feed',
      stage: 'basics',
      title: 'Add Horses & Feed Schedules',
      description: 'Test dependent step',
      owner: 'horse_records',
      requiredScopes: ['horse_care'],
      dependsOn: [{ stepId: 'spaces', reason: 'Add at least one Space first' }],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/horses',
      order: 170,
      evaluate: () => ({ completed: false, summary: null }),
    }

    const withHorseDep = evaluateSetup({
      featureSteps: [dependentStep],
      snapshot: emptySnapshot({ setupSkippedSteps: ['spaces'] }),
      settings: RESCUE_SHAPE,
      heldScopes: ['grants', 'roster', 'horse_care'],
      context: RESCUE_CONTEXT,
    })

    const spacesStep = withHorseDep.steps.find((s) => s.id === 'spaces')
    expect(spacesStep?.skippable).toBe(false)
    // Previously skipped `spaces` is automatically un-skipped now that it is a prerequisite.
    expect(spacesStep?.skipped).toBe(false)
    expect(validateSkipStep('spaces', withHorseDep.steps)).toEqual({
      ok: false,
      because: 'setup_step_not_skippable',
    })
  })

  it('prefers live completion over a stale skip entry', () => {
    const state = evaluateSetup({
      featureSteps: [],
      snapshot: emptySnapshot({
        contactCount: 1,
        setupSkippedSteps: ['contacts_and_rules'],
      }),
      settings: FARM_SHAPE,
      heldScopes: ['roster'],
      context: FARM_CONTEXT,
    })

    const contacts = state.steps.find((s) => s.id === 'contacts_and_rules')
    expect(contacts?.completed).toBe(true)
    expect(contacts?.skipped).toBe(false)
    expect(contacts?.status).toBe('complete')
  })

  it('never uses forbidden vocabulary ("Orientation" or "Onboarding") for Organisation Setup', () => {
    const state = evaluateSetup({
      featureSteps: [],
      snapshot: emptySnapshot(),
      settings: FARM_SHAPE,
      heldScopes: ['grants', 'roster', 'horse_care'],
      context: FARM_CONTEXT,
    })

    const copy = [
      ...state.stages.map((s) => s.title),
      ...state.steps.flatMap((s) => [s.title, s.description, s.summary ?? '', ...s.blockedReasons]),
    ].join('\n')

    expect(copy).not.toMatch(/orientation|onboarding/i)
  })
})
