/**
 * The Organisation's own Shift Types (#135, ADR 0031): the one module that
 * reads, names, orders and retires them, and the one function every write
 * naming a type asks first.
 *
 * Feed AM, Feed PM and Lunch were one barn's words in a constant. Now each
 * Organisation names its own under `roster`, a rename changes the label in
 * place — every screen joins the name at read time, so a Shift standing since
 * last week reads the new word today — and a type is Retired and never
 * deleted, the act a Product, a Space and a Departed horse already have.
 *
 * Pop-up is not one of these. It is the kind every Organisation has, defined
 * by how it is staffed, and a Pop-up Shift names no type at all.
 */
import { asc, eq, isNull, and } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'

import type { OrgId, OrgScopedDatabase } from '../../db/for-org'
import { shiftPatterns, shiftTypes } from '../../db/schema'
import { WEEKDAY_LABEL, isWeekday } from '../../shared/shifts'
import type { DayString } from '../../shared/time'
import { horsesWithCurrentScheduleAt } from '../horses/feed-schedules'
import { audit } from '../roster/audit'

/** One Shift Type as every screen reads it. */
export interface ShiftTypeRow {
  readonly id: string
  readonly name: string
  readonly position: number
  readonly retired: boolean
}

/**
 * Every type the Organisation has, Retired ones included and marked, in its
 * own order. Retired ones stay on the list because a Shift that already ran
 * under one still has to be called something.
 */
export async function shiftTypesIn(db: OrgScopedDatabase): Promise<readonly ShiftTypeRow[]> {
  const rows = await db
    .select({
      id: shiftTypes.id,
      name: shiftTypes.name,
      position: shiftTypes.position,
      retiredOn: shiftTypes.retiredOn,
    })
    .from(shiftTypes)
    .orderBy(asc(shiftTypes.position), asc(shiftTypes.createdAt), asc(shiftTypes.id))
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    position: row.position,
    retired: row.retiredOn !== null,
  }))
}

export type ShiftTypeRefusal = 'shift_type_not_found' | 'shift_type_retired'

/**
 * Whether a write may name this type: one of **this** Organisation's, and not
 * Retired. The row-level policy already hides every other Organisation's rows,
 * so a type from somewhere else reads as not found — refused in words here,
 * and by the composite foreign key underneath if a handler ever forgot to ask.
 */
export async function shiftTypeForNewWork(
  db: OrgScopedDatabase,
  shiftTypeId: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly because: ShiftTypeRefusal }> {
  const [row] = await db
    .select({ retiredOn: shiftTypes.retiredOn })
    .from(shiftTypes)
    .where(eq(shiftTypes.id, shiftTypeId))
    .limit(1)
  if (row === undefined) return { ok: false, because: 'shift_type_not_found' }
  if (row.retiredOn !== null) return { ok: false, because: 'shift_type_retired' }
  return { ok: true }
}

/** The three a rescue starts with, in the barn's own order (`bootstrap --shape rescue`). */
export const RESCUE_SHAPE_TYPES = [
  { id: 'feed_am', name: 'Feed AM', position: 1 },
  { id: 'lunch', name: 'Lunch', position: 2 },
  { id: 'feed_pm', name: 'Feed PM', position: 3 },
] as const

/**
 * A new rescue's three types, written once by `bootstrap` (#135). No audit
 * entry, for the reason a starting shape has none: there is nobody yet to
 * credit, and it is the Organisation's first state rather than a change.
 */
export async function seedRescueShiftTypes(db: OrgScopedDatabase, orgId: OrgId): Promise<void> {
  await db
    .insert(shiftTypes)
    .values(RESCUE_SHAPE_TYPES.map((type) => ({ ...type, orgId })))
    .onConflictDoNothing()
}

export type ShiftTypeChange =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly because: 'shift_type_not_found' | 'name_required' }
  | {
      readonly ok: false
      readonly because: 'shift_type_in_use'
      readonly patterns: readonly string[]
      readonly horses: readonly string[]
    }
  | { readonly ok: false; readonly because: 'shift_type_retired' }

/** A new type, at the end of the Organisation's list. */
export async function createShiftType(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: { readonly name: string },
): Promise<ShiftTypeChange> {
  const name = about.name.trim()
  if (name === '') return { ok: false, because: 'name_required' }

  const listed = await shiftTypesIn(db)
  const id = uuidv7()
  await db.insert(shiftTypes).values({
    id,
    orgId,
    name,
    position: listed.length + 1,
    createdBy: actorVolunteerId,
  })
  await audit(db, orgId, actorVolunteerId, [
    { entity: 'shift_type', entityId: id, field: 'name', before: null, after: name },
  ])
  return { ok: true, id }
}

/**
 * A rename, in place. Nothing copied the old name anywhere, so every Shift,
 * Pattern and Feed Schedule already naming the type reads the new one.
 */
export async function renameShiftType(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: { readonly shiftTypeId: string; readonly name: string },
): Promise<ShiftTypeChange> {
  const name = about.name.trim()
  if (name === '') return { ok: false, because: 'name_required' }

  const [before] = await db
    .select({ name: shiftTypes.name })
    .from(shiftTypes)
    .where(eq(shiftTypes.id, about.shiftTypeId))
    .limit(1)
  if (before === undefined) return { ok: false, because: 'shift_type_not_found' }
  if (before.name === name) return { ok: true, id: about.shiftTypeId }

  await db.update(shiftTypes).set({ name }).where(eq(shiftTypes.id, about.shiftTypeId))
  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'shift_type',
      entityId: about.shiftTypeId,
      field: 'name',
      before: before.name,
      after: name,
    },
  ])
  return { ok: true, id: about.shiftTypeId }
}

/**
 * One type moved to a place in the list, the rest renumbered densely — the
 * shape `moveTask` gives a Task (#136). Only the moved one is audited: the
 * others moved because it did.
 */
export async function moveShiftType(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: { readonly shiftTypeId: string; readonly position: number },
): Promise<ShiftTypeChange> {
  const listed = await shiftTypesIn(db)
  const moving = listed.find((type) => type.id === about.shiftTypeId)
  if (moving === undefined) return { ok: false, because: 'shift_type_not_found' }

  const to = Math.min(Math.max(about.position, 1), listed.length) - 1
  const order = listed.filter((type) => type.id !== about.shiftTypeId)
  order.splice(to, 0, moving)

  for (const [index, type] of order.entries()) {
    if (type.position === index + 1) continue
    await db
      .update(shiftTypes)
      .set({ position: index + 1 })
      .where(eq(shiftTypes.id, type.id))
  }
  if (moving.position !== to + 1) {
    await audit(db, orgId, actorVolunteerId, [
      {
        entity: 'shift_type',
        entityId: about.shiftTypeId,
        field: 'position',
        before: String(moving.position),
        after: String(to + 1),
      },
    ])
  }
  return { ok: true, id: about.shiftTypeId }
}

/**
 * Retired, never deleted. Refused while a live Pattern or a current Feed
 * Schedule (for a horse still here) names it, saying which — the same
 * two-sided block a Product's retirement keeps, because a type retired out
 * from under Tuesday's Pattern would generate Shifts nobody may name.
 */
export async function retireShiftType(
  db: OrgScopedDatabase,
  orgId: OrgId,
  actorVolunteerId: string,
  about: { readonly shiftTypeId: string; readonly today: DayString },
): Promise<ShiftTypeChange> {
  const [row] = await db
    .select({ name: shiftTypes.name, retiredOn: shiftTypes.retiredOn })
    .from(shiftTypes)
    .where(eq(shiftTypes.id, about.shiftTypeId))
    .limit(1)
  if (row === undefined) return { ok: false, because: 'shift_type_not_found' }
  if (row.retiredOn !== null) return { ok: false, because: 'shift_type_retired' }

  const patterns = await db
    .select({ weekday: shiftPatterns.weekday })
    .from(shiftPatterns)
    .where(and(eq(shiftPatterns.shiftType, about.shiftTypeId), isNull(shiftPatterns.retiredAt)))
  const horses = await horsesWithCurrentScheduleAt(db, about.shiftTypeId)
  if (patterns.length > 0 || horses.length > 0) {
    return {
      ok: false,
      because: 'shift_type_in_use',
      patterns: patterns.map(
        (pattern) =>
          `${isWeekday(pattern.weekday) ? WEEKDAY_LABEL[pattern.weekday] : pattern.weekday} ${row.name}`,
      ),
      horses,
    }
  }

  await db
    .update(shiftTypes)
    .set({ retiredOn: about.today })
    .where(eq(shiftTypes.id, about.shiftTypeId))
  await audit(db, orgId, actorVolunteerId, [
    {
      entity: 'shift_type',
      entityId: about.shiftTypeId,
      field: 'retired_on',
      before: null,
      after: about.today,
    },
  ])
  return { ok: true, id: about.shiftTypeId }
}
