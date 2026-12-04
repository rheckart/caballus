/**
 * Per-Organisation SQLite database handles (ADR 0033).
 *
 * Nothing outside `src/db/for-org.ts` imports this module (`dbClient` ESLint
 * guardrail, ADR 0016). Physical tenancy lives on the filesystem: each
 * Organisation owns `<DATA_DIR>/orgs/<orgId>.db`, opened fail-closed only if
 * already provisioned and migrated.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy'

import * as schema from './schema'

const ORG_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class OrgDatabaseNotProvisionedError extends Error {
  readonly orgId: string
  readonly dbPath: string

  constructor(orgId: string, dbPath: string) {
    super(`Organisation database is not provisioned for ${orgId} (${dbPath}).`)
    this.name = 'OrgDatabaseNotProvisionedError'
    this.orgId = orgId
    this.dbPath = dbPath
  }
}

export type Database = SqliteRemoteDatabase<typeof schema>

interface OrgHandle {
  readonly dbPath: string
  readonly raw: DatabaseSync
  readonly db: Database
  lock: Promise<void>
}

const handles = new Map<string, OrgHandle>()
const activeOrgLocks = new AsyncLocalStorage<ReadonlySet<string>>()
let dataDirOverride: string | null = null

export function dataDir(): string {
  if (dataDirOverride !== null) return dataDirOverride
  for (const candidate of [process.env.CABALLUS_DATA_DIR, process.env.DATA_DIR]) {
    if (candidate !== undefined && candidate.trim() !== '') {
      return resolve(candidate)
    }
  }
  return resolve(process.cwd(), 'data')
}

export function orgDbPath(orgId: string): string {
  if (!ORG_UUID.test(orgId)) {
    throw new Error(`Invalid organisation id: ${orgId}`)
  }
  return join(dataDir(), 'orgs', `${orgId}.db`)
}

function toSqlParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (
    typeof value === 'object' &&
    'getTime' in value &&
    typeof (value as { getTime: unknown }).getTime === 'function'
  ) {
    return (value as { getTime: () => number }).getTime()
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value
  }
  if (value instanceof Uint8Array) return value
  return String(value)
}

function connectOrgHandle(orgId: string, dbPath: string): OrgHandle {
  if (!existsSync(dbPath)) {
    throw new OrgDatabaseNotProvisionedError(orgId, dbPath)
  }

  const raw = new DatabaseSync(dbPath)
  raw.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA mmap_size = 67108864;',
  )

  const db = drizzle(
    async (query, params, method) => {
      const bound = params.map(toSqlParam)
      const stmt = raw.prepare(query)
      if (method === 'run') {
        stmt.run(...bound)
        return { rows: [] }
      }
      stmt.setReturnArrays(true)
      if (method === 'get') {
        const row = stmt.get(...bound) as unknown as unknown[]
        return { rows: row }
      }
      return { rows: stmt.all(...bound) as unknown as unknown[] }
    },
    { schema },
  )

  return { dbPath, raw, db, lock: Promise.resolve() }
}

function handleFor(orgId: string): OrgHandle {
  const path = orgDbPath(orgId)
  const existing = handles.get(path)
  if (existing !== undefined) return existing
  const created = connectOrgHandle(orgId, path)
  handles.set(path, created)
  return created
}

/** Runs `work` serialized through this Organisation's per-DB write queue. */
export async function withOrgLock<T>(
  orgId: string,
  work: (db: Database) => Promise<T>,
): Promise<T> {
  const conn = handleFor(orgId)
  const active = activeOrgLocks.getStore()
  if (active?.has(conn.dbPath)) {
    throw new Error(
      `Re-entrant org database lock for ${orgId} (${conn.dbPath}). Pass the active OrgScopedDatabase (db) instead of calling forOrg() inside an active transaction.`,
    )
  }
  const prior = conn.lock
  let release!: () => void
  conn.lock = new Promise<void>((resolveLock) => {
    release = resolveLock
  })
  await prior
  try {
    const next = new Set(active)
    next.add(conn.dbPath)
    return await activeOrgLocks.run(next, () => work(conn.db))
  } finally {
    release()
  }
}

/** Switches the SQLite data root for tests and closes prior cached handles. */
export function setDataDirForTest(dir: string | null): void {
  for (const conn of handles.values()) {
    conn.raw.close()
  }
  handles.clear()
  dataDirOverride = dir === null ? null : resolve(dir)
}

/** Closes one Organisation's SQLite handle after draining active work. */
export async function closeOrgDb(orgId: string): Promise<void> {
  const path = orgDbPath(orgId)
  const conn = handles.get(path)
  if (conn === undefined) return
  handles.delete(path)
  await conn.lock.catch(() => {})
  conn.raw.close()
}

/** Closes all cached SQLite handles cleanly. */
export async function closeDb(): Promise<void> {
  const open = [...handles.values()]
  handles.clear()
  for (const conn of open) {
    await conn.lock.catch(() => {})
    conn.raw.close()
  }
}
