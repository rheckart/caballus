/**
 * Feature-blind contract between Core and additive vertical-slice Feature
 * modules (ADR 0033).
 *
 * Core code imports only from this file and `./host`; Core NEVER imports from
 * `src/features/*` and NEVER inspects individual `settings.<feature>` properties.
 */
import type { SafeHtml } from '../html/escape'
import type { DomainScope } from '../../shared/domain-scopes'
import type { TaskSubjectKind } from '../../shared/materialization'
import type { NavigationGroup } from '../../shared/navigation'
import type { RosterGap, VolunteerGates } from '../../shared/rostering'
import type { Feature, Setting, Settings } from '../../shared/settings'
import type { SetupStepDefinition } from '../../shared/setup'
import type { CloseBlocker, CloseBlockerCounts } from '../../shared/shift-close'
import type { ShiftPosition } from '../../shared/shifts'
import type { StaffingGap, StaffingMember, StaffingSubject } from '../../shared/staffing'
import type { DayString } from '../../shared/time'
import type { WhiteboardPanel } from '../../shared/whiteboard'

export type CapabilityId =
  | 'per_horse_thresholds'
  | 'weather_conditions'
  | 'urgent_sms'
  | 'leads'
  | 'horse_records'
  | 'medication_authority'
  | 'supplies'
  | 'board'
  | 'attendance'
  | 'orientation_required'
  | 'release_required'
  | 'consent_required'

export type DeskSlotName =
  | 'home_warnings'
  | 'home_setup'
  | 'shift_roster_badges'
  | 'shift_checklist_badges'
  | 'shift_close_blockers'
  | 'volunteer_table_columns'
  | 'volunteer_detail_sections'
  | 'task_subject_options'
  | 'threshold_sections'
  | 'whiteboard_panel_options'
  | 'setup_wizard_steps'

export interface SlotRenderContext {
  readonly settings: Settings
  readonly scopes: readonly DomainScope[]
  readonly data: Readonly<Record<string, unknown>>
}

export interface SlotContribution {
  readonly slot: DeskSlotName
  readonly order: number
  readonly render: (ctx: SlotRenderContext) => SafeHtml
}

export interface NavContribution {
  readonly to: string
  readonly label: string
  readonly group: NavigationGroup
  readonly scopes: readonly DomainScope[]
  readonly enabledWhen?: (orgSettings: Settings) => boolean
}

export interface MobileTabContribution {
  readonly to: string
  readonly label: string
  readonly enabledWhen?: (orgSettings: Settings) => boolean
}

export interface RosterGateContext {
  readonly gates: VolunteerGates
  readonly today: DayString
  readonly isMinor: boolean
  readonly orgSettings: Settings
}

export interface RosterGateContribution {
  readonly gap: RosterGap
  readonly isOpen: (ctx: RosterGateContext) => boolean
}

export type CoverGateResult =
  { readonly ok: true } | { readonly ok: false; readonly because: 'no_orientation' | 'no_account' }

export interface StaffingGapContributor {
  readonly gap: StaffingGap
  readonly evaluate: (
    shift: StaffingSubject,
    present: readonly StaffingMember[],
    orgSettings: Settings,
  ) => boolean
}

export interface CloseBlockerContributor {
  readonly kind: CloseBlocker['kind']
  readonly evaluate: (counts: CloseBlockerCounts, orgSettings: Settings) => number
}

export interface TickGuardContext {
  readonly requiresMedicationAuthority: boolean
  readonly actorHasMedicationAuthority: boolean
}

export interface TickGuard {
  readonly id: string
  readonly check: (ctx: TickGuardContext) => string | null
}

export interface MaterializationContributor {
  readonly id: string
  readonly includesFeedSchedules: boolean
  readonly includesHorses: boolean
}

export interface ConditionEvaluatorContribution {
  readonly id: string
  readonly evaluateWeatherConditions: boolean
}

export interface ObservationAttachmentPolicy {
  readonly mode: 'attendance' | 'shift'
}

export interface ActingLeadPolicy {
  readonly rank: (left: StaffingMember, right: StaffingMember) => number
}

export interface ConditionalItem<T extends string> {
  readonly id: T
  readonly enabledWhen?: (orgSettings: Settings) => boolean
}

export type SetupStepContribution = SetupStepDefinition

/**
 * Extension hook implemented by Feature modules contributing Organisation Setup
 * steps (ADR 0033, ADR 0034). Disabled Features emit zero steps.
 */
export interface ISetupStepContributor {
  readonly setupSteps?: readonly SetupStepContribution[]
}

export interface FeatureModule extends ISetupStepContributor {
  readonly id: Feature
  readonly settings: readonly Setting[]
  readonly needs: readonly Feature[]
  readonly capabilities?: readonly ConditionalItem<CapabilityId>[]
  readonly nav?: readonly NavContribution[]
  readonly mobileTabs?: readonly MobileTabContribution[]
  readonly taskSubjects?: readonly TaskSubjectKind[]
  readonly whiteboardPanels?: readonly WhiteboardPanel[]
  readonly volunteerTabs?: readonly ConditionalItem<string>[]
  readonly volunteerKpis?: readonly ConditionalItem<string>[]
  readonly volunteerBulkActions?: readonly ConditionalItem<string>[]
  readonly slots?: readonly SlotContribution[]
  readonly rosterGates?: readonly RosterGateContribution[]
  readonly coverGate?: {
    readonly enabledWhen?: (orgSettings: Settings) => boolean
    readonly check: (person: {
      readonly gaps: readonly RosterGap[]
      readonly hasAccount: boolean
    }) => CoverGateResult
  }
  readonly shiftAuthorityPolicy?: (position: ShiftPosition) => boolean
  readonly staffingGapContributors?: readonly StaffingGapContributor[]
  readonly actingLeadPolicy?: ActingLeadPolicy
  readonly closeBlockerContributors?: readonly CloseBlockerContributor[]
  readonly observationAttachmentPolicy?: ObservationAttachmentPolicy
  readonly materializationContributors?: readonly MaterializationContributor[]
  readonly conditionEvaluator?: ConditionEvaluatorContribution
  readonly tickGuards?: readonly TickGuard[]
}
