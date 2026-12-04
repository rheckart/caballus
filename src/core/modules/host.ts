/**
 * `CoreModuleHost` and `ActiveModulePipeline` (ADR 0033): compiles and runs
 * strictly feature-blind, deriving an Organisation's active capabilities,
 * navigation, HTML slots, and domain hooks exclusively from the Feature
 * modules whose Settings are enabled.
 */
import type { DomainScope } from '../../shared/domain-scopes'
import { TASK_SUBJECT_KINDS, type TaskSubjectKind } from '../../shared/materialization'
import { GROUP_NAMES, NAVIGATION_GROUPS, type NavigationGroup } from '../../shared/navigation'
import {
  ROSTER_GAPS,
  eighteenthBirthday,
  type Rosterability,
  type RosterGap,
  type VolunteerGates,
} from '../../shared/rostering'
import type { Feature, Settings } from '../../shared/settings'
import {
  SETUP_STAGE_IDS,
  evaluateSetup,
  type SetupDomainSnapshot,
  type SetupState,
  type SetupStepDependency,
  type SetupStepOwner,
} from '../../shared/setup'
import type { CloseBlocker, CloseBlockerCounts, CloseBlockerKind } from '../../shared/shift-close'
import type { ShiftPosition } from '../../shared/shifts'
import {
  STAFFING_GAPS,
  standing,
  type StaffingGap,
  type StaffingSubject,
} from '../../shared/staffing'
import type { DayString } from '../../shared/time'
import { WHITEBOARD_PANELS, type WhiteboardPanel } from '../../shared/whiteboard'
import {
  CORE_MOBILE_TABS,
  CORE_NAV_DESTINATIONS,
  DESTINATION_ORDER,
  MOBILE_TAB_ORDER,
  type CoreMobileTab,
  type CoreNavDestination,
} from './core-nav'
import type {
  CapabilityId,
  CoverGateResult,
  DeskSlotName,
  FeatureModule,
  SetupStepContribution,
  SlotRenderContext,
  TickGuardContext,
} from './types'
import type { SafeHtml } from '../html/escape'

const CORE_TASK_SUBJECTS: readonly TaskSubjectKind[] = ['space', 'rescue']
const CORE_WHITEBOARD_PANELS: readonly WhiteboardPanel[] = ['hay', 'contacts', 'rules']
const CORE_VOLUNTEER_TABS: readonly string[] = ['details', 'roles', 'departure']
const VOLUNTEER_TAB_ORDER: readonly string[] = ['details', 'paperwork', 'roles', 'departure']
const CORE_VOLUNTEER_KPIS: readonly string[] = ['flagged', 'total']
const VOLUNTEER_KPI_ORDER: readonly string[] = ['awaiting_orientation', 'flagged', 'total']
const CORE_VOLUNTEER_BULK_ACTIONS: readonly string[] = ['role']
const VOLUNTEER_BULK_ORDER: readonly string[] = [
  'orientation',
  'release',
  'role',
  'medication_on',
  'medication_off',
  'sms_off',
]
const CLOSE_BLOCKER_ORDER: readonly CloseBlockerKind[] = [
  'unsent_work',
  'open_attendance',
  'undispositioned_observation',
]

export interface ShellDestination {
  readonly to: string
  readonly label: string
  readonly group: NavigationGroup
}

export interface ShellNavigationGroup {
  readonly group: NavigationGroup
  readonly name: string
  readonly destinations: readonly ShellDestination[]
}

export class CoreModuleHost {
  private readonly modules: FeatureModule[] = []

  register(module: FeatureModule): this {
    if (this.modules.some((existing) => existing.id === module.id)) {
      throw new Error(`Feature module "${module.id}" is already registered.`)
    }
    this.modules.push(module)
    return this
  }

  registeredModules(): readonly FeatureModule[] {
    return this.modules
  }

  activeModules(orgSettings: Settings): readonly FeatureModule[] {
    return this.modules.filter((module) => module.settings.some((setting) => orgSettings[setting]))
  }

  forSettings(orgSettings: Settings): ActiveModulePipeline {
    return new ActiveModulePipeline(orgSettings, this.activeModules(orgSettings))
  }
}

export class ActiveModulePipeline {
  readonly activeFeatures: readonly Feature[]
  private readonly activeSet: ReadonlySet<Feature>
  private readonly capabilities: ReadonlySet<CapabilityId>

  constructor(
    readonly orgSettings: Settings,
    readonly modules: readonly FeatureModule[],
  ) {
    this.activeFeatures = modules.map((module) => module.id)
    this.activeSet = new Set(this.activeFeatures)

    const caps = new Set<CapabilityId>()
    for (const module of modules) {
      for (const item of module.capabilities ?? []) {
        if (item.enabledWhen === undefined || item.enabledWhen(orgSettings)) {
          caps.add(item.id)
        }
      }
    }
    this.capabilities = caps
  }

  isFeatureActive(feature: Feature): boolean {
    return this.activeSet.has(feature)
  }

  hasCapability(capability: CapabilityId): boolean {
    return this.capabilities.has(capability)
  }

  navigationFor(heldScopes: readonly DomainScope[]): readonly ShellNavigationGroup[] {
    const holds = new Set(heldScopes)
    const byPath = new Map<string, CoreNavDestination>()

    for (const dest of CORE_NAV_DESTINATIONS) {
      byPath.set(dest.to, dest)
    }
    for (const module of this.modules) {
      for (const dest of module.nav ?? []) {
        if (dest.enabledWhen !== undefined && !dest.enabledWhen(this.orgSettings)) continue
        if (!byPath.has(dest.to)) {
          byPath.set(dest.to, {
            to: dest.to,
            label: dest.label,
            group: dest.group,
            scopes: dest.scopes,
          })
        }
      }
    }

    const ordered = [...byPath.values()].sort(
      (left, right) =>
        orderIndex(DESTINATION_ORDER, left.to) - orderIndex(DESTINATION_ORDER, right.to),
    )

    return NAVIGATION_GROUPS.flatMap((group) => {
      const destinations = ordered
        .filter(
          (dest) =>
            dest.group === group &&
            (dest.scopes.length === 0 || dest.scopes.some((scope) => holds.has(scope))),
        )
        .map((dest): ShellDestination => ({ to: dest.to, label: dest.label, group: dest.group }))
      return destinations.length === 0 ? [] : [{ group, name: GROUP_NAMES[group], destinations }]
    })
  }

  get mobileTabs(): readonly CoreMobileTab[] {
    const byPath = new Map<string, CoreMobileTab>()
    for (const tab of CORE_MOBILE_TABS) {
      byPath.set(tab.to, tab)
    }
    for (const module of this.modules) {
      for (const tab of module.mobileTabs ?? []) {
        if (tab.enabledWhen !== undefined && !tab.enabledWhen(this.orgSettings)) continue
        if (!byPath.has(tab.to)) {
          byPath.set(tab.to, { to: tab.to, label: tab.label })
        }
      }
    }
    return [...byPath.values()].sort(
      (left, right) =>
        orderIndex(MOBILE_TAB_ORDER, left.to) - orderIndex(MOBILE_TAB_ORDER, right.to),
    )
  }

  get allowedTaskSubjects(): readonly TaskSubjectKind[] {
    const set = new Set<TaskSubjectKind>(CORE_TASK_SUBJECTS)
    for (const module of this.modules) {
      for (const kind of module.taskSubjects ?? []) set.add(kind)
    }
    return TASK_SUBJECT_KINDS.filter((kind) => set.has(kind))
  }

  get allowedWhiteboardPanels(): readonly WhiteboardPanel[] {
    const set = new Set<WhiteboardPanel>(CORE_WHITEBOARD_PANELS)
    for (const module of this.modules) {
      for (const panel of module.whiteboardPanels ?? []) set.add(panel)
    }
    return WHITEBOARD_PANELS.filter((panel) => set.has(panel))
  }

  get volunteerTabs(): readonly string[] {
    return mergeOrdered(
      CORE_VOLUNTEER_TABS,
      this.modules.flatMap((module) => module.volunteerTabs ?? []),
      VOLUNTEER_TAB_ORDER,
      this.orgSettings,
    )
  }

  get volunteerKpis(): readonly string[] {
    return mergeOrdered(
      CORE_VOLUNTEER_KPIS,
      this.modules.flatMap((module) => module.volunteerKpis ?? []),
      VOLUNTEER_KPI_ORDER,
      this.orgSettings,
    )
  }

  get volunteerBulkActions(): readonly string[] {
    return mergeOrdered(
      CORE_VOLUNTEER_BULK_ACTIONS,
      this.modules.flatMap((module) => module.volunteerBulkActions ?? []),
      VOLUNTEER_BULK_ORDER,
      this.orgSettings,
    )
  }

  slotRenderers(slot: DeskSlotName): readonly ((ctx: SlotRenderContext) => SafeHtml)[] {
    return this.modules
      .flatMap((module) => module.slots ?? [])
      .filter((contribution) => contribution.slot === slot)
      .sort((left, right) => left.order - right.order)
      .map((contribution) => contribution.render)
  }

  rosterability(gates: VolunteerGates, today: DayString): Rosterability {
    const turnsEighteenOn =
      gates.dateOfBirth === null ? null : eighteenthBirthday(gates.dateOfBirth)
    const isMinor = turnsEighteenOn !== null && today < turnsEighteenOn
    const openGaps = new Set<RosterGap>()

    for (const module of this.modules) {
      for (const gate of module.rosterGates ?? []) {
        if (gate.isOpen({ gates, today, isMinor, orgSettings: this.orgSettings })) {
          openGaps.add(gate.gap)
        }
      }
    }

    const gaps = ROSTER_GAPS.filter((gap) => openGaps.has(gap))
    return {
      rosterable: gaps.length === 0,
      gaps,
      isMinor,
      turnsEighteenOn,
      consentIsHistorical: gates.consentedOn !== null && !isMinor,
    }
  }

  mayCover(person: {
    readonly gaps: readonly RosterGap[]
    readonly hasAccount: boolean
  }): CoverGateResult {
    const activeCoverGates = this.modules
      .map((module) => module.coverGate)
      .filter(
        (gate): gate is NonNullable<FeatureModule['coverGate']> =>
          gate !== undefined &&
          (gate.enabledWhen === undefined || gate.enabledWhen(this.orgSettings)),
      )

    if (activeCoverGates.length === 0) {
      return person.hasAccount ? { ok: true } : { ok: false, because: 'no_account' }
    }

    for (const gate of activeCoverGates) {
      const result = gate.check(person)
      if (!result.ok) return result
    }
    return { ok: true }
  }

  carriesShiftAuthority(position: ShiftPosition): boolean {
    const policies = this.modules.flatMap((module) =>
      module.shiftAuthorityPolicy === undefined ? [] : [module.shiftAuthorityPolicy],
    )
    if (policies.length === 0) return true
    return policies.every((policy) => policy(position))
  }

  staffingGaps(shift: StaffingSubject): readonly StaffingGap[] {
    const present = standing(shift.roster)
    if (present.length === 0) return ['unstaffed']

    const open = new Set<StaffingGap>()
    if (present.length < shift.targetHeadcount) {
      open.add('below_target_headcount')
    }
    for (const module of this.modules) {
      for (const contributor of module.staffingGapContributors ?? []) {
        if (contributor.evaluate(shift, present, this.orgSettings)) {
          open.add(contributor.gap)
        }
      }
    }
    return STAFFING_GAPS.filter((gap) => open.has(gap))
  }

  suggestedActingLead(shift: StaffingSubject): string | null {
    const present = standing(shift.roster)
    if (present.some((member) => this.carriesShiftAuthority(member.position))) return null

    const policies = this.modules.flatMap((module) =>
      module.actingLeadPolicy === undefined ? [] : [module.actingLeadPolicy],
    )
    const [first] = [...present].sort((left, right) => {
      for (const policy of policies) {
        const ranked = policy.rank(left, right)
        if (ranked !== 0) return ranked
      }
      if (left.since !== right.since) {
        if (left.since === null) return 1
        if (right.since === null) return -1
        return left.since < right.since ? -1 : 1
      }
      return left.volunteerId < right.volunteerId
        ? -1
        : left.volunteerId > right.volunteerId
          ? 1
          : 0
    })
    return first?.volunteerId ?? null
  }

  closeBlockers(counts: CloseBlockerCounts): readonly CloseBlocker[] {
    const byKind = new Map<CloseBlockerKind, number>()
    if (counts.unsentCount > 0) byKind.set('unsent_work', counts.unsentCount)
    if (counts.undispositionedObservationCount > 0) {
      byKind.set('undispositioned_observation', counts.undispositionedObservationCount)
    }

    for (const module of this.modules) {
      for (const contributor of module.closeBlockerContributors ?? []) {
        const count = contributor.evaluate(counts, this.orgSettings)
        if (count > 0) byKind.set(contributor.kind, count)
      }
    }

    return CLOSE_BLOCKER_ORDER.flatMap((kind) => {
      const count = byKind.get(kind)
      return count !== undefined && count > 0 ? [{ kind, count }] : []
    })
  }

  get observationAttachmentMode(): 'attendance' | 'shift' {
    for (const module of this.modules) {
      if (module.observationAttachmentPolicy !== undefined) {
        return module.observationAttachmentPolicy.mode
      }
    }
    return 'shift'
  }

  get includesHorseMaterialization(): boolean {
    return this.modules.some((module) =>
      (module.materializationContributors ?? []).some((contrib) => contrib.includesHorses),
    )
  }

  get includesFeedScheduleMaterialization(): boolean {
    return this.modules.some((module) =>
      (module.materializationContributors ?? []).some((contrib) => contrib.includesFeedSchedules),
    )
  }

  get evaluatesWeatherConditions(): boolean {
    return this.modules.some(
      (module) => module.conditionEvaluator?.evaluateWeatherConditions === true,
    )
  }

  checkTickGuards(ctx: TickGuardContext): string | null {
    for (const module of this.modules) {
      for (const guard of module.tickGuards ?? []) {
        const refusal = guard.check(ctx)
        if (refusal !== null) return refusal
      }
    }
    return null
  }

  get setupSteps(): readonly SetupStepContribution[] {
    const byId = new Map<string, SetupStepContribution>()

    for (const module of this.modules) {
      for (const step of module.setupSteps ?? []) {
        if (step.enabledWhen !== undefined && !step.enabledWhen(this.orgSettings)) continue
        const existing = byId.get(step.id)
        if (existing === undefined) {
          byId.set(step.id, {
            ...step,
            owners: step.owners ?? [step.owner],
          })
        } else {
          byId.set(step.id, {
            ...existing,
            owners: mergeUnique<SetupStepOwner>(
              existing.owners ?? [existing.owner],
              step.owners ?? [step.owner],
            ),
            requiredScopes: mergeUnique<DomainScope>(existing.requiredScopes, step.requiredScopes),
            dependsOn: mergeDependencies(existing.dependsOn, step.dependsOn),
            skippable: existing.skippable && step.skippable,
            requiredForReadiness: existing.requiredForReadiness || step.requiredForReadiness,
            order: Math.min(existing.order, step.order),
          })
        }
      }
    }

    return [...byId.values()].sort((left, right) => {
      const stageDelta = SETUP_STAGE_IDS.indexOf(left.stage) - SETUP_STAGE_IDS.indexOf(right.stage)
      if (stageDelta !== 0) return stageDelta
      return left.order - right.order
    })
  }

  evaluateSetup(snapshot: SetupDomainSnapshot, heldScopes: readonly DomainScope[]): SetupState {
    return evaluateSetup({
      featureSteps: this.setupSteps,
      snapshot,
      settings: this.orgSettings,
      heldScopes,
      context: {
        includesFeedScheduleWork: this.includesFeedScheduleMaterialization,
        allowedWhiteboardPanels: this.allowedWhiteboardPanels,
      },
    })
  }
}

function mergeUnique<T>(first: readonly T[], second: readonly T[]): readonly T[] {
  const result: T[] = []
  for (const item of [...first, ...second]) {
    if (!result.includes(item)) result.push(item)
  }
  return result
}

function mergeDependencies(
  first: readonly SetupStepDependency[],
  second: readonly SetupStepDependency[],
): readonly SetupStepDependency[] {
  const byId = new Map<string, SetupStepDependency>()
  for (const dep of [...first, ...second]) {
    if (!byId.has(dep.stepId)) byId.set(dep.stepId, dep)
  }
  return [...byId.values()]
}

function orderIndex(order: readonly string[], item: string): number {
  const index = order.indexOf(item)
  return index === -1 ? Number.MAX_SAFE_INTEGER : index
}

function mergeOrdered<T extends string>(
  base: readonly T[],
  contributions: readonly {
    readonly id: T
    readonly enabledWhen?: (orgSettings: Settings) => boolean
  }[],
  order: readonly T[],
  orgSettings: Settings,
): readonly T[] {
  const merged = new Set<T>(base)
  for (const item of contributions) {
    if (item.enabledWhen === undefined || item.enabledWhen(orgSettings)) {
      merged.add(item.id)
    }
  }
  return [...merged].sort((left, right) => orderIndex(order, left) - orderIndex(order, right))
}
