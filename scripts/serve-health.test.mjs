import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { migrateOrgDatabase } from '../src/db/migrate.ts'
import { checkSqliteHealth } from './sqlite-health.mjs'

describe('sqlite /health probe', () => {
  /** @type {string[]} */
  const dirs = []

  function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'caballus-health-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('succeeds when DATA_DIR contains migrated org databases', async () => {
    const dataDir = makeTempDir()
    const dbPath = join(dataDir, 'orgs', '01950000-0000-7000-8000-000000000001.db')
    migrateOrgDatabase(dbPath)

    const result = await checkSqliteHealth(dataDir)
    expect(result).toEqual({ checked: 1 })
  })

  it('succeeds via :memory: probe when orgs/ exists and is empty', async () => {
    const dataDir = makeTempDir()
    mkdirSync(join(dataDir, 'orgs'), { recursive: true })

    const result = await checkSqliteHealth(dataDir)
    expect(result).toEqual({ checked: 0 })
  })

  it('throws when DATA_DIR does not exist', async () => {
    const missing = join(tmpdir(), 'caballus-health-nonexistent-99999')
    await expect(checkSqliteHealth(missing)).rejects.toThrow()
  })

  it('throws when an org .db file is corrupt', async () => {
    const dataDir = makeTempDir()
    const orgsDir = join(dataDir, 'orgs')
    mkdirSync(orgsDir, { recursive: true })
    writeFileSync(join(orgsDir, 'corrupt.db'), 'not a valid sqlite database file', 'utf8')

    await expect(checkSqliteHealth(dataDir)).rejects.toThrow()
  })
})
