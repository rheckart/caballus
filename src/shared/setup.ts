/**
 * Pure Organisation Setup readiness, dependency resolution, and evaluation
 * engine (ADR 0034).
 *
 * Strictly feature-blind (ADR 0033): this module NEVER imports from
 * `src/features/*` and NEVER inspects individual `settings.<feature>` flags.
 * Core universal steps live here; active Feature steps are injected by
 * `CoreModuleHost` / `ActiveModulePipeline`.
 *
 * Vocabulary (CONTEXT.md + ADR 0034): this capability is always **Organisation
 * Setup** (`/setup`), never "Orientation" (a rescue intake event for a Worker).
 */
import type { DomainScope } from './domain-scopes'
import type { Feature, Settings } from './settings'
import type { WhiteboardPanel } from './whiteboard'

/** The four sequential Organisation Setup stages from ADR 0034. */
export const SETUP_STAGE_IDS = ['how_you_work', 'basics', 'people_and_schedule', 'dry_run'] as const

export type SetupStageId = (typeof SETUP_STAGE_IDS)[number]

export const SETUP_STAGE_TITLES: Readonly<Record<SetupStageId, string>> = {
  how_you_work: '1. How you work',
  basics: '2. Basics',
  people_and_schedule: '3. People & schedule',
  dry_run: '4. Dry run',
}

/**
 * Domain Scopes that qualify an Officer to run Organisation Setup (ADR 0034
 * Section 2, honoring ADR 0026). Plain Workers never see `/setup` or setup
 * progress chrome.
 */
export const SETUP_CAPABLE_SCOPES = [
  'grants',
  'roster',
  'horse_care',
] as const satisfies readonly DomainScope[]

export type SetupCapableScope = (typeof SETUP_CAPABLE_SCOPES)[number]

export function isSetupCapable(heldScopes: readonly DomainScope[]): boolean {
  return heldScopes.some((scope) =>
    (SETUP_CAPABLE_SCOPES as readonly DomainScope[]).includes(scope),
  )
}

/**
 * Explicit one-tap starter Shift Type suggestions for organisations starting
 * with zero Shift Types (such as `--shape farm`). Never pre-inserted into
 * operational tables — each creates a real, user-confirmed Shift Type via the
 * standard Shift Types API (ADR 0034).
 */
export interface StarterShiftTypeSuggestion {
  readonly name: string
  readonly description: string
}

export const FARM_STARTER_SHIFT_TYPES: readonly StarterShiftTypeSuggestion[] = [
  { name: 'Morning Chores', description: 'Daily morning turnout, water, and barn chores' },
  { name: 'Evening Feed', description: 'Evening feed, water check, and bring-in' },
  { name: 'Midday Check', description: 'Quick midday water and fence check' },
]

export type SetupStepOwner = 'core' | Feature

export type SetupStepMode = 'inline' | 'deep_link'

export type SetupStepStatus = 'complete' | 'skipped' | 'blocked' | 'available'

export interface SetupStepDependency {
  readonly stepId: string
  readonly reason: string
}

/**
 * Live domain table counts and infrastructure facts queried from the
 * Organisation's database and `RESCUES` configuration. Setup completion is
 * derived purely from these live facts rather than a separate wizard checklist
 * table (ADR 0034 Section 1).
 */
export interface SetupDomainSnapshot {
  readonly activeShiftTypeCount: number
  readonly activeSpaceCount: number
  readonly taskCount: number
  readonly contactCount: number
  readonly hasPinnedBoss: boolean
  readonly standingRuleCount: number
  readonly activeWorkerCount: number
  readonly reachableWorkerCount: number
  readonly releaseVersionCount: number
  readonly activeProductCount: number
  readonly activeHorseCount: number
  readonly horsesWithFeedScheduleCount: number
  readonly hasBarnCoordinates: boolean
  readonly defaultThresholdCount: number
  readonly suppliesReadingCount: number
  readonly boardTokenConfigured: boolean
  readonly smsSenderConfigured: boolean
  readonly activeShiftPatternCount: number
  readonly upcomingShiftCount: number
  readonly hasAnyShift: boolean
  readonly hasClosedShift: boolean
  readonly nextUpcomingShiftId: string | null
  /** Optional audit-derived fact: true once an Officer has audited/adjusted a Setting. */
  readonly hasSettingsAuditEntry?: boolean
  /** Optional audit-derived fact: true once at least one Whiteboard Read has run. */
  readonly hasWhiteboardRead?: boolean
  readonly setupDismissedAt: number | null
  readonly setupDismissedBy: string | null
  readonly setupSkippedSteps: readonly string[]
}

/**
 * Feature-blind capability facts supplied by `ActiveModulePipeline` so Core
 * setup logic never inspects `settings.<feature>` directly (ADR 0033).
 */
export interface SetupEvaluationContext {
  readonly includesFeedScheduleWork: boolean
  readonly allowedWhiteboardPanels: readonly WhiteboardPanel[]
}

export interface SetupStepEvaluationResult {
  readonly completed: boolean
  readonly summary: string | null
  readonly blockedReason?: string | null
  readonly to?: string
}

export interface SetupStepDefinition {
  readonly id: string
  readonly stage: SetupStageId
  readonly title: string
  readonly description: string
  readonly owner: SetupStepOwner
  /** All owners contributing this step (shared prerequisites carry multiple owners). */
  readonly owners?: readonly SetupStepOwner[]
  readonly requiredScopes: readonly DomainScope[]
  readonly dependsOn: readonly SetupStepDependency[]
  /**
   * Whether this step may be skipped ("Not right now") when no active step
   * depends on it and it is not required for operational readiness.
   */
  readonly skippable: boolean
  readonly requiredForReadiness: boolean
  readonly mode: SetupStepMode
  readonly to: string
  readonly order: number
  readonly enabledWhen?: (orgSettings: Settings) => boolean
  readonly evaluate: (
    snapshot: SetupDomainSnapshot,
    settings: Settings,
    context: SetupEvaluationContext,
  ) => SetupStepEvaluationResult
}

export interface EvaluatedSetupStep {
  readonly id: string
  readonly stage: SetupStageId
  readonly title: string
  readonly description: string
  readonly owner: SetupStepOwner
  readonly owners: readonly SetupStepOwner[]
  readonly requiredScopes: readonly DomainScope[]
  readonly canAct: boolean
  readonly mode: SetupStepMode
  readonly to: string
  readonly skippable: boolean
  readonly requiredForReadiness: boolean
  readonly status: SetupStepStatus
  readonly completed: boolean
  readonly skipped: boolean
  readonly blocked: boolean
  readonly blockedReasons: readonly string[]
  readonly dependsOn: readonly SetupStepDependency[]
  readonly summary: string | null
}

export interface EvaluatedSetupStage {
  readonly id: SetupStageId
  readonly title: string
  readonly steps: readonly EvaluatedSetupStep[]
}

export interface SetupRemainingStep {
  readonly id: string
  readonly title: string
  readonly stage: SetupStageId
  readonly to: string
}

export interface SetupState {
  readonly isOperationallyReady: boolean
  readonly shouldRedirectToSetup: boolean
  readonly showSetupCard: boolean
  readonly hasClosedShift: boolean
  readonly dismissedAt: number | null
  readonly dismissedBy: string | null
  readonly skippedSteps: readonly string[]
  readonly completedCount: number
  readonly skippedCount: number
  readonly totalCount: number
  readonly remainingSteps: readonly SetupRemainingStep[]
  readonly nextUpcomingShiftId: string | null
  readonly starterShiftTypeSuggestions: readonly StarterShiftTypeSuggestion[]
  readonly stages: readonly EvaluatedSetupStage[]
  readonly steps: readonly EvaluatedSetupStep[]
}

export type SkipStepValidation =
  | { readonly ok: true; readonly step: EvaluatedSetupStep }
  | { readonly ok: false; readonly because: 'setup_step_not_found' | 'setup_step_not_skippable' }

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralWord}`
}

/**
 * Core universal Organisation Setup steps (ADR 0034 Section 3).
 *
 * Notice how `tasks` and `whiteboard_read` adapt strictly through
 * `SetupEvaluationContext` (derived from `ActiveModulePipeline`), never by
 * branching on individual `settings.<feature>` properties (ADR 0033).
 */
export function coreSetupSteps(context: SetupEvaluationContext): readonly SetupStepDefinition[] {
  const tasksRequiredForReadiness = !context.includesFeedScheduleWork
  const whiteboardPanels = context.allowedWhiteboardPanels.join(', ')

  return [
    {
      id: 'organisation_details',
      stage: 'how_you_work',
      title: 'Review Organisation details, timezone & active Features',
      description:
        'Confirm your Organisation name, timezone, and active Features — adjust beyond the initial rescue or farm preset anytime.',
      owner: 'core',
      requiredScopes: ['grants'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'inline',
      to: '/admin/settings',
      order: 10,
      evaluate: (snapshot) => ({
        completed: snapshot.hasSettingsAuditEntry === true,
        summary:
          snapshot.hasSettingsAuditEntry === true
            ? 'Active Features reviewed'
            : 'Review timezone and active Features',
      }),
    },
    {
      id: 'whiteboard_read',
      stage: 'basics',
      title: 'Read the whiteboard',
      description: `Fast path: photograph your barn whiteboard panels (${whiteboardPanels}) to populate records in minutes.`,
      owner: 'core',
      requiredScopes: ['horse_care', 'roster'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/whiteboard-read',
      order: 100,
      evaluate: (snapshot) => ({
        completed: snapshot.hasWhiteboardRead === true,
        summary:
          snapshot.hasWhiteboardRead === true
            ? 'Whiteboard Read imported'
            : `Optional shortcut (${whiteboardPanels})`,
      }),
    },
    {
      id: 'shift_types',
      stage: 'basics',
      title: 'Name your Shift Types',
      description:
        'Define the kinds of Shifts your Organisation runs (such as Morning Chores or Feed AM).',
      owner: 'core',
      requiredScopes: ['roster'],
      dependsOn: [],
      skippable: false,
      requiredForReadiness: true,
      mode: 'inline',
      to: '/admin/shift-types',
      order: 110,
      evaluate: (snapshot) => ({
        completed: snapshot.activeShiftTypeCount >= 1,
        summary:
          snapshot.activeShiftTypeCount >= 1
            ? `${plural(snapshot.activeShiftTypeCount, 'active Shift Type')}`
            : 'No Shift Types yet',
      }),
    },
    {
      id: 'spaces',
      stage: 'basics',
      title: 'Add Spaces',
      description: 'Name stalls, paddocks, pastures, or barns where work happens or horses live.',
      owner: 'core',
      requiredScopes: ['horse_care'],
      dependsOn: [],
      // Optional/skippable for Organisation-wide-only chore farms; automatically
      // becomes non-skippable whenever an active Feature step (such as
      // `horses_and_feed`) declares a dependency on `spaces`.
      skippable: true,
      requiredForReadiness: false,
      mode: 'inline',
      to: '/admin/spaces',
      order: 120,
      evaluate: (snapshot) => ({
        completed: snapshot.activeSpaceCount >= 1,
        summary:
          snapshot.activeSpaceCount >= 1
            ? `${plural(snapshot.activeSpaceCount, 'active Space')}`
            : 'No Spaces yet',
      }),
    },
    {
      id: 'tasks',
      stage: 'basics',
      title: 'Create Tasks / Chores',
      description: 'Add Organisation-wide or per-Space Tasks that Workers tick on each Shift.',
      owner: 'core',
      requiredScopes: ['horse_care'],
      dependsOn: [],
      // Required for operational readiness unless active horse feeding work
      // carries daily care work.
      skippable: !tasksRequiredForReadiness,
      requiredForReadiness: tasksRequiredForReadiness,
      mode: 'inline',
      to: '/admin/tasks',
      order: 130,
      evaluate: (snapshot) => ({
        completed: snapshot.taskCount >= 1,
        summary: snapshot.taskCount >= 1 ? plural(snapshot.taskCount, 'Task') : 'No Tasks yet',
      }),
    },
    {
      id: 'contacts_and_rules',
      stage: 'basics',
      title: 'Add Contacts & pin the Boss + Standing Rules',
      description:
        'Post emergency or Boss phone numbers and the standing rules every Worker should know.',
      owner: 'core',
      requiredScopes: ['roster'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'inline',
      to: '/admin/contacts',
      order: 140,
      evaluate: (snapshot) => {
        const completed = snapshot.contactCount >= 1 || snapshot.standingRuleCount >= 1
        if (!completed) {
          return { completed: false, summary: 'No Contacts or standing rules yet' }
        }
        const parts = [
          `${plural(snapshot.contactCount, 'Contact')}${snapshot.hasPinnedBoss ? ' (Boss pinned)' : ''}`,
          plural(snapshot.standingRuleCount, 'standing rule'),
        ]
        return { completed: true, summary: parts.join(' · ') }
      },
    },
    {
      id: 'workers',
      stage: 'people_and_schedule',
      title: 'Add Workers',
      description:
        'Add the people who work at your Organisation by email address or mobile number.',
      owner: 'core',
      requiredScopes: ['roster'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'inline',
      to: '/admin/volunteers',
      order: 300,
      evaluate: (snapshot) => ({
        completed: snapshot.activeWorkerCount >= 2,
        summary: plural(snapshot.activeWorkerCount, 'active Worker'),
      }),
    },
    {
      id: 'shift_patterns',
      stage: 'people_and_schedule',
      title: 'Create first Shift Pattern & generate Shifts',
      description: 'Set up a recurring Shift Pattern and generate upcoming Shifts on the calendar.',
      owner: 'core',
      requiredScopes: ['roster'],
      dependsOn: [{ stepId: 'shift_types', reason: 'Name at least one Shift Type first' }],
      skippable: false,
      requiredForReadiness: true,
      mode: 'deep_link',
      to: '/admin/shift-patterns',
      order: 310,
      evaluate: (snapshot) => {
        const completed = snapshot.activeShiftPatternCount >= 1 || snapshot.upcomingShiftCount >= 1
        return {
          completed,
          summary: completed
            ? `${plural(snapshot.activeShiftPatternCount, 'Shift Pattern')} · ${plural(snapshot.upcomingShiftCount, 'upcoming Shift')}`
            : 'No Shift Patterns or upcoming Shifts yet',
        }
      },
    },
    {
      id: 'dry_run_shift',
      stage: 'dry_run',
      title: 'Preview your first Shift Work Surface',
      description:
        'Open an upcoming Shift on the Work Surface to see the checklist and roster as your team will.',
      owner: 'core',
      requiredScopes: ['roster', 'horse_care', 'grants'],
      dependsOn: [
        {
          stepId: 'shift_patterns',
          reason: 'Create a Shift Pattern and generate an upcoming Shift first',
        },
      ],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/shifts',
      order: 400,
      evaluate: (snapshot) => {
        const to =
          snapshot.nextUpcomingShiftId !== null
            ? `/shifts/${snapshot.nextUpcomingShiftId}`
            : '/shifts'
        if (snapshot.hasClosedShift) {
          return { completed: true, summary: 'First Shift completed', to }
        }
        if (snapshot.nextUpcomingShiftId !== null) {
          return {
            completed: false,
            summary: 'Ready to preview your next upcoming Shift',
            to,
          }
        }
        return {
          completed: false,
          summary: 'Generate an upcoming Shift first',
          blockedReason: 'Generate at least one upcoming Shift to preview its Work Surface',
          to,
        }
      },
    },
  ]
}

/**
 * Operational readiness bar from ADR 0034 Section 2:
 * - >= 1 non-retired Shift Type
 * - >= 1 active Task OR enabled horse_records feeding work
 * - >= 1 active Shift Pattern OR upcoming Shift
 */
export function isOperationallyReady(
  snapshot: SetupDomainSnapshot,
  context: Pick<SetupEvaluationContext, 'includesFeedScheduleWork'>,
): boolean {
  const hasShiftType = snapshot.activeShiftTypeCount >= 1
  const hasWork =
    snapshot.taskCount >= 1 ||
    (context.includesFeedScheduleWork && snapshot.horsesWithFeedScheduleCount >= 1)
  const hasSchedule = snapshot.activeShiftPatternCount >= 1 || snapshot.upcomingShiftCount >= 1
  return hasShiftType && hasWork && hasSchedule
}

/**
 * Whether `/` should redirect straight to `/setup` (ADR 0034 Section 2).
 *
 * Strictly gated on `hasClosedShift === false && setupDismissedAt === null` so
 * established live Organisations are NEVER hijacked away from active barn Shifts.
 */
export function shouldRedirectHomeToSetup(params: {
  readonly heldScopes: readonly DomainScope[]
  readonly isOperationallyReady: boolean
  readonly hasClosedShift: boolean
  readonly setupDismissedAt: number | null
}): boolean {
  return (
    isSetupCapable(params.heldScopes) &&
    !params.isOperationallyReady &&
    !params.hasClosedShift &&
    params.setupDismissedAt === null
  )
}

/**
 * Whether `/` should render the compact dismissible progress card in Core's
 * `home_setup` slot (ADR 0034 Section 2).
 */
export function showHomeSetupCard(params: {
  readonly heldScopes: readonly DomainScope[]
  readonly isOperationallyReady: boolean
  readonly setupDismissedAt: number | null
  readonly remainingStepCount: number
}): boolean {
  return (
    isSetupCapable(params.heldScopes) &&
    params.isOperationallyReady &&
    params.setupDismissedAt === null &&
    params.remainingStepCount > 0
  )
}

/**
 * Validates whether an optional setup step may be skipped (`POST /setup/skip`).
 * Prerequisite steps and readiness-required steps CANNOT be skipped (ADR 0034).
 */
export function validateSkipStep(
  stepId: string,
  steps: readonly EvaluatedSetupStep[],
): SkipStepValidation {
  const step = steps.find((candidate) => candidate.id === stepId)
  if (step === undefined) return { ok: false, because: 'setup_step_not_found' }
  if (!step.skippable) return { ok: false, because: 'setup_step_not_skippable' }
  return { ok: true, step }
}

/**
 * Evaluates all Core + active Feature setup steps against live domain facts,
 * resolves dependency blocks (ADR 0011), computes prerequisite skip locks, and
 * derives operational readiness + Home behavior flags (ADR 0034).
 */
export function evaluateSetup(params: {
  readonly featureSteps: readonly SetupStepDefinition[]
  readonly snapshot: SetupDomainSnapshot
  readonly settings: Settings
  readonly heldScopes: readonly DomainScope[]
  readonly context: SetupEvaluationContext
}): SetupState {
  const { featureSteps, snapshot, settings, heldScopes, context } = params
  const heldSet = new Set<DomainScope>(heldScopes)
  const skippedSet = new Set<string>(snapshot.setupSkippedSteps)

  // Merge Core universal steps and active Feature steps, preserving stage order.
  const combinedById = new Map<string, SetupStepDefinition>()
  for (const step of [...coreSetupSteps(context), ...featureSteps]) {
    if (step.enabledWhen !== undefined && !step.enabledWhen(settings)) continue
    if (!combinedById.has(step.id)) {
      combinedById.set(step.id, {
        ...step,
        owners: step.owners ?? [step.owner],
      })
    }
  }

  const allDefs = [...combinedById.values()].sort((left, right) => {
    const stageDelta = SETUP_STAGE_IDS.indexOf(left.stage) - SETUP_STAGE_IDS.indexOf(right.stage)
    if (stageDelta !== 0) return stageDelta
    return left.order - right.order
  })

  // Any step depended on by another active step is a prerequisite and CANNOT be skipped.
  const prerequisiteIds = new Set<string>()
  for (const def of allDefs) {
    for (const dep of def.dependsOn) {
      if (combinedById.has(dep.stepId)) {
        prerequisiteIds.add(dep.stepId)
      }
    }
  }

  // Pass 1: evaluate live completion facts for every active step.
  const rawResults = new Map<string, SetupStepEvaluationResult>()
  for (const def of allDefs) {
    rawResults.set(def.id, def.evaluate(snapshot, settings, context))
  }

  // Pass 2: resolve unmet prerequisites, skip locks, and actor capability.
  const steps: EvaluatedSetupStep[] = allDefs.map((def) => {
    const result = rawResults.get(def.id)!
    const activeDependsOn = def.dependsOn.filter((dep) => combinedById.has(dep.stepId))
    const effectiveSkippable =
      def.skippable && !def.requiredForReadiness && !prerequisiteIds.has(def.id)

    const unmetDependencyReasons = activeDependsOn
      .filter((dep) => !rawResults.get(dep.stepId)?.completed)
      .map((dep) => dep.reason)

    const blockedReasons: string[] = result.completed
      ? []
      : [
          ...unmetDependencyReasons,
          ...(result.blockedReason !== undefined &&
          result.blockedReason !== null &&
          result.blockedReason !== '' &&
          !unmetDependencyReasons.includes(result.blockedReason)
            ? [result.blockedReason]
            : []),
        ]

    const completed = result.completed
    const skipped = !completed && effectiveSkippable && skippedSet.has(def.id)
    const blocked = !completed && !skipped && blockedReasons.length > 0
    const status: SetupStepStatus = completed
      ? 'complete'
      : skipped
        ? 'skipped'
        : blocked
          ? 'blocked'
          : 'available'

    const canAct =
      def.requiredScopes.length === 0 || def.requiredScopes.some((scope) => heldSet.has(scope))

    return {
      id: def.id,
      stage: def.stage,
      title: def.title,
      description: def.description,
      owner: def.owner,
      owners: def.owners ?? [def.owner],
      requiredScopes: def.requiredScopes,
      canAct,
      mode: def.mode,
      to: result.to ?? def.to,
      skippable: effectiveSkippable,
      requiredForReadiness: def.requiredForReadiness,
      status,
      completed,
      skipped,
      blocked,
      blockedReasons,
      dependsOn: activeDependsOn,
      summary: result.summary,
    }
  })

  const stages: EvaluatedSetupStage[] = SETUP_STAGE_IDS.map((stageId) => ({
    id: stageId,
    title: SETUP_STAGE_TITLES[stageId],
    steps: steps.filter((step) => step.stage === stageId),
  })).filter((stage) => stage.steps.length > 0)

  const ready = isOperationallyReady(snapshot, context)
  const remainingSteps: SetupRemainingStep[] = steps
    .filter((step) => !step.completed && !step.skipped)
    .map((step) => ({ id: step.id, title: step.title, stage: step.stage, to: step.to }))

  const completedCount = steps.filter((step) => step.completed).length
  const skippedCount = steps.filter((step) => step.skipped).length

  return {
    isOperationallyReady: ready,
    shouldRedirectToSetup: shouldRedirectHomeToSetup({
      heldScopes,
      isOperationallyReady: ready,
      hasClosedShift: snapshot.hasClosedShift,
      setupDismissedAt: snapshot.setupDismissedAt,
    }),
    showSetupCard: showHomeSetupCard({
      heldScopes,
      isOperationallyReady: ready,
      setupDismissedAt: snapshot.setupDismissedAt,
      remainingStepCount: remainingSteps.length,
    }),
    hasClosedShift: snapshot.hasClosedShift,
    dismissedAt: snapshot.setupDismissedAt,
    dismissedBy: snapshot.setupDismissedBy,
    skippedSteps: [...snapshot.setupSkippedSteps],
    completedCount,
    skippedCount,
    totalCount: steps.length,
    remainingSteps,
    nextUpcomingShiftId: snapshot.nextUpcomingShiftId,
    starterShiftTypeSuggestions:
      snapshot.activeShiftTypeCount === 0 ? FARM_STARTER_SHIFT_TYPES : [],
    stages,
    steps,
  }
}
