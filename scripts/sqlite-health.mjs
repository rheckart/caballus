/**
 * Standalone SQLite `/health` probe (ADR 0006, ADR 0033).
 *
 * Uses Node's built-in `node:sqlite` directly so production serving has no
 * Postgres dependency and `/health` works even if the app handler is unhealthy.
 */
import { readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * Resolves the data directory matching `src/db/client.ts`.
 */
export function resolveDataDir() {
  for (const candidate of [process.env.CABALLUS_DATA_DIR, process.env.DATA_DIR]) {
    if (candidate !== undefined && candidate.trim() !== '') {
      return resolve(candidate)
    }
  }
  return resolve(process.cwd(), 'data')
}

/**
 * Verifies the data directory exists and either every provisioned
 * `<dataDir>/orgs/*.db` answers `SELECT 1` + has `_migrations` rows, or when
 * `<dataDir>/orgs/` has no databases yet, `:memory:` SQLite answers `SELECT 1`.
 */
export async function checkSqliteHealth(dataDirectory = resolveDataDir()) {
  const dataStat = await stat(dataDirectory)
  if (!dataStat.isDirectory()) {
    throw new Error(`DATA_DIR is not a directory: ${dataDirectory}`)
  }

  const orgsDir = join(dataDirectory, 'orgs')
  let entries
  try {
    entries = await readdir(orgsDir, { withFileTypes: true })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      entries = []
    } else {
      throw error
    }
  }

  const dbFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.db'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))

  if (dbFiles.length === 0) {
    const db = new DatabaseSync(':memory:')
    try {
      const row = db.prepare('SELECT 1 AS ok').get()
      if (!row || row.ok !== 1) {
        throw new Error('In-memory SQLite probe did not return ok=1')
      }
      return { checked: 0 }
    } finally {
      db.close()
    }
  }

  for (const file of dbFiles) {
    const dbPath = join(orgsDir, file)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const ping = db.prepare('SELECT 1 AS ok').get()
      if (!ping || ping.ok !== 1) {
        throw new Error(`SQLite probe failed on ${file}`)
      }
      const migrations = db.prepare('SELECT count(*) AS count FROM _migrations').get()
      const appliedCount = migrations ? Number(migrations.count) : 0
      if (!Number.isFinite(appliedCount) || appliedCount < 1) {
        throw new Error(`No applied SQLite migrations recorded in ${file}`)
      }
    } finally {
      db.close()
    }
  }

  return { checked: dbFiles.length }
}
