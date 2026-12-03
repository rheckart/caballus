import { sql } from 'drizzle-orm'

/** Current UTC epoch milliseconds expression for SQLite `timestamp_ms` columns. */
export const sqliteNow = sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`

/** SQLite epoch-ms expression offset by `offsetMs` (negative offsets look backward). */
export function sqliteNowOffsetMs(offsetMs: number) {
  return sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER) + ${offsetMs})`
}
