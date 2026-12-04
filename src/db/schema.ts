/**
 * The database schema — SQLite per Organisation (ADR 0033, ADR 0007, ADR 0003).
 *
 * Each Organisation owns its own SQLite file (`/data/orgs/<orgId>.db`), so
 * physical isolation replaces row-level security policies and `org_id` tenant
 * columns across every table. Shared schema across every Organisation database:
 * unused Feature tables stay empty until switched on (ADR 0031).
 */
import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'

import { sqliteNow } from './sqlite-time'

export const orgs = sqliteTable(
  'orgs',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** IANA zone. The day boundary belongs to the organisation (ADR 0007). */
    timeZone: text('time_zone').notNull(),
    /**
     * Where the barn is, in decimal degrees, for the weather providers
     * (ADR 0015) — or null for a rescue nobody has told, which a Reading
     * refuses on rather than guessing at a forecast.
     */
    barnLatitude: real('barn_latitude'),
    barnLongitude: real('barn_longitude'),
    /**
     * The Organisation's Settings (ADR 0031, ADR 0033), one column per Setting
     * in `SETTINGS` (`src/shared/settings.ts`). Every one defaults on; changes
     * write an audit entry with a required reason.
     */
    orientationRequired: integer('orientation_required', { mode: 'boolean' })
      .notNull()
      .default(true),
    releaseRequired: integer('release_required', { mode: 'boolean' }).notNull().default(true),
    consentRequired: integer('consent_required', { mode: 'boolean' }).notNull().default(true),
    usesMedicationAuthority: integer('uses_medication_authority', { mode: 'boolean' })
      .notNull()
      .default(true),
    usesLeads: integer('uses_leads', { mode: 'boolean' }).notNull().default(true),
    usesWeather: integer('uses_weather', { mode: 'boolean' }).notNull().default(true),
    usesSupplies: integer('uses_supplies', { mode: 'boolean' }).notNull().default(true),
    usesBoard: integer('uses_board', { mode: 'boolean' }).notNull().default(true),
    usesAttendance: integer('uses_attendance', { mode: 'boolean' }).notNull().default(true),
    usesHorseRecords: integer('uses_horse_records', { mode: 'boolean' }).notNull().default(true),
    usesUrgentSms: integer('uses_urgent_sms', { mode: 'boolean' }).notNull().default(true),
    /**
     * Guided Organisation Setup persistence (ADR 0034). Step completion is
     * derived from live domain tables; only post-readiness card dismissal and
     * skipped optional step IDs live on `orgs`.
     */
    setupDismissedAt: integer('setup_dismissed_at', { mode: 'timestamp_ms' }),
    setupDismissedBy: text('setup_dismissed_by').references((): AnySQLiteColumn => volunteers.id),
    setupSkippedSteps: text('setup_skipped_steps', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [
    check(
      'orgs_barn_both_or_neither',
      sql`(${table.barnLatitude} is null) = (${table.barnLongitude} is null)`,
    ),
    check(
      'orgs_features_have_what_they_need',
      sql`${table.usesHorseRecords} or not (${table.usesBoard} or ${table.usesMedicationAuthority})`,
    ),
    check(
      'orgs_barn_on_the_globe',
      sql`${table.barnLatitude} between -90 and 90 and ${table.barnLongitude} between -180 and 180`,
    ),
  ],
)

/**
 * What the server already answered for a key it has seen (ADR 0005).
 */
export const idempotencyKeys = sqliteTable(
  'idempotency_keys',
  {
    /** Minted on the phone before the first attempt, and never an entity id. */
    key: text('idempotency_key').primaryKey(),
    /** `POST /api/v1/horses/alfie/observations`, for logs and collision reporting. */
    route: text('route').notNull(),
    /** The request this key first arrived with — `src/server/api/fingerprint.ts`. */
    fingerprint: text('fingerprint').notNull(),
    status: integer('status'),
    response: text('response'),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('idempotency_keys_recorded_at').on(table.recordedAt)],
)

/**
 * A person at the rescue. Exists before an Account and after it (ADR 0008).
 * Removal is a date (`removedAt`), never a delete.
 */
export const volunteers = sqliteTable(
  'volunteers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email'),
    mobile: text('mobile'),
    smsConsentAt: integer('sms_consent_at', { mode: 'timestamp_ms' }),
    smsConsentRecordedBy: text('sms_consent_recorded_by').references(
      (): AnySQLiteColumn => volunteers.id,
    ),
    smsStoppedAt: integer('sms_stopped_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    removedAt: integer('removed_at', { mode: 'timestamp_ms' }),
    dateOfBirth: text('date_of_birth'),
    dateOfBirthProvenance: text('date_of_birth_provenance'),
    dateOfBirthRecordedBy: text('date_of_birth_recorded_by').references(
      (): AnySQLiteColumn => volunteers.id,
    ),
    dateOfBirthRecordedAt: integer('date_of_birth_recorded_at', { mode: 'timestamp_ms' }),
    orientedOn: text('oriented_on'),
    orientationRecordedBy: text('orientation_recorded_by').references(
      (): AnySQLiteColumn => volunteers.id,
    ),
    orientationRecordedAt: integer('orientation_recorded_at', { mode: 'timestamp_ms' }),
  },
  (table) => [
    uniqueIndex('volunteers_email_live')
      .on(table.email)
      .where(sql`removed_at is null`),
    uniqueIndex('volunteers_mobile_live')
      .on(table.mobile)
      .where(sql`removed_at is null`),
    check(
      'volunteers_a_credential',
      sql`${table.email} is not null or ${table.mobile} is not null`,
    ),
  ],
)

/**
 * Native per-Organisation sessions inside each `<orgId>.db` (ADR 0008, ADR 0033).
 * Keyed straight to `volunteers.id` without synthetic global user rows.
 */
export const sessions = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    volunteerId: text('volunteer_id')
      .notNull()
      .references(() => volunteers.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('session_volunteer_id').on(table.volunteerId)],
)

/**
 * Short-lived hashed 6-digit OTP verification rows inside each `<orgId>.db`.
 */
export const verifications = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('verification_identifier').on(table.identifier)],
)

/**
 * Claimed Account state for a Volunteer within this Organisation DB (ADR 0008, ADR 0033).
 * Revoking keeps the row (`revokedAt`) and deletes all `session` rows for that Volunteer.
 */
export const volunteerAccounts = sqliteTable('volunteer_accounts', {
  volunteerId: text('volunteer_id')
    .primaryKey()
    .references(() => volunteers.id, { onDelete: 'cascade' }),
  claimedAt: integer('claimed_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
})

/**
 * A role somebody holds, mapped to Domain Scopes in `src/shared/roles.ts` (ADR 0010).
 */
export const volunteerRoles = sqliteTable(
  'volunteer_roles',
  {
    volunteerId: text('volunteer_id')
      .notNull()
      .references(() => volunteers.id),
    role: text('role').notNull(),
    grantedAt: integer('granted_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    grantedBy: text('granted_by').references(() => volunteers.id),
  },
  (table) => [primaryKey({ columns: [table.volunteerId, table.role] })],
)

/**
 * Permission to prepare and administer medication (ADR 0010).
 */
export const medicationAuthority = sqliteTable('medication_authority', {
  volunteerId: text('volunteer_id')
    .primaryKey()
    .references(() => volunteers.id),
  grantedAt: integer('granted_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  grantedBy: text('granted_by').references(() => volunteers.id),
  revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
  revokedBy: text('revoked_by').references(() => volunteers.id),
})

/**
 * One immutable issue of the liability release text (ADR 0017).
 */
export const releaseVersions = sqliteTable(
  'release_versions',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    validFrom: text('valid_from').notNull(),
    obsoletesPrior: integer('obsoletes_prior', { mode: 'boolean' }).notNull().default(false),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    publishedBy: text('published_by').references(() => volunteers.id),
  },
  (table) => [index('release_versions_valid_from').on(table.validFrom)],
)

/**
 * A Volunteer's signature against one Release Version (ADR 0017).
 */
export const releaseSignatures = sqliteTable(
  'release_signatures',
  {
    id: text('id').primaryKey(),
    volunteerId: text('volunteer_id')
      .notNull()
      .references(() => volunteers.id),
    releaseVersionId: text('release_version_id')
      .notNull()
      .references(() => releaseVersions.id),
    signedOn: text('signed_on').notNull(),
    byParent: integer('by_parent', { mode: 'boolean' }).notNull().default(false),
    recordedBy: text('recorded_by').references(() => volunteers.id),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
    revokedBy: text('revoked_by').references(() => volunteers.id),
  },
  (table) => [index('release_signatures_volunteer').on(table.volunteerId)],
)

/**
 * A parent's written permission for a Volunteer under 18 (ADR 0017).
 */
export const volunteerConsents = sqliteTable('volunteer_consents', {
  volunteerId: text('volunteer_id')
    .primaryKey()
    .references(() => volunteers.id),
  consentedOn: text('consented_on').notNull(),
  parentName: text('parent_name').notNull(),
  recordedBy: text('recorded_by')
    .notNull()
    .references(() => volunteers.id),
  recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
})

/**
 * A Space (ADR 0002): stall, field, or barn area.
 */
export const spaces = sqliteTable('spaces', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  retiredOn: text('retired_on'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
})

/**
 * The horse record (ADR 0002, 0003).
 */
export const horses = sqliteTable('horses', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  halterColour: text('halter_colour'),
  blanketSize: text('blanket_size'),
  height: text('height'),
  photoUrl: text('photo_url'),
  departedOn: text('departed_on'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
})

/**
 * A horse's Space assignment for one kind (ADR 0002).
 */
export const horseSpaceAssignments = sqliteTable(
  'horse_space_assignments',
  {
    horseId: text('horse_id')
      .notNull()
      .references(() => horses.id),
    kind: text('kind').notNull(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id),
    assignedAt: integer('assigned_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    assignedBy: text('assigned_by').references(() => volunteers.id),
  },
  (table) => [
    primaryKey({ columns: [table.horseId, table.kind] }),
    index('horse_space_assignments_space').on(table.spaceId),
  ],
)

/**
 * Standing warning on a horse (ADR 0024).
 */
export const alerts = sqliteTable(
  'alerts',
  {
    id: text('id').primaryKey(),
    horseId: text('horse_id')
      .notNull()
      .references(() => horses.id),
    kind: text('kind').notNull(),
    text: text('text').notNull(),
    raisedBy: text('raised_by')
      .notNull()
      .references(() => volunteers.id),
    raisedAt: integer('raised_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    endedAt: integer('ended_at', { mode: 'timestamp_ms' }),
    endedBy: text('ended_by').references(() => volunteers.id),
    endingReason: text('ending_reason'),
  },
  (table) => [index('alerts_horse').on(table.horseId)],
)

/**
 * The audit log for current-state mutations (ADR 0003).
 */
export const auditEntries = sqliteTable(
  'audit_entries',
  {
    id: text('id').primaryKey(),
    actorVolunteerId: text('actor_volunteer_id').references(() => volunteers.id),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull(),
    field: text('field'),
    before: text('before'),
    after: text('after'),
    reason: text('reason'),
  },
  (table) => [
    index('audit_entries_entity').on(table.entity, table.entityId),
    index('audit_entries_recorded_at').on(table.recordedAt),
  ],
)

/**
 * Where a Product comes from (ADR 0019).
 */
export const suppliers = sqliteTable('suppliers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url'),
  note: text('note'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
})

/**
 * A feed, supplement, or medication product catalogue entry (ADR 0019).
 */
export const products = sqliteTable(
  'products',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    supplierId: text('supplier_id').references(() => suppliers.id),
    prescription: integer('prescription', { mode: 'boolean' }).notNull().default(false),
    reorderPointDays: integer('reorder_point_days'),
    orderingNote: text('ordering_note'),
    retiredOn: text('retired_on'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('products_supplier').on(table.supplierId)],
)

/**
 * The Organisation's own Shift Types (#135). Pop-up Shifts have null `shiftType`.
 */
export const shiftTypes = sqliteTable('shift_types', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  retiredOn: text('retired_on'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  createdBy: text('created_by').references(() => volunteers.id),
})

/**
 * One versioned Feed Schedule for a horse at one Shift Type (ADR 0003).
 */
export const feedScheduleVersions = sqliteTable(
  'feed_schedule_versions',
  {
    id: text('id').primaryKey(),
    horseId: text('horse_id')
      .notNull()
      .references(() => horses.id),
    shiftType: text('shift_type')
      .notNull()
      .references(() => shiftTypes.id),
    validFrom: text('valid_from').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    createdBy: text('created_by').references(() => volunteers.id),
  },
  (table) => [
    index('feed_schedule_versions_current').on(table.horseId, table.shiftType, table.validFrom),
  ],
)

/**
 * One line of a Feed Schedule version.
 */
export const feedScheduleLines = sqliteTable(
  'feed_schedule_lines',
  {
    id: text('id').primaryKey(),
    versionId: text('version_id')
      .notNull()
      .references(() => feedScheduleVersions.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    amount: text('amount').notNull(),
    route: text('route').notNull(),
  },
  (table) => [index('feed_schedule_lines_version').on(table.versionId)],
)

/**
 * Append-only horse weight and body condition measurements (ADR 0003).
 */
export const horseMeasurements = sqliteTable(
  'horse_measurements',
  {
    id: text('id').primaryKey(),
    horseId: text('horse_id')
      .notNull()
      .references(() => horses.id),
    kind: text('kind').notNull(),
    value: real('value').notNull(),
    method: text('method'),
    takenOn: text('taken_on').notNull(),
    recordedBy: text('recorded_by').references(() => volunteers.id),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('horse_measurements_horse').on(table.horseId, table.kind, table.takenOn)],
)

/**
 * Versioned weather thresholds (ADR 0015). Null `horseId` is the Organisation default.
 */
export const thresholdVersions = sqliteTable(
  'threshold_versions',
  {
    id: text('id').primaryKey(),
    horseId: text('horse_id').references(() => horses.id),
    kind: text('kind').notNull(),
    stance: text('stance').notNull(),
    valueF: real('value_f'),
    metric: text('metric').notNull(),
    provider: text('provider').notNull(),
    validFrom: text('valid_from').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    createdBy: text('created_by').references(() => volunteers.id),
  },
  (table) => [index('threshold_versions_current').on(table.kind, table.horseId, table.validFrom)],
)

/**
 * A weather Reading snapshot (ADR 0015).
 */
export const weatherReadings = sqliteTable(
  'weather_readings',
  {
    id: text('id').primaryKey(),
    day: text('day').notNull(),
    provider: text('provider').notNull(),
    fellBackFrom: text('fell_back_from'),
    fellBackBecause: text('fell_back_because'),
    stale: integer('stale', { mode: 'boolean' }).notNull().default(false),
    fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' }).notNull(),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    recordedBy: text('recorded_by').references(() => volunteers.id),
  },
  (table) => [index('weather_readings_day').on(table.day, table.recordedAt)],
)

/**
 * Hourly forecast rows belonging to a Reading.
 */
export const weatherReadingHours = sqliteTable(
  'weather_reading_hours',
  {
    id: text('id').primaryKey(),
    readingId: text('reading_id')
      .notNull()
      .references(() => weatherReadings.id),
    at: integer('at', { mode: 'timestamp_ms' }).notNull(),
    day: text('day').notNull(),
    hour: integer('hour').notNull(),
    airTempF: real('air_temp_f'),
    apparentTempF: real('apparent_temp_f'),
    precipitation: integer('precipitation', { mode: 'boolean' }),
  },
  (table) => [index('weather_reading_hours_reading').on(table.readingId, table.at)],
)

/**
 * Per-(Condition, subject) evaluation snapshot tied to a Reading.
 */
export const weatherConditionResolutions = sqliteTable(
  'weather_condition_resolutions',
  {
    id: text('id').primaryKey(),
    readingId: text('reading_id')
      .notNull()
      .references(() => weatherReadings.id),
    condition: text('condition').notNull(),
    horseId: text('horse_id').references(() => horses.id),
    scope: text('scope').notNull(),
    holds: integer('holds', { mode: 'boolean' }),
    unresolved: text('unresolved'),
    metric: text('metric').notNull(),
    thresholdValueF: real('threshold_value_f'),
    thresholdSource: text('threshold_source'),
    readingValueF: real('reading_value_f'),
    atHour: integer('at_hour'),
  },
  (table) => [index('weather_condition_resolutions_reading').on(table.readingId, table.condition)],
)

/**
 * Recurring Shift Pattern (ADR 0001).
 */
export const shiftPatterns = sqliteTable(
  'shift_patterns',
  {
    id: text('id').primaryKey(),
    weekday: text('weekday').notNull(),
    shiftType: text('shift_type')
      .notNull()
      .references(() => shiftTypes.id),
    startTime: text('start_time').notNull(),
    targetHeadcount: integer('target_headcount').notNull(),
    retiredAt: integer('retired_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    createdBy: text('created_by').references(() => volunteers.id),
  },
  (table) => [
    index('shift_patterns_weekday').on(table.weekday),
    uniqueIndex('shift_patterns_live_occurrence')
      .on(table.weekday, table.shiftType)
      .where(sql`retired_at is null`),
  ],
)

/**
 * Standing Roster on a Shift Pattern (ADR 0001).
 */
export const shiftPatternRoster = sqliteTable(
  'shift_pattern_roster',
  {
    patternId: text('pattern_id')
      .notNull()
      .references(() => shiftPatterns.id),
    volunteerId: text('volunteer_id')
      .notNull()
      .references(() => volunteers.id),
    position: text('position').notNull(),
    assignedAt: integer('assigned_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    assignedBy: text('assigned_by').references(() => volunteers.id),
  },
  (table) => [
    primaryKey({ columns: [table.patternId, table.volunteerId] }),
    index('shift_pattern_roster_volunteer').on(table.volunteerId),
  ],
)

/**
 * Dated Shift occurrence (ADR 0001, ADR 0011, ADR 0013).
 */
export const shifts = sqliteTable(
  'shifts',
  {
    id: text('id').primaryKey(),
    patternId: text('pattern_id').references(() => shiftPatterns.id),
    day: text('day').notNull(),
    shiftType: text('shift_type').references(() => shiftTypes.id),
    startTime: text('start_time').notNull(),
    targetHeadcount: integer('target_headcount').notNull(),
    staffingMode: text('staffing_mode').notNull(),
    purpose: text('purpose'),
    shortDeclaredAt: integer('short_declared_at', { mode: 'timestamp_ms' }),
    shortDeclaredBy: text('short_declared_by').references(() => volunteers.id),
    shortClearedAt: integer('short_cleared_at', { mode: 'timestamp_ms' }),
    shortClearedBy: text('short_cleared_by').references(() => volunteers.id),
    urgentSentAt: integer('urgent_sent_at', { mode: 'timestamp_ms' }),
    urgentSentBy: text('urgent_sent_by').references(() => volunteers.id),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    createdBy: text('created_by').references(() => volunteers.id),
    closedAt: integer('closed_at', { mode: 'timestamp_ms' }),
    closedBy: text('closed_by').references(() => volunteers.id),
  },
  (table) => [
    uniqueIndex('shifts_occurrence').on(table.patternId, table.day),
    index('shifts_day').on(table.day),
    check(
      'shifts_pop_up_has_no_type',
      sql`${table.shiftType} is not null or ${table.patternId} is null`,
    ),
  ],
)

/**
 * Copied roster row on a dated Shift (ADR 0001, ADR 0011).
 */
export const shiftRoster = sqliteTable(
  'shift_roster',
  {
    id: text('id').primaryKey(),
    shiftId: text('shift_id')
      .notNull()
      .references(() => shifts.id),
    volunteerId: text('volunteer_id')
      .notNull()
      .references(() => volunteers.id),
    position: text('position').notNull(),
    origin: text('origin').notNull(),
    addedAt: integer('added_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    addedBy: text('added_by').references(() => volunteers.id),
    endedAt: integer('ended_at', { mode: 'timestamp_ms' }),
    endedKind: text('ended_kind'),
    endedReason: text('ended_reason'),
    endedBy: text('ended_by').references(() => volunteers.id),
  },
  (table) => [
    uniqueIndex('shift_roster_person').on(table.shiftId, table.volunteerId),
    index('shift_roster_volunteer').on(table.volunteerId),
  ],
)

/**
 * The Task catalogue (ADR 0013).
 */
export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    subjectKind: text('subject_kind').notNull(),
    priority: text('priority').notNull(),
    period: text('period').notNull(),
    requiresMedicationAuthority: integer('requires_medication_authority', { mode: 'boolean' })
      .notNull()
      .default(false),
    conditionName: text('condition_name'),
    prepForShiftType: text('prep_for_shift_type').references(() => shiftTypes.id),
    toleranceCount: integer('tolerance_count'),
    closing: integer('closing', { mode: 'boolean' }).notNull().default(false),
    instructionText: text('instruction_text').notNull(),
    position: integer('position').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    createdBy: text('created_by').references(() => volunteers.id),
  },
  (table) => [index('tasks_subject_kind').on(table.subjectKind)],
)

/**
 * Versioned Task Assignments per (Task, Subject) (ADR 0013).
 */
export const taskAssignments = sqliteTable(
  'task_assignments',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    horseId: text('horse_id').references(() => horses.id),
    spaceId: text('space_id').references(() => spaces.id),
    stance: text('stance').notNull(),
    shiftType: text('shift_type').references(() => shiftTypes.id),
    instructionText: text('instruction_text'),
    validFrom: text('valid_from').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    createdBy: text('created_by').references(() => volunteers.id),
  },
  (table) => [
    index('task_assignments_current').on(
      table.taskId,
      table.horseId,
      table.spaceId,
      table.validFrom,
    ),
  ],
)

/**
 * Materialized checklist Item on one Shift or Day (ADR 0013).
 */
export const items = sqliteTable(
  'items',
  {
    id: text('id').primaryKey(),
    day: text('day').notNull(),
    shiftId: text('shift_id').references(() => shifts.id),
    kind: text('kind').notNull(),
    taskId: text('task_id').references(() => tasks.id),
    subjectKind: text('subject_kind').notNull(),
    horseId: text('horse_id').references(() => horses.id),
    spaceId: text('space_id').references(() => spaces.id),
    priority: text('priority').notNull(),
    requiresMedicationAuthority: integer('requires_medication_authority', { mode: 'boolean' })
      .notNull()
      .default(false),
    instructionText: text('instruction_text').notNull(),
    assignedShiftType: text('assigned_shift_type').references(() => shiftTypes.id),
    assignmentUndecided: integer('assignment_undecided', { mode: 'boolean' })
      .notNull()
      .default(false),
    prepForShiftType: text('prep_for_shift_type').references(() => shiftTypes.id),
    closing: integer('closing', { mode: 'boolean' }).notNull().default(false),
    conditionName: text('condition_name'),
    conditionReadingId: text('condition_reading_id').references(() => weatherReadings.id),
    materializationKey: text('materialization_key').notNull(),
    materializedAt: integer('materialized_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sqliteNow),
    assignedToVolunteerId: text('assigned_to_volunteer_id').references(() => volunteers.id),
    assignedAt: integer('assigned_at', { mode: 'timestamp_ms' }),
    assignedBy: text('assigned_by').references(() => volunteers.id),
    addedBy: text('added_by').references(() => volunteers.id),
    note: text('note'),
  },
  (table) => [
    uniqueIndex('items_materialization_key').on(table.materializationKey),
    check('items_note_is_by_hand', sql`${table.note} is null or ${table.addedBy} is not null`),
    index('items_shift').on(table.shiftId),
    index('items_day').on(table.day),
  ],
)

/**
 * Append-only claim against one Item (ADR 0013).
 */
export const itemOutcomes = sqliteTable(
  'item_outcomes',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id),
    shiftId: text('shift_id')
      .notNull()
      .references(() => shifts.id),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    claimedAt: integer('claimed_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    claimedBy: text('claimed_by')
      .notNull()
      .references(() => volunteers.id),
    late: integer('late', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [index('item_outcomes_item').on(table.itemId)],
)

/**
 * Lead handover log appended per Shift (ADR 0013).
 */
export const shiftNotes = sqliteTable(
  'shift_notes',
  {
    id: text('id').primaryKey(),
    shiftId: text('shift_id')
      .notNull()
      .references(() => shifts.id),
    day: text('day').notNull(),
    text: text('text').notNull(),
    horseId: text('horse_id').references(() => horses.id),
    authoredBy: text('authored_by')
      .notNull()
      .references(() => volunteers.id),
    authoredAt: integer('authored_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    postClose: integer('post_close', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [index('shift_notes_day').on(table.day)],
)

/**
 * Visit/Shift attendance record (ADR 0012).
 */
export const attendance = sqliteTable(
  'attendance',
  {
    id: text('id').primaryKey(),
    volunteerId: text('volunteer_id')
      .notNull()
      .references(() => volunteers.id),
    shiftId: text('shift_id').references(() => shifts.id),
    category: text('category').notNull(),
    description: text('description'),
    arrivedAt: integer('arrived_at', { mode: 'timestamp_ms' }).notNull(),
    arrivedRecordedBy: text('arrived_recorded_by')
      .notNull()
      .references(() => volunteers.id),
    departedAt: integer('departed_at', { mode: 'timestamp_ms' }),
    departedRecordedBy: text('departed_recorded_by').references(() => volunteers.id),
    supervisingAdultId: text('supervising_adult_id').references(() => volunteers.id),
    supervisingAdultPhone: text('supervising_adult_phone'),
    attestationRelationship: text('attestation_relationship'),
  },
  (table) => [
    index('attendance_volunteer').on(table.volunteerId, table.arrivedAt),
    index('attendance_shift').on(table.shiftId),
  ],
)

/**
 * Observation recorded during Attendance or Shift (ADR 0014, ADR 0031).
 */
export const observations = sqliteTable(
  'observations',
  {
    id: text('id').primaryKey(),
    attendanceId: text('attendance_id').references(() => attendance.id),
    shiftId: text('shift_id').references(() => shifts.id),
    text: text('text').notNull(),
    subjectKind: text('subject_kind'),
    subjectId: text('subject_id'),
    subjectLabel: text('subject_label'),
    recordedBy: text('recorded_by')
      .notNull()
      .references(() => volunteers.id),
    observedBy: text('observed_by')
      .notNull()
      .references(() => volunteers.id),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    dispositionedAt: integer('dispositioned_at', { mode: 'timestamp_ms' }),
    dispositionedBy: text('dispositioned_by').references(() => volunteers.id),
    disposition: text('disposition'),
  },
  (table) => [
    index('observations_attendance').on(table.attendanceId),
    index('observations_shift').on(table.shiftId),
    check(
      'observations_one_anchor',
      sql`(${table.attendanceId} is null) <> (${table.shiftId} is null)`,
    ),
    index('observations_subject').on(table.subjectKind, table.subjectId),
  ],
)

/**
 * Escalation addressed to one Domain Scope (ADR 0014).
 */
export const escalations = sqliteTable(
  'escalations',
  {
    id: text('id').primaryKey(),
    observationId: text('observation_id')
      .notNull()
      .references(() => observations.id),
    scope: text('scope').notNull(),
    framing: text('framing').notNull(),
    escalatedBy: text('escalated_by')
      .notNull()
      .references(() => volunteers.id),
    escalatedAt: integer('escalated_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    closedAt: integer('closed_at', { mode: 'timestamp_ms' }),
    closedBy: text('closed_by').references(() => volunteers.id),
    closingNote: text('closing_note'),
  },
  (table) => [
    index('escalations_observation').on(table.observationId),
    index('escalations_scope').on(table.scope),
  ],
)

/**
 * Floor-writable comment thread on an Escalation (ADR 0014).
 */
export const escalationComments = sqliteTable(
  'escalation_comments',
  {
    id: text('id').primaryKey(),
    escalationId: text('escalation_id')
      .notNull()
      .references(() => escalations.id),
    text: text('text').notNull(),
    authoredBy: text('authored_by')
      .notNull()
      .references(() => volunteers.id),
    authoredAt: integer('authored_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('escalation_comments_escalation').on(table.escalationId)],
)

/**
 * Wall announcement with expiry date and optional one-shot Urgent Send (ADR 0018, ADR 0028).
 */
export const announcements = sqliteTable(
  'announcements',
  {
    id: text('id').primaryKey(),
    text: text('text').notNull(),
    expiresOn: text('expires_on').notNull(),
    authoredBy: text('authored_by')
      .notNull()
      .references(() => volunteers.id),
    authoredAt: integer('authored_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    lastEditedBy: text('last_edited_by').references(() => volunteers.id),
    lastEditedAt: integer('last_edited_at', { mode: 'timestamp_ms' }),
    urgentSentAt: integer('urgent_sent_at', { mode: 'timestamp_ms' }),
    urgentSentBy: text('urgent_sent_by').references(() => volunteers.id),
  },
  (table) => [index('announcements_expires_on').on(table.expiresOn)],
)

/**
 * Posted contact numbers and the pinned Boss (#141, ADR 0014).
 */
export const contacts = sqliteTable(
  'contacts',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    number: text('number').notNull(),
    hours: text('hours'),
    purpose: text('purpose').notNull(),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [
    uniqueIndex('contacts_one_pinned')
      .on(table.pinned)
      .where(sql`pinned = 1`),
  ],
)

/**
 * Rescue-wide standing safety rules (ADR 0018).
 */
export const standingRules = sqliteTable('standing_rules', {
  id: text('id').primaryKey(),
  text: text('text').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
})

/**
 * Append-only Days of Supply readings (ADR 0019).
 */
export const daysOfSupplyReadings = sqliteTable(
  'days_of_supply_readings',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    daysRemaining: real('days_remaining').notNull(),
    countedOn: text('counted_on').notNull(),
    recordedBy: text('recorded_by')
      .notNull()
      .references(() => volunteers.id),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('days_of_supply_readings_product').on(table.productId, table.countedOn)],
)

/**
 * Product reorder tracking (ADR 0019).
 */
export const reorders = sqliteTable(
  'reorders',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    escalationId: text('escalation_id').references(() => escalations.id),
    openedBy: text('opened_by')
      .notNull()
      .references(() => volunteers.id),
    openedAt: integer('opened_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    closedAt: integer('closed_at', { mode: 'timestamp_ms' }),
    closedBy: text('closed_by').references(() => volunteers.id),
    closingNote: text('closing_note'),
  },
  (table) => [
    index('reorders_product').on(table.productId),
    index('reorders_open').on(table.closedAt),
  ],
)

/**
 * Comment thread on a Reorder (ADR 0019).
 */
export const reorderComments = sqliteTable(
  'reorder_comments',
  {
    id: text('id').primaryKey(),
    reorderId: text('reorder_id')
      .notNull()
      .references(() => reorders.id),
    text: text('text').notNull(),
    authoredBy: text('authored_by')
      .notNull()
      .references(() => volunteers.id),
    authoredAt: integer('authored_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [index('reorder_comments_reorder').on(table.reorderId)],
)

/**
 * Org-local transactional SMS outbox (ADR 0033).
 */
export const outboxSms = sqliteTable(
  'outbox_sms',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id').notNull(),
    kind: text('kind').notNull(),
    volunteerId: text('volunteer_id').references(() => volunteers.id, { onDelete: 'set null' }),
    recipient: text('recipient').notNull(),
    body: text('body').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('outbox_sms_created_idx').on(table.createdAt),
    index('outbox_sms_batch_idx').on(table.batchId),
    index('outbox_sms_pending_idx').on(table.status, table.createdAt),
  ],
)

/**
 * Org-local transactional email outbox (ADR 0033).
 */
export const outboxEmail = sqliteTable(
  'outbox_email',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id').notNull(),
    kind: text('kind').notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('outbox_email_batch_idx').on(table.batchId),
    index('outbox_email_pending_idx').on(table.status, table.createdAt),
  ],
)

/**
 * Sequential delta-sync event log for barn work surfaces and the Board (ADR 0033).
 */
export const syncEvents = sqliteTable(
  'sync_events',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    topic: text('topic').notNull(),
    entityId: text('entity_id').notNull(),
    kind: text('kind').notNull(),
    payload: text('payload').notNull(),
    recordedAt: integer('recorded_at', { mode: 'timestamp_ms' }).notNull().default(sqliteNow),
  },
  (table) => [
    index('sync_events_topic_seq').on(table.topic, table.seq),
    index('sync_events_entity_seq').on(table.entityId, table.seq),
  ],
)
