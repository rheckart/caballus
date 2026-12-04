/**
 * Physical per-Organisation SQLite isolation and fail-closed handles (ADR 0007, ADR 0033).
 */
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { timestampOf } from '../server/time'
import { now } from '../shared/time'
import { createTestDataDir, type TestDataDir } from '../test/org-db'
import { servingRescue } from '../test/rescue'
import { forOrg, OrgDatabaseNotProvisionedError, type OrgId } from './for-org'
import { orgs, shiftTypes, volunteers } from './schema'

const FRONT_BARN = '00000000-0000-0000-0000-0000000000a1'
const OTHER_RESCUE = '00000000-0000-0000-0000-0000000000b2'
const UNPROVISIONED = '00000000-0000-0000-0000-0000000000c3'

function orgId(id: string): OrgId {
  return servingRescue(id)
}

describe('forOrg', () => {
  let dataDir: TestDataDir

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(FRONT_BARN), {
      name: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
    })
    await dataDir.provisionOrg(orgId(OTHER_RESCUE), {
      name: 'Somebody Else',
      timeZone: 'America/Chicago',
    })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  it('sees only the organisation the request named', async () => {
    const rows = await forOrg(orgId(FRONT_BARN)).run((db) =>
      db.select({ id: orgs.id, name: orgs.name }).from(orgs),
    )

    expect(rows).toEqual([{ id: FRONT_BARN, name: 'Front Barn Horse Rescue' }])
  })

  it('sees the other file when the request names another organisation', async () => {
    const rows = await forOrg(orgId(OTHER_RESCUE)).run((db) =>
      db.select({ id: orgs.id, name: orgs.name }).from(orgs),
    )

    expect(rows).toEqual([{ id: OTHER_RESCUE, name: 'Somebody Else' }])
  })

  it('fails closed when an organisation database has not been provisioned', async () => {
    await expect(
      forOrg(orgId(UNPROVISIONED)).run((db) => db.select({ id: orgs.id }).from(orgs)),
    ).rejects.toBeInstanceOf(OrgDatabaseNotProvisionedError)
  })

  it('rolls back changes inside a failed transaction', async () => {
    await expect(
      forOrg(orgId(FRONT_BARN)).run(async (db) => {
        await db.insert(shiftTypes).values({
          id: 'transient_type',
          name: 'Transient',
          position: 99,
        })
        throw new Error('simulated failure mid-transaction')
      }),
    ).rejects.toThrow('simulated failure mid-transaction')

    const rows = await forOrg(orgId(FRONT_BARN)).run((db) =>
      db.select({ id: shiftTypes.id }).from(shiftTypes),
    )
    expect(rows).toEqual([])
  })

  it('serializes concurrent BEGIN IMMEDIATE writes without SQLITE_BUSY', async () => {
    const scope = forOrg(orgId(FRONT_BARN))
    await Promise.all(
      Array.from({ length: 24 }, (_, idx) =>
        scope.run((db) =>
          db.insert(shiftTypes).values({
            id: `concurrent_${String(idx).padStart(2, '0')}`,
            name: `Concurrent ${String(idx)}`,
            position: idx + 1,
          }),
        ),
      ),
    )

    const rows = await scope.run((db) =>
      db.select({ id: shiftTypes.id }).from(shiftTypes).orderBy(asc(shiftTypes.position)),
    )
    expect(rows).toHaveLength(24)
    expect(rows[0]?.id).toBe('concurrent_00')
    expect(rows[23]?.id).toBe('concurrent_23')
  })

  it('fails fast on re-entrant forOrg calls instead of deadlocking', async () => {
    await expect(
      forOrg(orgId(FRONT_BARN)).run(() =>
        forOrg(orgId(FRONT_BARN)).run((db) => db.select({ id: orgs.id }).from(orgs)),
      ),
    ).rejects.toThrow(/Re-entrant org database lock/)
  })

  it('defaults and round-trips ADR 0034 setup columns on orgs via Drizzle', async () => {
    const scope = forOrg(orgId(OTHER_RESCUE))
    const [initial] = await scope.run((db) =>
      db
        .select({
          setupDismissedAt: orgs.setupDismissedAt,
          setupDismissedBy: orgs.setupDismissedBy,
          setupSkippedSteps: orgs.setupSkippedSteps,
        })
        .from(orgs)
        .where(eq(orgs.id, OTHER_RESCUE)),
    )
    expect(initial).toEqual({
      setupDismissedAt: null,
      setupDismissedBy: null,
      setupSkippedSteps: [],
    })

    const actorId = '00000000-0000-0000-0000-0000000000d4'
    const dismissedAt = timestampOf(now())
    await scope.run(async (db) => {
      await db.insert(volunteers).values({
        id: actorId,
        name: 'Grace Owner',
        email: 'grace@other-rescue.test',
      })
      await db
        .update(orgs)
        .set({
          setupDismissedAt: dismissedAt,
          setupDismissedBy: actorId,
          setupSkippedSteps: ['contacts', 'spaces'],
        })
        .where(eq(orgs.id, OTHER_RESCUE))
    })

    const [updated] = await scope.run((db) =>
      db
        .select({
          setupDismissedAt: orgs.setupDismissedAt,
          setupDismissedBy: orgs.setupDismissedBy,
          setupSkippedSteps: orgs.setupSkippedSteps,
        })
        .from(orgs)
        .where(eq(orgs.id, OTHER_RESCUE)),
    )
    expect(updated?.setupDismissedAt?.getTime()).toBe(dismissedAt.getTime())
    expect(updated?.setupDismissedBy).toBe(actorId)
    expect(updated?.setupSkippedSteps).toEqual(['contacts', 'spaces'])
  })
})
