/**
 * Live Organisation Setup state derived from real domain tables (ADR 0034).
 *
 * Strictly feature-blind (ADR 0033): this module never imports from
 * `src/features/*` and never branches on individual `settings.<feature>`
 * columns. It gathers live counts and facts into `SetupDomainSnapshot` and
 * delegates step composition and evaluation to `ActiveModulePipeline`.
 */
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'

import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import {
  auditEntries,
  contacts,
  daysOfSupplyReadings,
  horses,
  orgs,
  products,
  releaseVersions,
  shiftPatterns,
  shifts,
  shiftTypes,
  spaces,
  standingRules,
  tasks,
  thresholdVersions,
  volunteers,
} from '../../db/schema'
import type { DomainScope } from '../../shared/domain-scopes'
import type { TaskSubjectKind } from '../../shared/materialization'
import { SETTINGS, type Feature, type Settings } from '../../shared/settings'
import {
  isSetupCapable,
  type EvaluatedSetupStage,
  type SetupDomainSnapshot,
  type SetupRemainingStep,
  type StarterShiftTypeSuggestion,
} from '../../shared/setup'
import type { DayString } from '../../shared/time'
import { isReachable } from '../../shared/urgent'
import type { WhiteboardPanel } from '../../shared/whiteboard'
import { pipelineFor } from '../composition'
import { horsesByProductOnCurrentSchedules } from '../horses/feed-schedules'
import { settingsIn } from '../organisation/settings'
import { rescueOfOrg } from '../rescues'
import { smsIsConfigured } from '../sms'
import { WHITEBOARD_READ_REASON } from '../whiteboard-read/records'

export interface OrgSetupMeta {
  readonly name: string
  readonly timeZone: string
  readonly barnLatitude: number | null
  readonly barnLongitude: number | null
  readonly setupDismissedAt: Date | null
  readonly setupDismissedBy: string | null
  readonly setupSkippedSteps: readonly string[]
}

export interface SetupEnvironmentSummary {
  readonly hasBarnCoordinates: boolean
  readonly boardTokenConfigured: boolean
  readonly smsSenderConfigured: boolean
  readonly reachableWorkerCount: number
  readonly activeWorkerCount: number
}

export interface SetupPageData {
  readonly today: DayString
  readonly organisation: string
  readonly timeZone: string
  readonly settings: Settings
  readonly activeFeatures: readonly Feature[]
  readonly allowedWhiteboardPanels: readonly WhiteboardPanel[]
  readonly allowedTaskSubjects: readonly TaskSubjectKind[]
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
  readonly environment: SetupEnvironmentSummary
  readonly stages: readonly EvaluatedSetupStage[]
}

export interface HomeSetupOfficerSummary {
  readonly shouldRedirectToSetup: boolean
  readonly showSetupCard: boolean
  readonly isOperationallyReady: boolean
  readonly completedCount: number
  readonly totalCount: number
  readonly remainingSteps: readonly SetupRemainingStep[]
  readonly dismissedAt: number | null
}

export interface HomeSetupSummary {
  readonly orgStillSettingUp: boolean
  readonly hasAnyShift: boolean
  readonly officer: HomeSetupOfficerSummary | null
}

export function normalizeSkippedSteps(raw: unknown): readonly string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string')
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string')
      }
    } catch {
      return []
    }
  }
  return []
}

async function countRows(
  query: Promise<readonly { readonly count: number | string }[]>,
): Promise<number> {
  const [row] = await query
  return Number(row?.count ?? 0)
}

/**
 * Reads the Organisation row's setup metadata, or returns `null` when the org
 * row is not provisioned.
 */
export async function orgSetupMeta(
  db: OrgScopedDatabase,
  orgId: OrgId,
): Promise<OrgSetupMeta | null> {
  const [row] = await db
    .select({
      name: orgs.name,
      timeZone: orgs.timeZone,
      barnLatitude: orgs.barnLatitude,
      barnLongitude: orgs.barnLongitude,
      setupDismissedAt: orgs.setupDismissedAt,
      setupDismissedBy: orgs.setupDismissedBy,
      setupSkippedSteps: orgs.setupSkippedSteps,
    })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1)
  if (row === undefined) return null
  return {
    ...row,
    setupSkippedSteps: normalizeSkippedSteps(row.setupSkippedSteps),
  }
}

/**
 * Queries all live domain counts and infrastructure facts needed to evaluate
 * Organisation Setup (ADR 0034 Section 1).
 *
 * Uses portable standard SQL aggregates (`count(*)`, `isNull`, `isNotNull`) so
 * every query runs cleanly on per-Organisation SQLite and Postgres alike.
 */
export async function loadSetupDomainSnapshot(
  db: OrgScopedDatabase,
  orgId: OrgId,
  today: DayString,
): Promise<{ readonly org: OrgSetupMeta; readonly snapshot: SetupDomainSnapshot } | null> {
  const org = await orgSetupMeta(db, orgId)
  if (org === null) return null

  const [
    activeShiftTypeCount,
    activeSpaceCount,
    taskCount,
    contactRows,
    standingRuleCount,
    workerRows,
    releaseVersionCount,
    activeProductCount,
    activeHorseCount,
    horsesByProduct,
    defaultThresholdRows,
    suppliesReadingCount,
    activeShiftPatternCount,
    upcomingShiftRows,
    anyShiftRows,
    closedShiftRows,
    settingsAuditRows,
    whiteboardAuditRows,
  ] = await Promise.all([
    countRows(
      db
        .select({ count: sql<number>`count(*)` })
        .from(shiftTypes)
        .where(isNull(shiftTypes.retiredOn)),
    ),
    countRows(
      db
        .select({ count: sql<number>`count(*)` })
        .from(spaces)
        .where(isNull(spaces.retiredOn)),
    ),
    countRows(db.select({ count: sql<number>`count(*)` }).from(tasks)),
    db.select({ pinned: contacts.pinned }).from(contacts),
    countRows(db.select({ count: sql<number>`count(*)` }).from(standingRules)),
    db
      .select({
        mobile: volunteers.mobile,
        smsConsentAt: volunteers.smsConsentAt,
        smsStoppedAt: volunteers.smsStoppedAt,
      })
      .from(volunteers)
      .where(isNull(volunteers.removedAt)),
    countRows(db.select({ count: sql<number>`count(*)` }).from(releaseVersions)),
    countRows(
      db
        .select({ count: sql<number>`count(*)` })
        .from(products)
        .where(isNull(products.retiredOn)),
    ),
    countRows(
      db
        .select({ count: sql<number>`count(*)` })
        .from(horses)
        .where(isNull(horses.departedOn)),
    ),
    horsesByProductOnCurrentSchedules(db),
    db
      .selectDistinct({ kind: thresholdVersions.kind })
      .from(thresholdVersions)
      .where(isNull(thresholdVersions.horseId)),
    countRows(db.select({ count: sql<number>`count(*)` }).from(daysOfSupplyReadings)),
    countRows(
      db
        .select({ count: sql<number>`count(*)` })
        .from(shiftPatterns)
        .where(isNull(shiftPatterns.retiredAt)),
    ),
    db
      .select({ id: shifts.id, shiftType: shifts.shiftType })
      .from(shifts)
      .where(and(gte(shifts.day, today), isNull(shifts.closedAt)))
      .orderBy(asc(shifts.day), asc(shifts.startTime)),
    db.select({ id: shifts.id }).from(shifts).limit(1),
    db.select({ id: shifts.id }).from(shifts).where(isNotNull(shifts.closedAt)).limit(1),
    db
      .select({ id: auditEntries.id })
      .from(auditEntries)
      .where(
        and(eq(auditEntries.entity, 'organisation'), inArray(auditEntries.field, [...SETTINGS])),
      )
      .limit(1),
    db
      .select({ id: auditEntries.id })
      .from(auditEntries)
      .where(eq(auditEntries.reason, WHITEBOARD_READ_REASON))
      .limit(1),
  ])

  const fedHorseIds = new Set<string>()
  for (const horseIds of horsesByProduct.values()) {
    for (const horseId of horseIds) fedHorseIds.add(horseId)
  }

  const reachableWorkerCount = workerRows.filter((worker) =>
    isReachable({
      mobile: worker.mobile,
      smsConsentAt: worker.smsConsentAt?.getTime() ?? null,
      smsStoppedAt: worker.smsStoppedAt?.getTime() ?? null,
    }),
  ).length

  const rescue = rescueOfOrg(orgId)
  const boardTokenConfigured = rescue !== null && rescue.boardToken !== null
  const smsSenderConfigured = smsIsConfigured(orgId)

  // Dry Run opens `/shifts/:shiftId`, which renders scheduled Shifts (not Pop-ups).
  const nextScheduledShift = upcomingShiftRows.find((row) => row.shiftType !== null)

  const snapshot: SetupDomainSnapshot = {
    activeShiftTypeCount,
    activeSpaceCount,
    taskCount,
    contactCount: contactRows.length,
    hasPinnedBoss: contactRows.some((row) => row.pinned),
    standingRuleCount,
    activeWorkerCount: workerRows.length,
    reachableWorkerCount,
    releaseVersionCount,
    activeProductCount,
    activeHorseCount,
    horsesWithFeedScheduleCount: fedHorseIds.size,
    hasBarnCoordinates: org.barnLatitude !== null && org.barnLongitude !== null,
    defaultThresholdCount: defaultThresholdRows.length,
    suppliesReadingCount,
    boardTokenConfigured,
    smsSenderConfigured,
    activeShiftPatternCount,
    upcomingShiftCount: upcomingShiftRows.length,
    hasAnyShift: anyShiftRows.length > 0,
    hasClosedShift: closedShiftRows.length > 0,
    nextUpcomingShiftId: nextScheduledShift?.id ?? null,
    hasSettingsAuditEntry: settingsAuditRows.length > 0,
    hasWhiteboardRead: whiteboardAuditRows.length > 0,
    setupDismissedAt: org.setupDismissedAt?.getTime() ?? null,
    setupDismissedBy: org.setupDismissedBy,
    setupSkippedSteps: org.setupSkippedSteps,
  }

  return { org, snapshot }
}

/**
 * Full evaluated Organisation Setup payload for `GET /api/v1/setup`.
 */
export async function loadSetupPage(
  db: OrgScopedDatabase,
  orgId: OrgId,
  heldScopes: readonly DomainScope[],
  today: DayString,
): Promise<SetupPageData | null> {
  const [loaded, settings] = await Promise.all([
    loadSetupDomainSnapshot(db, orgId, today),
    settingsIn(db, orgId),
  ])
  if (loaded === null) return null

  const { org, snapshot } = loaded
  const pipeline = pipelineFor(settings)
  const state = pipeline.evaluateSetup(snapshot, heldScopes)

  return {
    today,
    organisation: org.name,
    timeZone: org.timeZone,
    settings,
    activeFeatures: [...pipeline.activeFeatures],
    allowedWhiteboardPanels: [...pipeline.allowedWhiteboardPanels],
    allowedTaskSubjects: [...pipeline.allowedTaskSubjects],
    isOperationallyReady: state.isOperationallyReady,
    shouldRedirectToSetup: state.shouldRedirectToSetup,
    showSetupCard: state.showSetupCard,
    hasClosedShift: state.hasClosedShift,
    dismissedAt: state.dismissedAt,
    dismissedBy: state.dismissedBy,
    skippedSteps: [...state.skippedSteps],
    completedCount: state.completedCount,
    skippedCount: state.skippedCount,
    totalCount: state.totalCount,
    remainingSteps: state.remainingSteps.map((step) => ({ ...step })),
    nextUpcomingShiftId: state.nextUpcomingShiftId,
    starterShiftTypeSuggestions: state.starterShiftTypeSuggestions.map((item) => ({ ...item })),
    environment: {
      hasBarnCoordinates: snapshot.hasBarnCoordinates,
      boardTokenConfigured: snapshot.boardTokenConfigured,
      smsSenderConfigured: snapshot.smsSenderConfigured,
      reachableWorkerCount: snapshot.reachableWorkerCount,
      activeWorkerCount: snapshot.activeWorkerCount,
    },
    stages: state.stages.map((stage) => ({
      id: stage.id,
      title: stage.title,
      steps: stage.steps.map((step) => ({
        ...step,
        owners: [...step.owners],
        requiredScopes: [...step.requiredScopes],
        blockedReasons: [...step.blockedReasons],
        dependsOn: step.dependsOn.map((dep) => ({ ...dep })),
      })),
    })),
  }
}

/**
 * Compact setup summary for `GET /api/v1/home` (ADR 0034 Section 2).
 *
 * Plain Workers never pay for the full setup snapshot query and never receive
 * admin setup metadata (`officer: null`), honoring both ADR 0026 and Home's
 * cold-load discipline.
 */
export async function loadHomeSetupSummary(
  db: OrgScopedDatabase,
  orgId: OrgId,
  heldScopes: readonly DomainScope[],
  today: DayString,
): Promise<HomeSetupSummary> {
  if (!isSetupCapable(heldScopes)) {
    const anyShiftRows = await db.select({ id: shifts.id }).from(shifts).limit(1)
    const hasAnyShift = anyShiftRows.length > 0
    return {
      orgStillSettingUp: !hasAnyShift,
      hasAnyShift,
      officer: null,
    }
  }

  const [loaded, settings] = await Promise.all([
    loadSetupDomainSnapshot(db, orgId, today),
    settingsIn(db, orgId),
  ])
  if (loaded === null) {
    return {
      orgStillSettingUp: false,
      hasAnyShift: false,
      officer: null,
    }
  }

  const pipeline = pipelineFor(settings)
  const state = pipeline.evaluateSetup(loaded.snapshot, heldScopes)

  return {
    orgStillSettingUp: !loaded.snapshot.hasAnyShift,
    hasAnyShift: loaded.snapshot.hasAnyShift,
    officer: {
      shouldRedirectToSetup: state.shouldRedirectToSetup,
      showSetupCard: state.showSetupCard,
      isOperationallyReady: state.isOperationallyReady,
      completedCount: state.completedCount,
      totalCount: state.totalCount,
      remainingSteps: state.remainingSteps.map((step) => ({ ...step })),
      dismissedAt: state.dismissedAt,
    },
  }
}
