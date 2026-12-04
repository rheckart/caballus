/**
 * Lossless Postgres -> per-Organisation SQLite exporter & parity verifier
 * (ADR 0033 Phase 2 Milestone 3).
 *
 * Exports one Organisation's complete slice out of Postgres (under a
 * `REPEATABLE READ READ ONLY` transaction) into `<dataDir>/orgs/<orgId>.db`,
 * translates shared Better Auth `user`/`session` rows to `volunteer_id`-scoped
 * native session rows, checks `PRAGMA foreign_key_check` + `PRAGMA integrity_check`,
 * and verifies per-table row count + canonical SHA-256 parity before atomically
 * renaming the file into place.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

import postgres from 'postgres'

import { dataDir } from './for-org'
import { migrateOrgDatabase } from './migrate'

export type SqliteColumnAffinity = 'INTEGER' | 'REAL' | 'TEXT' | 'BLOB'
export type ExportScalar = string | number | null

export interface ExportOrgOptions {
  readonly databaseUrl: string
  readonly orgId: string
  readonly dataDir?: string
  readonly overwrite?: boolean
  readonly migrationsDir?: string
}

export interface ExportAllOptions {
  readonly databaseUrl: string
  readonly dataDir?: string
  readonly overwrite?: boolean
  readonly migrationsDir?: string
}

export interface ExportTableParity {
  readonly table: string
  readonly pgCount: number
  readonly sqliteCount: number
  readonly pgSha256: string
  readonly sqliteSha256: string
}

export interface ExportOrgReport {
  readonly orgId: string
  readonly dbPath: string
  readonly integrityCheck: string
  readonly foreignKeyViolations: number
  readonly totalRows: number
  readonly tables: readonly ExportTableParity[]
}

const SKIPPED_TABLES = new Set(['_migrations', 'sync_events', 'verification'])

interface ColumnMeta {
  readonly name: string
  readonly affinity: SqliteColumnAffinity
}

interface DateLike {
  getTime(): number
  toISOString(): string
}

function isDateLike(value: unknown): value is DateLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTime' in value &&
    'toISOString' in value &&
    typeof (value as { getTime: unknown }).getTime === 'function' &&
    typeof (value as { toISOString: unknown }).toISOString === 'function'
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

function escapeIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function validateOrgId(orgId: string): string {
  const trimmed = orgId.trim()
  if (
    trimmed === '' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid organisation id for export: ${orgId}`)
  }
  return trimmed
}

function toSqliteAffinity(declaredType: string): SqliteColumnAffinity {
  const upper = declaredType.toUpperCase()
  if (upper.includes('INT')) return 'INTEGER'
  if (upper.includes('REAL') || upper.includes('FLOA') || upper.includes('DOUB')) return 'REAL'
  if (upper.includes('BLOB')) return 'BLOB'
  return 'TEXT'
}

/**
 * Normalizes a Postgres or SQLite column value to the exact canonical scalar
 * stored in SQLite (`string | number | null`) for parity hashing and insertion.
 */
export function normalizeExportValue(value: unknown, affinity: SqliteColumnAffinity): ExportScalar {
  if (value === null || value === undefined) return null

  if (affinity === 'REAL') {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error(`Non-finite REAL value: ${String(value)}`)
      return Object.is(value, -0) ? 0 : value
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed === '') throw new Error('Empty string cannot convert to REAL')
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed)) throw new Error(`Invalid REAL value: ${value}`)
      return Object.is(parsed, -0) ? 0 : parsed
    }
    throw new Error(`Unsupported value type for REAL column: ${typeof value}`)
  }

  if (affinity === 'INTEGER') {
    if (typeof value === 'boolean') return value ? 1 : 0
    if (isDateLike(value)) return Math.trunc(value.getTime())
    if (typeof value === 'bigint') return Number(value)
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error(`Non-finite INTEGER value: ${String(value)}`)
      return Object.is(value, -0) ? 0 : value
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed === '') throw new Error('Empty string cannot convert to INTEGER')
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed)) throw new Error(`Invalid INTEGER value: ${value}`)
      return Object.is(parsed, -0) ? 0 : parsed
    }
    throw new Error(`Unsupported value type for INTEGER column: ${typeof value}`)
  }

  if (isDateLike(value)) return value.toISOString().slice(0, 10)
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (Array.isArray(value) || isPlainObject(value)) return JSON.stringify(value)
  throw new Error(`Unsupported value type for TEXT column: ${typeof value}`)
}

/**
 * Computes an order-independent canonical SHA-256 digest of a table's rows
 * using fixed column ordering and UTF-16 code-unit sort.
 */
export function canonicalTableHash(
  columns: readonly string[],
  rows: readonly Readonly<Record<string, ExportScalar>>[],
): string {
  const encodedRows = rows.map((row) => JSON.stringify(columns.map((col) => row[col] ?? null)))
  encodedRows.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256').update(encodedRows.join('\n')).digest('hex')
}

function createPostgresClient(databaseUrl: string) {
  return postgres(databaseUrl, {
    max: 1,
    idle_timeout: 30,
    connect_timeout: 10,
    types: {
      // Keep Postgres `DATE` (OID 1082) as literal YYYY-MM-DD strings instead of local Date objects.
      date: {
        to: 1082,
        from: [1082],
        serialize: (value: string) => value,
        parse: (value: string) => value,
      },
    },
  })
}

function pgQueryForTable(table: string, columns: readonly ColumnMeta[]): string {
  if (table === 'orgs') {
    const selectList = columns.map((c) => escapeIdent(c.name)).join(', ')
    return `SELECT ${selectList} FROM "orgs" WHERE "id" = $1`
  }

  if (table === 'session') {
    const selectList = columns
      .map((c) => (c.name === 'volunteer_id' ? 'va."volunteer_id"' : `s.${escapeIdent(c.name)}`))
      .join(', ')
    return (
      `SELECT ${selectList} FROM "session" s ` +
      `INNER JOIN "volunteer_accounts" va ON va."user_id" = s."user_id" ` +
      `WHERE va."org_id" = $1`
    )
  }

  const selectList = columns.map((c) => escapeIdent(c.name)).join(', ')
  return `SELECT ${selectList} FROM ${escapeIdent(table)} WHERE "org_id" = $1`
}

function unlinkTempFiles(tmpPath: string): void {
  for (const candidate of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`]) {
    try {
      rmSync(candidate, { force: true })
    } catch {
      // Best-effort cleanup of temp WAL/DB artifacts.
    }
  }
}

async function exportWithClient(
  sql: ReturnType<typeof createPostgresClient>,
  options: ExportOrgOptions,
): Promise<ExportOrgReport> {
  const orgId = validateOrgId(options.orgId)
  const baseDataDir = options.dataDir !== undefined ? resolve(options.dataDir) : dataDir()
  const targetPath = join(baseDataDir, 'orgs', `${orgId}.db`)

  if (existsSync(targetPath) && options.overwrite !== true) {
    throw new Error(
      `Target SQLite database already exists: ${targetPath} (pass overwrite=true to replace)`,
    )
  }

  mkdirSync(dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.exporting.${randomBytes(6).toString('hex')}.tmp`

  try {
    migrateOrgDatabase(
      tmpPath,
      options.migrationsDir !== undefined ? { migrationsDir: options.migrationsDir } : undefined,
    )

    const sqlite = new DatabaseSync(tmpPath)
    let closed = false
    try {
      const tableRows = sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[]

      const exportedTables = tableRows
        .map((row) => row.name)
        .filter((name) => !SKIPPED_TABLES.has(name))

      const schemaByTable = new Map<string, readonly ColumnMeta[]>()
      for (const table of exportedTables) {
        const info = sqlite.prepare(`PRAGMA table_info(${escapeIdent(table)})`).all() as {
          name: string
          type: string
        }[]
        schemaByTable.set(
          table,
          info.map((col) => ({ name: col.name, affinity: toSqliteAffinity(col.type) })),
        )
      }

      const pgSnapshot = await sql.begin(
        'isolation level repeatable read read only',
        async (tx) => {
          const orgCheck = await tx.unsafe<{ id: string }[]>(
            'SELECT "id" FROM "orgs" WHERE "id" = $1',
            [orgId],
          )
          if (orgCheck.length === 0) {
            throw new Error(`Organisation ${orgId} does not exist in Postgres`)
          }

          const dataByTable = new Map<
            string,
            { readonly rows: Readonly<Record<string, ExportScalar>>[]; readonly pgSha256: string }
          >()

          for (const table of exportedTables) {
            const cols = schemaByTable.get(table)!
            const query = pgQueryForTable(table, cols)
            const rawRows = await tx.unsafe<Record<string, unknown>[]>(query, [orgId])

            const normalizedRows = rawRows.map((raw) => {
              const record: Record<string, ExportScalar> = {}
              for (const col of cols) {
                record[col.name] = normalizeExportValue(raw[col.name], col.affinity)
              }
              return record
            })

            const colNames = cols.map((c) => c.name)
            const pgSha256 = canonicalTableHash(colNames, normalizedRows)
            dataByTable.set(table, { rows: normalizedRows, pgSha256 })
          }

          return dataByTable
        },
      )

      // Disable FK enforcement cleanly OUTSIDE the write transaction so cycles
      // or declaration order never block bulk insertion; verify immediately after.
      sqlite.exec('PRAGMA foreign_keys = OFF')
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        for (const table of exportedTables) {
          const cols = schemaByTable.get(table)!
          const snapshot = pgSnapshot.get(table)!
          if (snapshot.rows.length === 0) continue

          const colList = cols.map((c) => escapeIdent(c.name)).join(', ')
          const placeholders = cols.map(() => '?').join(', ')
          const insertStmt = sqlite.prepare(
            `INSERT INTO ${escapeIdent(table)} (${colList}) VALUES (${placeholders})`,
          )

          for (const row of snapshot.rows) {
            const values = cols.map((c) => row[c.name] as SQLInputValue)
            insertStmt.run(...values)
          }
        }
        sqlite.exec('COMMIT')
      } catch (error) {
        try {
          sqlite.exec('ROLLBACK')
        } catch {
          // Preserve root write error.
        }
        throw error
      }

      sqlite.exec('PRAGMA foreign_keys = ON')

      const fkViolations = sqlite.prepare('PRAGMA foreign_key_check').all() as {
        table: string
        rowid: number
        parent: string
        fkid: number
      }[]
      if (fkViolations.length > 0) {
        throw new Error(
          `SQLite foreign_key_check failed for org ${orgId}: ${JSON.stringify(fkViolations)}`,
        )
      }

      const integrityRow = sqlite.prepare('PRAGMA integrity_check').get() as
        { integrity_check?: string } | undefined
      const integrityCheck = integrityRow?.integrity_check ?? 'unknown'
      if (integrityCheck !== 'ok') {
        throw new Error(`SQLite integrity_check failed for org ${orgId}: ${String(integrityCheck)}`)
      }

      const parity: ExportTableParity[] = []
      let totalRows = 0

      for (const table of exportedTables) {
        const cols = schemaByTable.get(table)!
        const expected = pgSnapshot.get(table)!
        const colNames = cols.map((c) => c.name)
        const selectList = colNames.map((name) => escapeIdent(name)).join(', ')
        const rawReadback = sqlite
          .prepare(`SELECT ${selectList} FROM ${escapeIdent(table)}`)
          .all() as Record<string, unknown>[]

        const normalizedReadback = rawReadback.map((raw) => {
          const record: Record<string, ExportScalar> = {}
          for (const col of cols) {
            record[col.name] = normalizeExportValue(raw[col.name], col.affinity)
          }
          return record
        })

        const sqliteCount = normalizedReadback.length
        const pgCount = expected.rows.length
        const sqliteSha256 = canonicalTableHash(colNames, normalizedReadback)

        if (pgCount !== sqliteCount || expected.pgSha256 !== sqliteSha256) {
          throw new Error(
            `Parity mismatch on table ${table} for org ${orgId}: ` +
              `pg=${pgCount}/${expected.pgSha256}, sqlite=${sqliteCount}/${sqliteSha256}`,
          )
        }

        totalRows += sqliteCount
        parity.push({
          table,
          pgCount,
          sqliteCount,
          pgSha256: expected.pgSha256,
          sqliteSha256,
        })
      }

      sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      sqlite.close()
      closed = true

      for (const walArtifact of [`${tmpPath}-wal`, `${tmpPath}-shm`]) {
        if (existsSync(walArtifact)) rmSync(walArtifact, { force: true })
      }

      renameSync(tmpPath, targetPath)

      return {
        orgId,
        dbPath: targetPath,
        integrityCheck,
        foreignKeyViolations: fkViolations.length,
        totalRows,
        tables: parity,
      }
    } finally {
      if (!closed) {
        try {
          sqlite.close()
        } catch {
          // Ignore close errors during unwind.
        }
      }
    }
  } catch (error) {
    unlinkTempFiles(tmpPath)
    throw error
  }
}

/**
 * Exports one Organisation from Postgres into `<dataDir>/orgs/<orgId>.db` and
 * throws unless every table passes FK, integrity, row count, and SHA-256 parity.
 */
export async function exportOrgFromPostgres(options: ExportOrgOptions): Promise<ExportOrgReport> {
  const sql = createPostgresClient(options.databaseUrl)
  try {
    return await exportWithClient(sql, options)
  } finally {
    await sql.end()
  }
}

/**
 * Exports every Organisation listed in Postgres `"orgs"` sequentially into
 * `<dataDir>/orgs/<orgId>.db`.
 */
export async function exportAllOrgsFromPostgres(
  options: ExportAllOptions,
): Promise<readonly ExportOrgReport[]> {
  const sql = createPostgresClient(options.databaseUrl)
  try {
    const orgRows = await sql<{ id: string }[]>`SELECT "id" FROM "orgs" ORDER BY "id"`
    const reports: ExportOrgReport[] = []
    for (const row of orgRows) {
      reports.push(
        await exportWithClient(sql, {
          databaseUrl: options.databaseUrl,
          orgId: row.id,
          ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
          ...(options.overwrite !== undefined ? { overwrite: options.overwrite } : {}),
          ...(options.migrationsDir !== undefined ? { migrationsDir: options.migrationsDir } : {}),
        }),
      )
    }
    return reports
  } finally {
    await sql.end()
  }
}
