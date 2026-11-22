/**
 * History: past Shifts and their outcomes, in one read (#140, ADR 0031).
 *
 * The Boss checking the pigs were fed and a Worker looking back at their own
 * week are the same record, so this is one read on the read-everything floor
 * (ADR 0010) with a _mine_ filter rather than two screens. Composed here
 * rather than by the phone calling `/shifts/:shiftId` once per Shift — `/home`'s
 * precedent, and the half-loaded screen #60 refused.
 *
 * **Not the Timeline** (#74): that is about one horse; this is about the work.
 *
 * **What _past_ means.** A Shift on a day before today in the Organisation's
 * timezone (ADR 0007), or one already closed — so this morning's Job appears
 * the moment it closes, and this afternoon's that has not yet does not. It is
 * what happened, not what is happening.
 *
 * **What _mine_ means.** A Shift the viewer had a roster row on, unless a
 * holder of `roster` **removed** them from it: a Drop is still somebody who
 * was rostered and said they could not come, which is their own week; a
 * removal is the record saying they were never meant to be there.
 *
 * **Paged by date**, a week at a time: `through` is the newest day of the
 * page and `older` is the newest earlier day that has anything to show, so
 * an empty fortnight does not cost two blank pages.
 *
 * Each Item carries its **latest** outcome — ADR 0013's append-only series
 * read the way the Work Surface reads it — with who recorded it and whether
 * it was late. A per-Day Item belongs to the day rather than to either Shift
 * (ADR 0013), so it is listed under every Shift of that day, the way each
 * Shift's checklist showed it. The photograph #139 attaches to a Done lands
 * here when #139 does; nothing is held for it yet, because a field nothing
 * fills is a promise nobody keeps.
 */
import { and, desc, eq, inArray, isNull, lt, lte, gte, max, ne, or, sql } from 'drizzle-orm'

import type { OrgScopedDatabase } from '../../db/for-org'
import { items, shiftRoster, shifts, spaces, horses, tasks, volunteers } from '../../db/schema'
import { compareStallNames } from '../../shared/board'
import { isAnyShiftType, type AnyShiftType } from '../../shared/shifts'
import type { ItemKind, TaskSubjectKind } from '../../shared/materialization'
import type { ItemOutcome } from '../../shared/item-outcomes'
import { dayString, type DayString, type Instant } from '../../shared/time'
import { outcomesFor, stallNamesFor } from '../checklist/materialize'
import { addDays, instantOfTimestamp } from '../time'

/** One page is a week of days. */
export const HISTORY_PAGE_DAYS = 7

export interface HistoryItem {
  readonly id: string
  readonly kind: ItemKind
  readonly subjectKind: TaskSubjectKind
  readonly horseName: string | null
  readonly horseStallName: string | null
  readonly spaceName: string | null
  readonly instructionText: string
  readonly note: string | null
  readonly addedByName: string | null
  readonly taskPosition: number | null
  readonly outcome: ItemOutcome | null
  readonly outcomeReason: string | null
  readonly outcomeAt: Instant | null
  readonly outcomeByName: string | null
  readonly outcomeLate: boolean
}

export interface HistoryShift {
  readonly id: string
  readonly day: DayString
  readonly shiftType: AnyShiftType
  readonly startTime: string
  readonly closedAt: Instant | null
  readonly closedByName: string | null
  /** The viewer had a roster row on this Shift that `roster` did not remove. */
  readonly yours: boolean
  readonly items: HistoryItem[]
}

export interface HistoryPage {
  readonly from: DayString
  readonly through: DayString
  readonly shifts: HistoryShift[]
  readonly older: DayString | null
}

export async function shiftHistory(
  db: OrgScopedDatabase,
  query: {
    readonly viewer: string
    readonly mine: boolean
    /** The newest day of the page; clamped to today, since nothing later is past. */
    readonly through: DayString
    readonly today: DayString
    readonly timeZone: string
  },
): Promise<HistoryPage> {
  const through = query.through > query.today ? query.today : query.through
  const from = addDays(through, -(HISTORY_PAGE_DAYS - 1), query.timeZone)

  // Rostered and not removed — the one statement of _mine_.
  const viewersShifts = db
    .select({ shiftId: shiftRoster.shiftId })
    .from(shiftRoster)
    .where(
      and(
        eq(shiftRoster.volunteerId, query.viewer),
        or(isNull(shiftRoster.endedKind), ne(shiftRoster.endedKind, 'removed')),
      ),
    )
  const past = or(lt(shifts.day, query.today), sql`${shifts.closedAt} is not null`)
  const mineOnly = query.mine ? inArray(shifts.id, viewersShifts) : undefined

  const [shiftRows, [earlier], yoursRows] = await Promise.all([
    db
      .select({
        id: shifts.id,
        day: shifts.day,
        shiftType: shifts.shiftType,
        startTime: shifts.startTime,
        closedAt: shifts.closedAt,
        closedByName: volunteers.name,
      })
      .from(shifts)
      .leftJoin(volunteers, eq(volunteers.id, shifts.closedBy))
      .where(and(gte(shifts.day, from), lte(shifts.day, through), past, mineOnly))
      .orderBy(desc(shifts.day), desc(shifts.startTime)),
    db
      .select({ day: max(shifts.day) })
      .from(shifts)
      .where(and(lt(shifts.day, from), mineOnly)),
    viewersShifts,
  ])

  const yours = new Set(yoursRows.map((row) => row.shiftId))
  const shiftIds = shiftRows.map((row) => row.id)
  const days = [...new Set(shiftRows.map((row) => row.day))]

  const itemRows =
    shiftIds.length === 0
      ? []
      : await db
          .select({
            id: items.id,
            day: items.day,
            shiftId: items.shiftId,
            kind: items.kind,
            subjectKind: items.subjectKind,
            horseId: items.horseId,
            horseName: horses.name,
            spaceName: spaces.name,
            instructionText: items.instructionText,
            note: items.note,
            addedByName: volunteers.name,
            taskPosition: tasks.position,
          })
          .from(items)
          .leftJoin(horses, eq(horses.id, items.horseId))
          .leftJoin(spaces, eq(spaces.id, items.spaceId))
          .leftJoin(tasks, eq(tasks.id, items.taskId))
          .leftJoin(volunteers, eq(volunteers.id, items.addedBy))
          .where(
            or(
              inArray(items.shiftId, shiftIds),
              and(isNull(items.shiftId), inArray(items.day, days)),
            ),
          )

  const [outcomes, stallNames] = await Promise.all([
    outcomesFor(
      db,
      itemRows.map((row) => row.id),
    ),
    itemRows.some((row) => row.horseId !== null) ? stallNamesFor(db) : new Map<string, string>(),
  ])

  const viewOf = (row: (typeof itemRows)[number]): HistoryItem => {
    const latest = outcomes.get(row.id) ?? null
    return {
      id: row.id,
      kind: row.kind === 'feed' || row.kind === 'medicate' ? row.kind : 'task',
      subjectKind:
        row.subjectKind === 'horse' || row.subjectKind === 'space' ? row.subjectKind : 'rescue',
      horseName: row.horseName,
      horseStallName: row.horseId === null ? null : (stallNames.get(row.horseId) ?? null),
      spaceName: row.spaceName,
      instructionText: row.instructionText,
      note: row.note,
      addedByName: row.addedByName,
      taskPosition: row.taskPosition,
      outcome: latest?.outcome ?? null,
      outcomeReason: latest?.reason ?? null,
      outcomeAt: latest?.at ?? null,
      outcomeByName: latest?.by ?? null,
      outcomeLate: latest?.late ?? false,
    }
  }

  return {
    from,
    through,
    older: earlier?.day === null || earlier?.day === undefined ? null : dayString(earlier.day),
    shifts: shiftRows.flatMap((row) => {
      if (!isAnyShiftType(row.shiftType)) return []
      const own = itemRows.filter(
        (item) => item.shiftId === row.id || (item.shiftId === null && item.day === row.day),
      )
      return [
        {
          id: row.id,
          day: dayString(row.day),
          shiftType: row.shiftType,
          startTime: row.startTime.slice(0, 5),
          closedAt: row.closedAt === null ? null : instantOfTimestamp(row.closedAt),
          closedByName: row.closedByName,
          yours: yours.has(row.id),
          items: own.map(viewOf).sort(byPlaceInTheList),
        },
      ]
    }),
  }
}

/**
 * The list as the Work Surface lays it out (#136): the whole Organisation's
 * work in Task order, then each horse in stall order, then each Space by name
 * — and within a horse or a Space, Task order again, Feed and Medicate first.
 */
function byPlaceInTheList(left: HistoryItem, right: HistoryItem): number {
  const rank = (item: HistoryItem) =>
    item.subjectKind === 'rescue' ? 0 : item.subjectKind === 'horse' ? 1 : 2
  if (rank(left) !== rank(right)) return rank(left) - rank(right)
  if (left.subjectKind === 'horse') {
    const stalls = compareStallNames(left.horseStallName ?? '~', right.horseStallName ?? '~')
    if (stalls !== 0) return stalls
    const names = (left.horseName ?? '').localeCompare(right.horseName ?? '')
    if (names !== 0) return names
  }
  if (left.subjectKind === 'space') {
    const names = (left.spaceName ?? '').localeCompare(right.spaceName ?? '')
    if (names !== 0) return names
  }
  return (left.taskPosition ?? 0) - (right.taskPosition ?? 0)
}
