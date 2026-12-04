import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { migrateOrgDatabase } from '../src/db/migrate.ts'
import { checkSqliteHealth, resolveDataDir } from './sqlite-health.mjs'

describe('resolveDataDir', () => {
  const originalCaballusDataDir = process.env.CABALLUS_DATA_DIR
  const originalDataDir = process.env.DATA_DIR

  afterEach(() => {
    if (originalCaballusDataDir === undefined) {
      delete process.env.CABALLUS_DATA_DIR
    } else {
      process.env.CABALLUS_DATA_DIR = originalCaballusDataDir
    }
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR
    } else {
      process.env.DATA_DIR = originalDataDir
    }
  })

  it('uses CABALLUS_DATA_DIR when set alone', () => {
    process.env.CABALLUS_DATA_DIR = '/tmp/caballus-only'
    delete process.env.DATA_DIR
    expect(resolveDataDir()).toBe('/tmp/caballus-only')
  })

  it('falls back to DATA_DIR when CABALLUS_DATA_DIR is unset', () => {
    delete process.env.CABALLUS_DATA_DIR
    process.env.DATA_DIR = '/tmp/data-dir-only'
    expect(resolveDataDir()).toBe('/tmp/data-dir-only')
  })

  it('prefers CABALLUS_DATA_DIR over DATA_DIR when both are set', () => {
    process.env.CABALLUS_DATA_DIR = '/tmp/caballus-wins'
    process.env.DATA_DIR = '/tmp/data-loses'
    expect(resolveDataDir()).toBe('/tmp/caballus-wins')
  })

  it('ignores empty or whitespace-only values and defaults to <cwd>/data', () => {
    process.env.CABALLUS_DATA_DIR = '   '
    process.env.DATA_DIR = ''
    expect(resolveDataDir()).toBe(join(process.cwd(), 'data'))
  })
})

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
