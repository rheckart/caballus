/**
 * Isolated per-Organisation SQLite fixtures for integration tests (ADR 0033).
 *
 * Each test suite allocates a temporary data directory via `createTestDataDir()`,
 * migrates a clean empty template DB once, and clones `<orgId>.db` per org.
 * Physical DB files replace Postgres truncation and RLS teardown, letting
 * suites run side-by-side without `DATABASE_URL` or `ADMIN_DATABASE_URL`.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  closeDb,
  closeOrgDb,
  forOrg,
  orgDbPath,
  setDataDirForTest,
  type OrgId,
} from '../db/for-org'
import { migrateOrgDatabase } from '../db/migrate'
import { orgs } from '../db/schema'
import { applyShape } from '../server/organisation/settings'
import { seedRescueShiftTypes } from '../server/shifts/types'
import type { Coordinates } from '../server/weather/providers'
import { SHAPES, type Shape } from '../shared/settings'

const TEST_SECRET = 'test-signing-secret-00000000000000000000000000000000'

export interface ProvisionOrgOptions {
  readonly name?: string
  readonly timeZone?: string
  readonly barn?: Coordinates | null
  readonly shape?: Shape
  readonly seedShiftTypes?: boolean
}

export interface WipeOrgOptions extends ProvisionOrgOptions {
  readonly keepOrg?: boolean
}

export interface TestDataDir {
  readonly dir: string
  /** Provisions and migrates `<orgId>.db` and inserts its `orgs` row. */
  provisionOrg(orgId: OrgId, options?: ProvisionOrgOptions): Promise<void>
  /** Drops `<orgId>.db`, re-seeding the bare `orgs` row when `keepOrg` is true. */
  wipeOrg(orgId: OrgId, options?: WipeOrgOptions): Promise<void>
  /** Closes every open SQLite handle and removes the temporary data directory. */
  cleanup(): Promise<void>
}

export function createTestDataDir(): TestDataDir {
  const dir = mkdtempSync(join(tmpdir(), 'caballus-test-'))
  const previousSecret = process.env.BETTER_AUTH_SECRET
  if (previousSecret === undefined || previousSecret === '') {
    process.env.BETTER_AUTH_SECRET = TEST_SECRET
  }

  setDataDirForTest(dir)
  mkdirSync(join(dir, 'orgs'), { recursive: true })

  // Migrate one blank template DB per suite, then clone cleanly per org.
  const templatePath = join(dir, 'template.db')
  migrateOrgDatabase(templatePath)

  const configs = new Map<string, ProvisionOrgOptions>()

  async function seedOrg(orgId: OrgId, options: ProvisionOrgOptions): Promise<void> {
    const dbFile = orgDbPath(orgId)
    mkdirSync(join(dir, 'orgs'), { recursive: true })
    copyFileSync(templatePath, dbFile)

    await forOrg(orgId).run(async (db) => {
      await db.insert(orgs).values({
        id: orgId,
        name: options.name ?? 'Test Rescue',
        timeZone: options.timeZone ?? 'America/New_York',
        barnLatitude: options.barn?.latitude ?? null,
        barnLongitude: options.barn?.longitude ?? null,
      })
      if (options.seedShiftTypes === true) {
        await seedRescueShiftTypes(db, orgId)
      }
    })

    if (options.shape !== undefined) {
      await applyShape(orgId, SHAPES[options.shape])
    }
  }

  return {
    dir,

    async provisionOrg(orgId, options = {}) {
      await closeOrgDb(orgId)
      removeDbFiles(orgDbPath(orgId))
      configs.set(orgId, options)
      await seedOrg(orgId, options)
    },

    async wipeOrg(orgId, options = {}) {
      await closeOrgDb(orgId)
      removeDbFiles(orgDbPath(orgId))
      if (options.keepOrg === true) {
        const merged: ProvisionOrgOptions = { ...(configs.get(orgId) ?? {}), ...options }
        configs.set(orgId, merged)
        await seedOrg(orgId, merged)
      } else {
        configs.delete(orgId)
      }
    },

    async cleanup() {
      await closeDb()
      setDataDirForTest(null)
      if (previousSecret === undefined) {
        delete process.env.BETTER_AUTH_SECRET
      } else {
        process.env.BETTER_AUTH_SECRET = previousSecret
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${dbPath}${suffix}`, { force: true })
  }
}
