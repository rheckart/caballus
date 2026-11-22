/**
 * The three Shift Types a rescue starts with, seeded under a test
 * Organisation the way `bootstrap --shape rescue` seeds a real one (#135).
 *
 * A suite inserts its `orgs` row by hand, so it gets no types unless it asks:
 * every column naming one is a composite foreign key onto `shift_types`, and a
 * Pattern on `feed_am` under an Organisation with no such row is refused by
 * the database. Idempotent, because a suite that re-inserts its organisation
 * on conflict re-seeds it the same way.
 *
 * The matching teardown is `delete from shift_types where org_id = …`, after
 * every row naming one and before the `orgs` row itself.
 */
import type postgres from 'postgres'

export async function seedRescueShiftTypes(owner: postgres.Sql, orgId: string): Promise<void> {
  await owner`
    insert into shift_types (id, org_id, name, position)
    values
      ('feed_am', ${orgId}, 'Feed AM', 1),
      ('lunch', ${orgId}, 'Lunch', 2),
      ('feed_pm', ${orgId}, 'Feed PM', 3)
    on conflict do nothing
  `
}

/** The same three as a read answers them, for a route test's stubbed `/shifts` and the rest. */
export const RESCUE_TYPES = [
  { id: 'feed_am', name: 'Feed AM', position: 1, retired: false },
  { id: 'lunch', name: 'Lunch', position: 2, retired: false },
  { id: 'feed_pm', name: 'Feed PM', position: 3, retired: false },
] as const
