import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { migrateOrgDatabase } from '../src/db/migrate.ts'
import { verifySqliteRestore } from './verify-sqlite-restore.mjs'

const ORG_ID = '01950000-0000-7000-8000-000000000001'
const VOL_ID = '01950000-0001-7000-8000-000000000001'
const HORSE_ID = '01950000-0002-7000-8000-000000000001'
const AUDIT_ID = '01950000-0003-7000-8000-000000000001'

function seedSampleRows(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA foreign_keys = ON;')
    db.prepare('INSERT INTO orgs (id, name, time_zone) VALUES (?, ?, ?)').run(
      ORG_ID,
      'Freedom Hill',
      'America/New_York',
    )
    db.prepare('INSERT INTO volunteers (id, name, email) VALUES (?, ?, ?)').run(
      VOL_ID,
      'Grace Whittaker',
      'grace@example.org',
    )
    db.prepare('INSERT INTO horses (id, name) VALUES (?, ?)').run(HORSE_ID, 'Comet')
    db.prepare(
      'INSERT INTO audit_entries (id, actor_volunteer_id, entity, entity_id, field, after, reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(AUDIT_ID, VOL_ID, 'horse', HORSE_ID, 'name', 'Comet', 'intake')
  } finally {
    db.close()
  }
}

describe('verify-sqlite-restore', () => {
  /** @type {string[]} */
  const dirs = []

  function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'caballus-verify-restore-'))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes when restored DB matches live migrated DB and preserves sanity row counts', () => {
    const dir = makeTempDir()
    const liveDb = join(dir, 'live.db')
    const restoredDb = join(dir, 'restored.db')
    migrateOrgDatabase(liveDb)
    seedSampleRows(liveDb)
    copyFileSync(liveDb, restoredDb)

    const result = verifySqliteRestore(liveDb, restoredDb)
    expect(result.ok).toBe(true)
    expect(result.liveTables).toBeGreaterThan(0)
    expect(result.restoredTables).toBe(result.liveTables)
    expect(result.liveMigrations).toBeGreaterThanOrEqual(1)
    expect(result.restoredMigrations).toBe(result.liveMigrations)
    expect(result.counts).toEqual({
      orgs: { live: 1, restored: 1 },
      volunteers: { live: 1, restored: 1 },
      horses: { live: 1, restored: 1 },
      audit_entries: { live: 1, restored: 1 },
    })
  })

  it('throws on a corrupt restored DB file', () => {
    const dir = makeTempDir()
    const liveDb = join(dir, 'live.db')
    const restoredDb = join(dir, 'restored.db')
    migrateOrgDatabase(liveDb)
    writeFileSync(restoredDb, 'not a sqlite file', 'utf8')

    expect(() => verifySqliteRestore(liveDb, restoredDb)).toThrow()
  })

  it('throws when the restored DB has a foreign key violation', () => {
    const dir = makeTempDir()
    const liveDb = join(dir, 'live.db')
    const restoredDb = join(dir, 'restored.db')
    migrateOrgDatabase(liveDb)
    seedSampleRows(liveDb)
    copyFileSync(liveDb, restoredDb)

    const db = new DatabaseSync(restoredDb)
    try {
      db.exec('PRAGMA foreign_keys = OFF;')
      db.prepare(
        'INSERT INTO audit_entries (id, actor_volunteer_id, entity, entity_id, field, after, reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        '01950000-0003-7000-8000-000000000099',
        '01950000-9999-7000-8000-999999999999',
        'horse',
        HORSE_ID,
        'name',
        'Orphan',
        'corrupted fk',
      )
    } finally {
      db.close()
    }

    expect(() => verifySqliteRestore(liveDb, restoredDb)).toThrow(/foreign_key_check/)
  })

  it('throws when the restored DB has no _migrations rows', () => {
    const dir = makeTempDir()
    const liveDb = join(dir, 'live.db')
    const restoredDb = join(dir, 'restored.db')
    migrateOrgDatabase(liveDb)
    copyFileSync(liveDb, restoredDb)

    const db = new DatabaseSync(restoredDb)
    try {
      db.exec('DELETE FROM _migrations;')
    } finally {
      db.close()
    }

    expect(() => verifySqliteRestore(liveDb, restoredDb)).toThrow(/no applied _migrations/)
  })

  it('throws when live DB has volunteers or audit_entries rows and restored DB has 0', () => {
    const dir = makeTempDir()
    const liveDb = join(dir, 'live.db')
    const restoredDb = join(dir, 'restored.db')
    migrateOrgDatabase(liveDb)
    seedSampleRows(liveDb)
    migrateOrgDatabase(restoredDb)

    const db = new DatabaseSync(restoredDb)
    try {
      db.prepare('INSERT INTO orgs (id, name, time_zone) VALUES (?, ?, ?)').run(
        ORG_ID,
        'Freedom Hill',
        'America/New_York',
      )
    } finally {
      db.close()
    }

    expect(() => verifySqliteRestore(liveDb, restoredDb)).toThrow(
      /volunteers has 1 row\(s\) live and 0 in restored/,
    )
  })

  it('throws when restored DB has more tables than live DB', () => {
    const dir = makeTempDir()
    const liveDb = join(dir, 'live.db')
    const restoredDb = join(dir, 'restored.db')
    migrateOrgDatabase(liveDb)
    copyFileSync(liveDb, restoredDb)

    const db = new DatabaseSync(restoredDb)
    try {
      db.exec('CREATE TABLE unexpected_extra_table (id TEXT PRIMARY KEY);')
    } finally {
      db.close()
    }

    expect(() => verifySqliteRestore(liveDb, restoredDb)).toThrow(/out of bounds/)
  })
})
