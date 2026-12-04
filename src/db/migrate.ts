/**
 * Out-of-band SQLite schema migration runner (ADR 0007, ADR 0033).
 *
 * Applies plain `.sql` migrations inside `BEGIN IMMEDIATE` tracked in
 * `_migrations`, taking an atomic `VACUUM INTO` snapshot beforehand when
 * upgrading an existing database and a `backupPath` is provided. Never runs at
 * HTTP boot or inside request transactions.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export interface MigrateOptions {
  readonly backupPath?: string
  readonly migrationsDir?: string
}

export interface MigrateResult {
  readonly dbPath: string
  readonly applied: readonly string[]
  readonly backupTaken: boolean
}

export function defaultSqliteMigrationsDir(): string {
  const fromEnv = process.env.CABALLUS_SQLITE_MIGRATIONS_DIR
  if (fromEnv !== undefined && fromEnv !== '') return resolve(fromEnv)
  const adjacent = resolve(dirname(fileURLToPath(import.meta.url)), 'sqlite-migrations')
  if (existsSync(adjacent)) return adjacent
  return resolve(process.cwd(), 'src', 'db', 'sqlite-migrations')
}

function escapeSqlLiteral(value: string): string {
  return value.replaceAll("'", "''")
}

function listSqlMigrations(dir: string): readonly { name: string; sql: string; sha256: string }[] {
  if (!existsSync(dir)) {
    throw new Error(`SQLite migrations directory does not exist: ${dir}`)
  }
  const files = readdirSync(dir)
    .filter((entry) => entry.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b))
  return files.map((name) => {
    const content = readFileSync(join(dir, name), 'utf8')
    const sha256 = createHash('sha256').update(content).digest('hex')
    return { name, sql: content, sha256 }
  })
}

/**
 * Ensures `dbPath` exists and has all SQLite migrations applied cleanly.
 */
export function migrateOrgDatabase(dbPath: string, options: MigrateOptions = {}): MigrateResult {
  mkdirSync(dirname(dbPath), { recursive: true })
  const migrations = listSqlMigrations(options.migrationsDir ?? defaultSqliteMigrationsDir())

  const raw = new DatabaseSync(dbPath)
  try {
    raw.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;',
    )
    raw.exec(`
      CREATE TABLE IF NOT EXISTS _migrations (
        name TEXT PRIMARY KEY NOT NULL,
        sha256 TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `)

    const appliedRows = raw.prepare('SELECT name, sha256 FROM _migrations ORDER BY name').all() as {
      name: string
      sha256: string
    }[]
    const appliedByName = new Map(appliedRows.map((row) => [row.name, row.sha256]))

    const pending: (typeof migrations)[number][] = []
    for (const migration of migrations) {
      const recorded = appliedByName.get(migration.name)
      if (recorded !== undefined) {
        if (recorded !== migration.sha256) {
          throw new Error(
            `Migration checksum mismatch for ${migration.name} on ${dbPath}: expected ${recorded}, got ${migration.sha256}`,
          )
        }
        continue
      }
      pending.push(migration)
    }

    if (pending.length === 0) {
      return { dbPath, applied: [], backupTaken: false }
    }

    let backupTaken = false
    if (options.backupPath !== undefined) {
      const hasExistingTables =
        raw
          .prepare(
            "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name <> '_migrations' LIMIT 1",
          )
          .get() !== undefined
      if (hasExistingTables) {
        mkdirSync(dirname(options.backupPath), { recursive: true })
        raw.exec(`VACUUM INTO '${escapeSqlLiteral(options.backupPath)}'`)
        backupTaken = true
      }
    }

    const appliedNow: string[] = []
    const recordStmt = raw.prepare(
      "INSERT INTO _migrations (name, sha256, applied_at) VALUES (?, ?, CAST(unixepoch('subsec') * 1000 AS INTEGER))",
    )

    for (const migration of pending) {
      raw.exec('BEGIN IMMEDIATE')
      try {
        for (const chunk of migration.sql.split('--> statement-breakpoint')) {
          const statement = chunk.trim()
          if (statement.length > 0) raw.exec(statement)
        }
        recordStmt.run(migration.name, migration.sha256)
        raw.exec('COMMIT')
        appliedNow.push(migration.name)
      } catch (error) {
        try {
          raw.exec('ROLLBACK')
        } catch {
          // Ignore rollback failure so original error propagates cleanly.
        }
        throw error
      }
    }

    const integrity = raw.prepare('PRAGMA integrity_check').get() as
      { integrity_check?: string } | undefined
    if (integrity?.integrity_check !== 'ok') {
      throw new Error(
        `PRAGMA integrity_check failed after migrating ${dbPath}: ${String(integrity?.integrity_check)}`,
      )
    }

    return { dbPath, applied: appliedNow, backupTaken }
  } finally {
    raw.close()
  }
}

export interface MigrateAllOptions {
  readonly backupDir?: string
  readonly migrationsDir?: string
}

/**
 * Discovers `<dataDir>/orgs/*.db` and migrates every Organisation database.
 */
export function migrateAllOrgDatabases(
  baseDataDir: string,
  options: MigrateAllOptions = {},
): readonly MigrateResult[] {
  const orgsDir = join(baseDataDir, 'orgs')
  if (!existsSync(orgsDir)) return []
  const dbFiles = readdirSync(orgsDir)
    .filter((entry) => entry.endsWith('.db'))
    .sort((a, b) => a.localeCompare(b))

  const results: MigrateResult[] = []
  for (const file of dbFiles) {
    const dbPath = join(orgsDir, file)
    const backupPath = options.backupDir !== undefined ? join(options.backupDir, file) : undefined
    results.push(
      migrateOrgDatabase(dbPath, {
        ...(backupPath !== undefined ? { backupPath } : {}),
        ...(options.migrationsDir !== undefined ? { migrationsDir: options.migrationsDir } : {}),
      }),
    )
  }
  return results
}
