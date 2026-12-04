/**
 * Out-of-band SQLite schema migration runner tests (ADR 0007, ADR 0033).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { defaultSqliteMigrationsDir, migrateAllOrgDatabases, migrateOrgDatabase } from './migrate'

describe('sqlite migrations', () => {
  const createdDirs: string[] = []

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'caballus-migrate-test-'))
    createdDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop()
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('applies pending migrations idempotently and records _migrations checksums', () => {
    const dir = tempDir()
    const dbPath = join(dir, 'orgs', '00000000-0000-0000-0000-000000000001.db')

    const first = migrateOrgDatabase(dbPath)
    expect(first.applied).toContain('0000_initial_sqlite_schema.sql')
    expect(first.backupTaken).toBe(false)

    const second = migrateOrgDatabase(dbPath)
    expect(second.applied).toEqual([])
    expect(second.backupTaken).toBe(false)

    const raw = new DatabaseSync(dbPath)
    try {
      const rows = raw.prepare('SELECT name, sha256 FROM _migrations').all() as {
        name: string
        sha256: string
      }[]
      expect(rows.map((r) => r.name)).toEqual(first.applied)
      expect(rows[0]?.sha256).toMatch(/^[a-f0-9]{64}$/)
    } finally {
      raw.close()
    }
  })

  it('takes a VACUUM INTO pre-migration backup when upgrading an existing database', () => {
    const dir = tempDir()
    const migrationsDir = join(dir, 'migrations')
    mkdirSync(migrationsDir, { recursive: true })
    writeFileSync(
      join(migrationsDir, '0000_base.sql'),
      "CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL);\nINSERT INTO items (id) VALUES ('one');",
    )

    const dbPath = join(dir, 'org.db')
    const initial = migrateOrgDatabase(dbPath, {
      migrationsDir,
      backupPath: join(dir, 'backups', 'before-0000.db'),
    })
    expect(initial.applied).toEqual(['0000_base.sql'])
    // Brand-new DB had no prior user tables, so no snapshot was needed.
    expect(initial.backupTaken).toBe(false)

    writeFileSync(
      join(migrationsDir, '0001_add_notes.sql'),
      'CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL);',
    )
    const backupPath = join(dir, 'backups', 'before-0001.db')
    const upgraded = migrateOrgDatabase(dbPath, { migrationsDir, backupPath })
    expect(upgraded.applied).toEqual(['0001_add_notes.sql'])
    expect(upgraded.backupTaken).toBe(true)
    expect(existsSync(backupPath)).toBe(true)

    const backupDb = new DatabaseSync(backupPath)
    try {
      const backupTables = backupDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as { name: string }[]
      expect(backupTables.map((t) => t.name)).toEqual(['_migrations', 'items'])
      const itemCount = backupDb.prepare('SELECT count(*) AS n FROM items').get() as { n: number }
      expect(itemCount.n).toBe(1)
    } finally {
      backupDb.close()
    }
  })

  it('aborts loudly when an applied migration file was edited', () => {
    const dir = tempDir()
    const migrationsDir = join(dir, 'migrations')
    mkdirSync(migrationsDir, { recursive: true })
    const file = join(migrationsDir, '0000_init.sql')
    writeFileSync(file, 'CREATE TABLE sample (id TEXT PRIMARY KEY NOT NULL);')

    const dbPath = join(dir, 'org.db')
    migrateOrgDatabase(dbPath, { migrationsDir })

    writeFileSync(file, 'CREATE TABLE sample (id TEXT PRIMARY KEY NOT NULL, extra TEXT);')
    expect(() => migrateOrgDatabase(dbPath, { migrationsDir })).toThrow(
      /Migration checksum mismatch/,
    )
  })

  it('discovers and upgrades every org DB with migrateAllOrgDatabases', () => {
    const dir = tempDir()
    const migrationsDir = join(dir, 'migrations')
    mkdirSync(migrationsDir, { recursive: true })
    writeFileSync(join(migrationsDir, '0000_one.sql'), 'CREATE TABLE t1 (id TEXT PRIMARY KEY);')

    const orgA = join(dir, 'orgs', '00000000-0000-0000-0000-0000000000a1.db')
    const orgB = join(dir, 'orgs', '00000000-0000-0000-0000-0000000000b2.db')
    migrateOrgDatabase(orgA, { migrationsDir })
    migrateOrgDatabase(orgB, { migrationsDir })

    writeFileSync(join(migrationsDir, '0001_two.sql'), 'CREATE TABLE t2 (id TEXT PRIMARY KEY);')
    const results = migrateAllOrgDatabases(dir, {
      migrationsDir,
      backupDir: join(dir, 'backups'),
    })

    expect(results).toHaveLength(2)
    expect(results.every((r) => r.applied.length === 1 && r.backupTaken)).toBe(true)
    expect(existsSync(defaultSqliteMigrationsDir())).toBe(true)
  })
})
