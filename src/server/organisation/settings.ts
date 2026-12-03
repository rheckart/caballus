/**
 * An Organisation's Settings: read on the way into every write that belongs to
 * a Feature, and changed by whoever holds `grants` (ADR 0031).
 *
 * **The one module that knows which column holds which Setting.** The values
 * are current state on the `orgs` row — a closed list is a fixed set of
 * columns, never rows somebody could add to — and a change is an audit entry
 * whose reason is required, because a Setting is a standing policy for
 * everyone at once and the audit log is where a gate switched off around one
 * person would show (ADR 0031's tripwire).
 */
import { eq } from 'drizzle-orm'

import { forOrg, type OrgId, type OrgScopedDatabase } from '../../db/for-org'
import { orgs } from '../../db/schema'
import {
  blockedBy,
  RESCUE_SHAPE,
  SETTINGS,
  type Feature,
  type Setting,
  type Settings,
} from '../../shared/settings'
import { audit } from '../roster/audit'

/** Where each Setting is kept. Total, so a Setting added to the list without a column does not compile. */
const COLUMN = {
  orientation_required: orgs.orientationRequired,
  release_required: orgs.releaseRequired,
  consent_required: orgs.consentRequired,
  medication_authority: orgs.usesMedicationAuthority,
  leads: orgs.usesLeads,
  weather: orgs.usesWeather,
  supplies: orgs.usesSupplies,
  board: orgs.usesBoard,
  attendance: orgs.usesAttendance,
  horse_records: orgs.usesHorseRecords,
  urgent_sms: orgs.usesUrgentSms,
} as const satisfies Record<Setting, unknown>

/** The same, as the property name Drizzle's `set` takes. */
const PROPERTY = {
  orientation_required: 'orientationRequired',
  release_required: 'releaseRequired',
  consent_required: 'consentRequired',
  medication_authority: 'usesMedicationAuthority',
  leads: 'usesLeads',
  weather: 'usesWeather',
  supplies: 'usesSupplies',
  board: 'usesBoard',
  attendance: 'usesAttendance',
  horse_records: 'usesHorseRecords',
  urgent_sms: 'usesUrgentSms',
} as const satisfies Record<Setting, keyof typeof orgs.$inferSelect>

/**
 * An Organisation's values, through a handle already scoped to it.
 *
 * An Organisation the policies cannot see reads as **every Setting on**: the
 * request has already been resolved to this Organisation by its host, and the
 * only way the row is missing is a test that seeded no `orgs` row — today's
 * behaviour, never a gate quietly opened.
 */
export async function settingsIn(db: OrgScopedDatabase, orgId: OrgId): Promise<Settings> {
  const [row] = await db.select(COLUMN).from(orgs).where(eq(orgs.id, orgId)).limit(1)
  if (row === undefined) {
    return Object.fromEntries(SETTINGS.map((setting) => [setting, true])) as Record<
      Setting,
      boolean
    >
  }
  return row
}

/**
 * The values of whichever Organisation this handle is scoped to — the `orgs`
 * policy shows it exactly one row, which is how `clockHere` reads the
 * timezone. For derivations handed a scoped handle and no id, like the people
 * list every rostering gate is read from.
 */
export async function settingsHere(db: OrgScopedDatabase): Promise<Settings> {
  const [row] = await db.select(COLUMN).from(orgs).limit(1)
  return row ?? RESCUE_SHAPE
}

/** The same, outside any transaction — for `mutation`'s gate, which runs before one opens. */
export function organisationSettings(orgId: OrgId): Promise<Settings> {
  return forOrg(orgId).run((db) => settingsIn(db, orgId))
}

export type SettingRefusal =
  | { readonly because: 'reason_required' }
  | { readonly because: 'setting_unchanged' }
  /** Switching this off would take a Feature out from under one that needs it. */
  | { readonly because: 'feature_needed'; readonly by: readonly Feature[] }
  /** Switching this on needs a Feature that is off; nothing else switches on with it. */
  | { readonly because: 'feature_needs'; readonly needs: readonly Feature[] }

export type SettingChange =
  { readonly ok: true; readonly settings: Settings } | ({ readonly ok: false } & SettingRefusal)

/**
 * One Setting, switched to one value, with the reason the audit entry carries.
 *
 * Refused while something that needs it is in use, or while something it
 * needs is not, naming what is in the way — and never switching anything else
 * to make room, because each Setting is a decision somebody makes on purpose.
 */
export async function changeSetting(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  change: { readonly setting: Setting; readonly on: boolean; readonly reason: string },
): Promise<SettingChange> {
  const reason = change.reason.trim()
  if (reason === '') return { ok: false, because: 'reason_required' }

  const settings = await settingsIn(db, orgId)
  if (settings[change.setting] === change.on) return { ok: false, because: 'setting_unchanged' }

  const blocked = blockedBy(change.setting, change.on, settings)
  if (blocked.neededBy.length > 0) {
    return { ok: false, because: 'feature_needed', by: blocked.neededBy }
  }
  if (blocked.needs.length > 0) {
    return { ok: false, because: 'feature_needs', needs: blocked.needs }
  }

  await db
    .update(orgs)
    .set({ [PROPERTY[change.setting]]: change.on })
    .where(eq(orgs.id, orgId))
  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'organisation',
      entityId: orgId,
      field: change.setting,
      before: settings[change.setting] ? 'on' : 'off',
      after: change.on ? 'on' : 'off',
      reason,
    },
  ])

  return { ok: true, settings: { ...settings, [change.setting]: change.on } }
}

/**
 * A new Organisation's starting shape, written once by `bootstrap` (ADR 0031).
 *
 * No audit entry: there is nobody yet to credit it to, and the shape is the
 * Organisation's first state rather than a change to one. That is also why
 * `bootstrap` calls this only for an Organisation it has just created — on an
 * existing one it would be a second way to change a Setting that leaves no
 * entry behind.
 */
export async function applyShape(orgId: OrgId, settings: Settings): Promise<void> {
  await forOrg(orgId).run((db) =>
    db
      .update(orgs)
      .set(Object.fromEntries(SETTINGS.map((setting) => [PROPERTY[setting], settings[setting]])))
      .where(eq(orgs.id, orgId)),
  )
}
