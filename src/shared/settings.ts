/**
 * An Organisation's Settings, and the Features they are grouped into (ADR 0031).
 *
 * **The list is closed and lives here.** A Setting is one named choice with a
 * decided consequence in every derivation it touches, so adding one is a
 * deploy; changing its value is not, and is current state on the `orgs` row
 * with an audit entry carrying a required reason. An open table of flags is
 * the option ADR 0031 rejected, because a combination nobody enumerated is a
 * case no derivation was written to answer.
 *
 * It lives on the shared side of the wire for the reason `DOMAIN_SCOPES` does:
 * `/me` carries an Organisation's values to the phone, the navigation hides an
 * off Feature's Destinations from them, and the contract names which Feature
 * each endpoint belongs to. **The checks are on the server** — `mutation`
 * refuses a write to an off Feature before its handler runs — and nothing
 * here is a boundary (ADR 0026).
 */

/** Every Setting, in the order the admin screen lists them. */
export const SETTINGS = [
  'orientation_required',
  'release_required',
  'consent_required',
  'medication_authority',
  'leads',
  'weather',
  'supplies',
  'board',
  'attendance',
  'horse_records',
  'urgent_sms',
] as const

export type Setting = (typeof SETTINGS)[number]

/** An Organisation's values, total: a Setting nobody has switched off is on. */
export type Settings = Readonly<Record<Setting, boolean>>

/**
 * The Features, each made of its Settings and needing the Features it names.
 *
 * Compliance is the only Feature of more than one Setting, because requiring an
 * Orientation, a Release and a minor's Consent are separate questions. Every
 * other Feature is one Setting **of the same name**, which is what lets a
 * contract entry or a Destination name either without ambiguity (`FeatureGate`).
 *
 * `needs` runs one way, and ADR 0031's tripwire is that it should stay one
 * way: the Board and Medication Authority cannot run without horse records.
 * Weather's per-horse Thresholds need them too, but its Organisation-wide
 * Conditions do not, so Weather is not blocked by them — the per-horse part
 * simply has no horse to apply to (#132).
 */
export const FEATURES = {
  compliance: {
    settings: ['orientation_required', 'release_required', 'consent_required'],
    needs: [],
  },
  medication_authority: { settings: ['medication_authority'], needs: ['horse_records'] },
  leads: { settings: ['leads'], needs: [] },
  weather: { settings: ['weather'], needs: [] },
  supplies: { settings: ['supplies'], needs: [] },
  board: { settings: ['board'], needs: ['horse_records'] },
  attendance: { settings: ['attendance'], needs: [] },
  horse_records: { settings: ['horse_records'], needs: [] },
  urgent_sms: { settings: ['urgent_sms'], needs: [] },
} as const satisfies Readonly<
  Record<string, { readonly settings: readonly Setting[]; readonly needs: readonly string[] }>
>

export type Feature = keyof typeof FEATURES

/** The Features, in the order the admin screen lists them. */
export const FEATURE_LIST = [
  'compliance',
  'medication_authority',
  'leads',
  'weather',
  'supplies',
  'board',
  'attendance',
  'horse_records',
  'urgent_sms',
] as const satisfies readonly Feature[]

const everyFeatureIsListed: Feature extends (typeof FEATURE_LIST)[number] ? true : never = true
void everyFeatureIsListed

/**
 * What a contract entry or a Destination may say it belongs to: a Feature, or
 * one Setting of Compliance where the three part ways — recording an
 * Orientation belongs to _Orientation required_, not to Compliance as a whole.
 */
export type FeatureGate = Feature | Setting

/** What the screens call each Feature. */
export const FEATURE_NAMES: Readonly<Record<Feature, string>> = {
  compliance: 'Compliance',
  medication_authority: 'Medication Authority',
  leads: 'Leads',
  weather: 'Weather',
  supplies: 'Supplies',
  board: 'the Board',
  attendance: 'Attendance',
  horse_records: 'horse records',
  urgent_sms: 'Urgent SMS',
}

/** What the screens call each Setting, and what it means when it is on. */
export const SETTING_TEXT: Readonly<Record<Setting, { name: string; on: string }>> = {
  orientation_required: {
    name: 'Orientation required',
    on: 'An Orientation is recorded before anyone is put on a roster.',
  },
  release_required: {
    name: 'Release required',
    on: 'A current signed Release is needed to be rostered.',
  },
  consent_required: {
    name: 'Consent required for a minor',
    on: 'A parent’s Consent is needed for anybody under 18, and a date of birth for everybody.',
  },
  medication_authority: {
    name: 'Medication Authority',
    on: 'Giving medication needs the qualification.',
  },
  leads: { name: 'Leads', on: 'A Shift has a Lead and Co-Lead who hold Shift Authority.' },
  weather: { name: 'Weather', on: 'The forecast is read and Conditions decide care.' },
  supplies: { name: 'Supplies', on: 'Days of Supply are counted and Reorders raised.' },
  board: { name: 'Board', on: 'The barn tablet shows the feed board.' },
  attendance: { name: 'Attendance', on: 'People sign in and out, and Visits are recorded.' },
  horse_records: {
    name: 'Horse records',
    on: 'Each horse has a profile, a Feed Schedule and Alerts.',
  },
  urgent_sms: {
    name: 'Urgent SMS',
    on: 'Short Shifts and urgent Announcements can be texted to reachable Workers.',
  },
}

/** Today's behaviour exactly, and `bootstrap --shape rescue`. */
export const RESCUE_SHAPE: Settings = settingsAll(true)

/** Chores only: `bootstrap --shape farm` (ADR 0031). */
export const FARM_SHAPE: Settings = settingsAll(false)

export const SHAPES = { rescue: RESCUE_SHAPE, farm: FARM_SHAPE } as const

export type Shape = keyof typeof SHAPES

function settingsAll(on: boolean): Settings {
  return Object.fromEntries(SETTINGS.map((setting) => [setting, on])) as Record<Setting, boolean>
}

export function isSetting(value: string): value is Setting {
  return (SETTINGS as readonly string[]).includes(value)
}

function isFeature(gate: FeatureGate): gate is Feature {
  return Object.hasOwn(FEATURES, gate)
}

/** The Feature a Setting belongs to. */
export function featureOf(setting: Setting): Feature {
  return FEATURE_LIST.find((feature) =>
    (FEATURES[feature].settings as readonly Setting[]).includes(setting),
  ) as Feature
}

/**
 * Whether what an endpoint or a Destination belongs to is in use.
 *
 * A Feature is in use when **any** of its Settings is on: Compliance with only
 * _Consent required_ on still has a Consent to record. A Setting is in use when
 * it is on. `null` belongs to no Feature and is always in use.
 */
export function isInUse(gate: FeatureGate | null, settings: Settings): boolean {
  if (gate === null) return true
  if (isSetting(gate)) return settings[gate]
  return FEATURES[gate].settings.some((setting) => settings[setting])
}

/** The Feature a gate names, for the sentence a refusal says. */
export function featureNamed(gate: FeatureGate): Feature {
  return isFeature(gate) ? gate : featureOf(gate)
}

/**
 * What stands in the way of switching one Setting to a value — empty when
 * nothing does.
 *
 * **Off** is refused while a Feature that needs this one is in use, naming it:
 * horse records cannot go out from under the Board. **On** is refused while a
 * Feature this one needs is off, naming it — switching one on never switches
 * anything else on (ADR 0031), so the person has to do that deliberately.
 */
export function blockedBy(
  setting: Setting,
  on: boolean,
  settings: Settings,
): { readonly neededBy: readonly Feature[]; readonly needs: readonly Feature[] } {
  const feature = featureOf(setting)
  if (!on) {
    // Off only matters to a dependant when it takes the whole Feature out.
    const after = { ...settings, [setting]: false }
    const stillInUse = isInUse(feature, after)
    const neededBy = stillInUse
      ? []
      : FEATURE_LIST.filter(
          (other) =>
            (FEATURES[other].needs as readonly Feature[]).includes(feature) &&
            isInUse(other, settings),
        )
    return { neededBy, needs: [] }
  }
  const needs = (FEATURES[feature].needs as readonly Feature[]).filter(
    (needed) => !isInUse(needed, settings),
  )
  return { neededBy: [], needs }
}

/** _this organisation does not use Supplies_ — the words a refused write says. */
export function notUsedSentence(feature: Feature): string {
  return `This organisation does not use ${FEATURE_NAMES[feature]}.`
}

/** A list of Feature names, in words. */
export function featureNames(features: readonly Feature[]): string {
  const names = features.map((feature) => FEATURE_NAMES[feature])
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`
}
