/**
 * Standalone SQLite restore verifier for Litestream DR / nightly restore checks
 * (ADR 0006, ADR 0033).
 *
 * Uses Node's built-in `node:sqlite` (`DatabaseSync` read-only) so it runs in
 * the production container with zero Postgres dependencies.
 */
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export const SANITY_TABLES = ['orgs', 'volunteers', 'horses', 'audit_entries']

function countTables(db) {
  const row = db
    .prepare(
      "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .get()
  return Number(row?.count ?? 0)
}

function countMigrations(db) {
  const row = db.prepare('SELECT count(*) AS count FROM _migrations').get()
  return Number(row?.count ?? 0)
}

function countRows(db, table) {
  const row = db.prepare(`SELECT count(*) AS count FROM "${table}"`).get()
  return Number(row?.count ?? 0)
}

function readRestoredSummary(restoredDbPath) {
  const restoredDb = new DatabaseSync(restoredDbPath, { readOnly: true })
  try {
    const integrity = restoredDb.prepare('PRAGMA integrity_check').get()
    if (!integrity || integrity.integrity_check !== 'ok') {
      throw new Error(
        `PRAGMA integrity_check failed on ${restoredDbPath}: ${String(integrity?.integrity_check)}`,
      )
    }

    const fkViolations = restoredDb.prepare('PRAGMA foreign_key_check').all()
    if (fkViolations.length > 0) {
      throw new Error(
        `PRAGMA foreign_key_check found ${String(fkViolations.length)} violation(s) on ${restoredDbPath}: ${JSON.stringify(fkViolations.slice(0, 5))}`,
      )
    }

    const tables = countTables(restoredDb)
    const migrations = countMigrations(restoredDb)
    if (!Number.isFinite(migrations) || migrations < 1) {
      throw new Error(`Restored database has no applied _migrations: ${restoredDbPath}`)
    }

    /** @type {Record<string, number>} */
    const counts = {}
    for (const table of SANITY_TABLES) {
      counts[table] = countRows(restoredDb, table)
    }
    return { tables, migrations, counts }
  } finally {
    restoredDb.close()
  }
}

/**
 * Verifies a Litestream-restored SQLite file against its live `<orgId>.db`
 * counterpart: integrity_check, foreign_key_check, applied `_migrations`,
 * table count bounds, and non-zero sanity row preservation.
 */
export function verifySqliteRestore(liveDbPath, restoredDbPath) {
  const restored = readRestoredSummary(restoredDbPath)

  const liveDb = new DatabaseSync(liveDbPath, { readOnly: true })
  try {
    const liveTables = countTables(liveDb)
    const liveMigrations = countMigrations(liveDb)

    if (restored.tables <= 0 || restored.tables > liveTables) {
      throw new Error(
        `Restored table count (${String(restored.tables)}) is out of bounds for live (${String(liveTables)})`,
      )
    }

    if (restored.migrations > liveMigrations) {
      throw new Error(
        `Restored _migrations count (${String(restored.migrations)}) exceeds live (${String(liveMigrations)})`,
      )
    }

    /** @type {Record<string, { live: number; restored: number }>} */
    const counts = {}
    for (const table of SANITY_TABLES) {
      const live = countRows(liveDb, table)
      const restoredCount = restored.counts[table] ?? 0
      counts[table] = { live, restored: restoredCount }
      if (live > 0 && restoredCount === 0) {
        throw new Error(
          `Table ${table} has ${String(live)} row(s) live and 0 in restored ${restoredDbPath}`,
        )
      }
    }

    return {
      ok: true,
      liveTables,
      restoredTables: restored.tables,
      liveMigrations,
      restoredMigrations: restored.migrations,
      counts,
    }
  } finally {
    liveDb.close()
  }
}

const isCli =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isCli) {
  const [liveDbPath, restoredDbPath] = process.argv.slice(2)
  if (
    liveDbPath === undefined ||
    liveDbPath.trim() === '' ||
    restoredDbPath === undefined ||
    restoredDbPath.trim() === ''
  ) {
    process.stderr.write('Usage: verify-sqlite-restore.mjs <live-db-path> <restored-db-path>\n')
    process.exit(2)
  }

  try {
    const result = verifySqliteRestore(resolve(liveDbPath), resolve(restoredDbPath))
    process.stdout.write(
      `tables: live ${String(result.liveTables)}, restored ${String(result.restoredTables)} | ` +
        `migrations: live ${String(result.liveMigrations)}, restored ${String(result.restoredMigrations)}\n`,
    )
    for (const table of SANITY_TABLES) {
      const pair = result.counts[table]
      process.stdout.write(
        `${table}: live ${String(pair.live)}, restored ${String(pair.restored)}\n`,
      )
    }
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`,
    )
    process.exit(1)
  }
}
