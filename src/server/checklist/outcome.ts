/**
 * What a Task, Task Assignment or materialization write answers with: it
 * worked, or the one reason it did not.
 *
 * Its own union rather than a shared one, for the reason the horses' and the
 * Shifts' own each give: *this Task requires a Shift Type it was not given*
 * is a sentence a horse or a Shift write can never answer with.
 */

export type Refusal =
  | 'task_not_found'
  | 'horse_not_found'
  | 'space_not_found'
  /** A Task Assignment names a Subject that does not match its Task's `subjectKind`. */
  | 'subject_kind_mismatch'
  /** `assigned` names no Shift Type, or `deliberately_none` named one it does not use. */
  | 'shift_type_required'
  /** Not one of this Organisation's Shift Types, or Retired (#135). */
  | 'shift_type_not_found'
  | 'shift_type_retired'
  /** A horse-subject Task or Task Assignment when `horse_records` is off (ADR 0033). */
  | 'horse_records_not_used'

export type Recorded<T = null> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly because: Refusal }

export function refused(because: Refusal): Recorded<never> {
  return { ok: false, because }
}

export function recorded<T>(value: T): Recorded<T> {
  return { ok: true, value }
}
