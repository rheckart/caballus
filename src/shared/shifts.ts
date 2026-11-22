/**
 * The Shift vocabulary (`CONTEXT.md`'s Shift Pattern, Shift, Staffing Mode,
 * Standing Roster, Cover and Drop; ADR 0001, ADR 0010, ADR 0011).
 *
 * Here rather than beside the checks, for the reason `DOMAIN_SCOPES` is: a
 * roster position and a staffing mode cross the wire to the Coordinator's
 * schedule and to a volunteer's phone, and a second copy of either in the
 * contract is the drift ADR 0021 exists to remove.
 */
import { SHIFT_TYPES, type ShiftType } from './feed-schedule'

/**
 * The days a Shift Pattern may recur on, as words.
 *
 * Words rather than the numbers Luxon or Postgres would give, because the two
 * disagree about which day is zero and a Pattern stored as `0` is a Pattern
 * that means Sunday in one library and Monday in the next. The server resolves
 * a day to one of these in the organisation's timezone (ADR 0007).
 */
export const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const

export type Weekday = (typeof WEEKDAYS)[number]

export function isWeekday(stored: string): stored is Weekday {
  return (WEEKDAYS as readonly string[]).includes(stored)
}

/**
 * What kind of work a Shift is, **including Pop-up** — which `SHIFT_TYPES` in
 * `src/shared/feed-schedule.ts` deliberately excludes, because only the three
 * regular ones carry a Feed Schedule (`CONTEXT.md`'s Shift Type).
 *
 * Derived from that list rather than restated, so a fourth feeding type added
 * there arrives here without anybody remembering to.
 */
export const SHIFT_TYPES_INCLUDING_POP_UP = [...SHIFT_TYPES, 'pop_up'] as const

export type AnyShiftType = ShiftType | 'pop_up'

export function isAnyShiftType(stored: string): stored is AnyShiftType {
  return (SHIFT_TYPES_INCLUDING_POP_UP as readonly string[]).includes(stored)
}

/**
 * What a Shift Type is called on a screen, and now in a text (#77).
 *
 * Eight screens each carried their own copy of this map with identical values.
 * The ninth reader was going to be `src/shared/urgent.ts`, where the words go
 * out to sixty handsets rather than onto one page — and a wording that drifts
 * between the wall and the text is exactly the failure ADR 0011 keeps
 * `staffingFact` in one place to prevent. So it is one constant, here, beside
 * the vocabulary it labels.
 *
 * A **total** `Record`, so a fourth Shift Type does not compile until somebody
 * decides what to call it.
 */
export const SHIFT_TYPE_LABEL: Record<AnyShiftType, string> = {
  feed_am: 'Feed AM',
  feed_pm: 'Feed PM',
  lunch: 'Lunch',
  pop_up: 'Pop-up',
}

/**
 * The position a Volunteer holds on one Shift (ADR 0010): `lead`, `co_lead`,
 * `acting_lead`, `volunteer`.
 *
 * **No check ever distinguishes Lead from Co-Lead** — the brief gives them a
 * character-for-character identical responsibility set — but the barn
 * distinguishes them and *who was in charge on Thursday* is a question the
 * record has to answer, so they stay two positions.
 */
export const SHIFT_POSITIONS = ['lead', 'co_lead', 'acting_lead', 'volunteer'] as const

export type ShiftPosition = (typeof SHIFT_POSITIONS)[number]

export function isShiftPosition(stored: string): stored is ShiftPosition {
  return (SHIFT_POSITIONS as readonly string[]).includes(stored)
}

/**
 * The positions somebody may be *assigned* to. `acting_lead` is missing
 * deliberately: it is a claim a rostered volunteer makes about a Shift with no
 * Lead on it (ADR 0010), never a slot a Coordinator fills, and the claim lands
 * with staffing rather than here.
 */
export const ASSIGNABLE_POSITIONS = ['lead', 'co_lead', 'volunteer'] as const

export type AssignablePosition = (typeof ASSIGNABLE_POSITIONS)[number]

export function isAssignablePosition(stored: string): stored is AssignablePosition {
  return (ASSIGNABLE_POSITIONS as readonly string[]).includes(stored)
}

/**
 * How somebody came to be on a Shift's roster: copied from the Standing Roster
 * when the Shift was generated, put on this one Shift by hand, or claimed by
 * Cover (ADR 0001, ADR 0011).
 *
 * Recorded rather than derived, because *who turned up outside their
 * assignment* is what the Coordinator's real interest in Cover is — and that
 * question needs `assigned` as well as the two ADR 0011 names. A Coordinator
 * putting somebody on next Thursday alone is not a copy of a standing
 * arrangement, and recording it as one would make the column answer a question
 * it was invented to answer wrongly.
 */
export const ROSTER_ORIGINS = ['standing_roster', 'assigned', 'cover'] as const

export type RosterOrigin = (typeof ROSTER_ORIGINS)[number]

export function isRosterOrigin(stored: string): stored is RosterOrigin {
  return (ROSTER_ORIGINS as readonly string[]).includes(stored)
}

/**
 * How a Shift gets its people (`CONTEXT.md`'s Staffing Mode): from a Standing
 * Roster, or by Sign-up. A property of the Shift and not a consequence of its
 * type — a regular Feed Shift that comes up short can be opened to Sign-up.
 */
export const STAFFING_MODES = ['standing_roster', 'sign_up'] as const

export type StaffingMode = (typeof STAFFING_MODES)[number]

export function isStaffingMode(stored: string): stored is StaffingMode {
  return (STAFFING_MODES as readonly string[]).includes(stored)
}

/**
 * Why a roster row is no longer counted on: the volunteer dropped themselves,
 * or somebody holding `roster` took them off (ADR 0011, ADR 0010).
 *
 * The row is **marked, never deleted**: *Beth was rostered and dropped* and
 * *Beth was never on Thursday* are different facts, and a no-show will be a
 * third. Deleting the row collapses all three.
 */
export const ROSTER_END_KINDS = ['dropped', 'removed'] as const

export type RosterEndKind = (typeof ROSTER_END_KINDS)[number]

export function isRosterEndKind(stored: string): stored is RosterEndKind {
  return (ROSTER_END_KINDS as readonly string[]).includes(stored)
}

/**
 * Where a Shift is in its life.
 *
 * Two states in this ticket and no `cancelled`, ever: the property is never
 * closed, so a Shift nobody can staff is still a Shift, still visible and
 * escalating (ADR 0001). Close is a later ticket, and until then `in_progress`
 * is derived from the clock rather than stored — nothing yet exists that could
 * honestly write the transition, and a column nothing sets would be a lifecycle
 * the app only pretends to have.
 */
export const SHIFT_STATES = ['scheduled', 'in_progress'] as const

export type ShiftState = (typeof SHIFT_STATES)[number]

/**
 * How far ahead Shifts are generated (ADR 0001's rolling two-week horizon; ADR
 * 0011 computes staffing across the same window because a roster is built a
 * fortnight out).
 */
export const HORIZON_DAYS = 14

/** A time of day as a Shift carries one — `06:30`, in the barn's own clock. */
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/

export function isTimeOfDay(value: string): boolean {
  return TIME_OF_DAY.test(value)
}

/**
 * A stored time as the barn writes it: `06:30`, never `06:30:00`.
 *
 * Postgres normalises a `time` column to `HH:MM:SS` on the way out, and the
 * seconds are noise nobody typed — a Shift starts at half six. Trimmed here
 * rather than in each read, so the wire carries one spelling.
 */
export function asTimeOfDay(stored: string): string {
  const [hour = '00', minute = '00'] = stored.split(':')
  return `${hour}:${minute}`
}

/**
 * The positions that carry **Shift Authority** (ADR 0010): set the start time,
 * assign checklist Items, drop Discretionary Work, curate Shift Notes,
 * escalate Observations, close the Shift — and, from #40, declare and clear
 * Short.
 *
 * One list, read by two things that must not disagree: the staffing derivation
 * asking *does this Shift have a Lead*, and the authorization layer asking *may
 * this person act on it*. **No check distinguishes Lead from Co-Lead**, and
 * `acting_lead` carries the full set, because a half-authority is a Shift that
 * still cannot close.
 */
export const SHIFT_AUTHORITY_POSITIONS = ['lead', 'co_lead', 'acting_lead'] as const

/**
 * Whether a position is one of the three that **lead** a Shift — the roster's
 * own fact, independent of any Setting. A Lead row recorded while the
 * Organisation used Leads stays a Lead in the record after it stops (ADR 0031);
 * what it no longer does is confer anything every other row lacks.
 */
export function isLeadPosition(position: ShiftPosition): boolean {
  return (SHIFT_AUTHORITY_POSITIONS as readonly string[]).includes(position)
}

/**
 * Whether a live roster row carries Shift Authority at this Organisation.
 *
 * **Where it does not use Leads, everyone rostered holds it** (ADR 0031,
 * amending ADR 0010): Mike works his job alone and the Boss is not on it, and
 * without this every Shift he ever worked would say _no Lead_ and nobody on it
 * could close it. `roster` still reaches every Shift, which is how a Boss who
 * is not on the job gets in. The Setting is a required argument, so no door
 * can ask the question without deciding which Organisation it is asking about.
 */
export function carriesShiftAuthority(
  position: ShiftPosition,
  settings: { readonly leads: boolean },
): boolean {
  return !settings.leads || isLeadPosition(position)
}
