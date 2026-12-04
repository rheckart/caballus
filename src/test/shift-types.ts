/**
 * The three Shift Types a rescue starts with, seeded under a test
 * Organisation the way `bootstrap --shape rescue` seeds a real one (#135).
 */
import { forOrg, type OrgId } from '../db/for-org'
import { seedRescueShiftTypes as seedShiftTypesIn } from '../server/shifts/types'

export async function seedRescueShiftTypes(orgId: OrgId): Promise<void> {
  await forOrg(orgId).run((db) => seedShiftTypesIn(db, orgId))
}

/** The same three as a read answers them, for a route test's stubbed `/shifts` and the rest. */
export const RESCUE_TYPES = [
  { id: 'feed_am', name: 'Feed AM', position: 1, retired: false },
  { id: 'lunch', name: 'Lunch', position: 2, retired: false },
  { id: 'feed_pm', name: 'Feed PM', position: 3, retired: false },
] as const
