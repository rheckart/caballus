/**
 * An Item added by hand to one dated Shift, with a note (#137, ADR 0031's
 * amendment to ADR 0013).
 *
 * The case is the dead animal call that came in this morning. It is the door
 * a Pop-up already is (ADR 0011) — a holder of `roster` or `horse_care` — and
 * it names a **catalogue Task**, so the catalogue stays the only source of
 * Tasks; ADR 0013's free-text Pop-up item stays the only Item with no Task
 * behind it. The note is part of what the Item says to do (_14 Mill Lane_) and
 * never a chore's name.
 *
 * **The same Task may be added twice**, so two calls in one morning are two
 * Items. That is why the key is `hand:<id>` rather than anything derived from
 * the Task and Subject: `itemKey` never produces a `hand:` key, the unique
 * index on `materialization_key` holds per addition, and a materialization run
 * only inserts — on conflict doing nothing — so a later run neither duplicates
 * nor removes what was added here.
 *
 * Once it exists it is an Item like any other: outcomes, assignment, Drop and
 * close read it through the same paths. The one difference is history: a
 * one-off addition is not an occurrence of the recurring work, so it never
 * counts towards, or is made overdue by, a Task's Discretionary tolerance
 * (`priorConsecutiveSkips`).
 */
import { and, eq, isNull } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'

import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import { horses, items, shifts, spaces, tasks } from '../../db/schema'
import { isTaskSubjectKind } from '../../shared/materialization'
import { pipelineHere } from '../composition'

export type HandRefusal =
  | 'shift_not_found'
  | 'shift_already_closed'
  /** A Pop-up authors its own list (ADR 0013), and its checklist is never read. */
  | 'pop_up_authors_its_own'
  /** A horse-subject Task at an Organisation that does not keep horse records (ADR 0031). */
  | 'horse_records_not_used'
  | 'task_not_found'
  | 'horse_not_found'
  | 'space_not_found'
  | 'subject_kind_mismatch'

export type HandAdded =
  | { readonly ok: true; readonly itemId: string }
  | { readonly ok: false; readonly because: HandRefusal }

/** The key a hand-added Item carries — never one `itemKey` could produce. */
export function handKey(itemId: string): string {
  return `hand:${itemId}`
}

export async function addItemByHand(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  adding: {
    readonly shiftId: string
    readonly taskId: string
    readonly subjectId?: string | null | undefined
    readonly note?: string | null | undefined
  },
): Promise<HandAdded> {
  const [shift] = await db
    .select({
      id: shifts.id,
      day: shifts.day,
      closedAt: shifts.closedAt,
      shiftType: shifts.shiftType,
    })
    .from(shifts)
    .where(eq(shifts.id, adding.shiftId))
    .limit(1)
  if (shift === undefined) return { ok: false, because: 'shift_not_found' }
  if (shift.closedAt !== null) return { ok: false, because: 'shift_already_closed' }
  // A Pop-up is the one Shift with no Type, and no screen reads its checklist,
  // so an Item added to one would be work nobody is shown.
  if (shift.shiftType === null) return { ok: false, because: 'pop_up_authors_its_own' }

  const [task] = await db
    .select({
      id: tasks.id,
      subjectKind: tasks.subjectKind,
      priority: tasks.priority,
      requiresMedicationAuthority: tasks.requiresMedicationAuthority,
      closing: tasks.closing,
      instructionText: tasks.instructionText,
    })
    .from(tasks)
    .where(eq(tasks.id, adding.taskId))
    .limit(1)
  if (task === undefined) return { ok: false, because: 'task_not_found' }

  const pipeline = await pipelineHere(db)
  if (
    !isTaskSubjectKind(task.subjectKind) ||
    !pipeline.allowedTaskSubjects.includes(task.subjectKind)
  ) {
    return { ok: false, because: 'horse_records_not_used' }
  }

  const subjectId = adding.subjectId ?? null
  let horseId: string | null = null
  let spaceId: string | null = null
  switch (task.subjectKind) {
    case 'horse': {
      if (subjectId === null) return { ok: false, because: 'subject_kind_mismatch' }
      const [horse] = await db
        .select({ id: horses.id })
        .from(horses)
        .where(and(eq(horses.id, subjectId), isNull(horses.departedOn)))
        .limit(1)
      if (horse === undefined) return { ok: false, because: 'horse_not_found' }
      horseId = horse.id
      break
    }
    case 'space': {
      if (subjectId === null) return { ok: false, because: 'subject_kind_mismatch' }
      const [space] = await db
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.id, subjectId), isNull(spaces.retiredOn)))
        .limit(1)
      if (space === undefined) return { ok: false, because: 'space_not_found' }
      spaceId = space.id
      break
    }
    default:
      // The whole Organisation takes no subject — the pigs are words in the Task.
      if (subjectId !== null) return { ok: false, because: 'subject_kind_mismatch' }
  }

  const note = adding.note?.trim() ?? ''
  const id = uuidv7()
  await db.insert(items).values({
    id,
    orgId,
    day: shift.day,
    shiftId: shift.id,
    kind: 'task',
    taskId: task.id,
    subjectKind: task.subjectKind,
    horseId,
    spaceId,
    priority: task.priority,
    requiresMedicationAuthority: task.requiresMedicationAuthority,
    instructionText: task.instructionText,
    assignedShiftType: null,
    assignmentUndecided: false,
    // Work for this Shift, never Prep owed to a later one.
    prepForShiftType: null,
    closing: task.closing,
    conditionName: null,
    materializationKey: handKey(id),
    addedBy: actorVolunteerId,
    note: note === '' ? null : note,
  })

  return { ok: true, itemId: id }
}
