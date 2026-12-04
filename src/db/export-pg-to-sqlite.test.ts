import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { buildApi } from '../server/api/app'
import { actorFrom } from '../server/auth/actor'
import { DEV_SESSION_COOKIE_NAME, signSessionToken } from '../server/auth/auth'
import { setRescues } from '../server/rescues'
import { API_BASE } from '../shared/api-client'
import { now } from '../shared/time'
import { servingRescue, TEST_HOST } from '../test/rescue'
import {
  canonicalTableHash,
  exportOrgFromPostgres,
  normalizeExportValue,
} from './export-pg-to-sqlite'
import { closeDb, setDataDirForTest } from './for-org'
import { sqliteIdempotency } from './idempotency'

const ORG_A = '01950000-0000-7000-8000-0000000000aa'
const ORG_B = '01950000-0000-7000-8000-0000000000bb'

const VOL_ALICE = '01950000-0001-7000-8000-000000000001'
const VOL_BOB = '01950000-0002-7000-8000-000000000002'

const SHIFT_TYPE_A = 'morning'
const SHIFT_TYPE_B = 'evening'

const HORSE_A = '01950000-0010-7000-8000-000000000001'
const HORSE_B = '01950000-0010-7000-8000-000000000002'

const SPACE_A = '01950000-0020-7000-8000-000000000001'
const SPACE_B = '01950000-0020-7000-8000-000000000002'

const SUPPLIER_A = '01950000-0030-7000-8000-000000000001'
const PRODUCT_A = '01950000-0031-7000-8000-000000000001'

const PATTERN_A = '01950000-0040-7000-8000-000000000001'
const SHIFT_A = '01950000-0041-7000-8000-000000000001'

const READING_A = '01950000-0050-7000-8000-000000000001'
const HOUR_A = '01950000-0051-7000-8000-000000000001'

const TEST_SECRET = '0123456789abcdef0123456789abcdef'

describe('export value normalization and canonical hashing', () => {
  it('normalizes REAL, INTEGER, and TEXT affinities deterministically', () => {
    expect(normalizeExportValue(null, 'TEXT')).toBeNull()
    expect(normalizeExportValue(undefined, 'INTEGER')).toBeNull()

    expect(normalizeExportValue(true, 'INTEGER')).toBe(1)
    expect(normalizeExportValue(false, 'INTEGER')).toBe(0)
    expect(normalizeExportValue('39.4143', 'REAL')).toBe(39.4143)
    expect(normalizeExportValue(-0, 'REAL')).toBe(0)
    expect(normalizeExportValue(-0, 'INTEGER')).toBe(0)
    expect(normalizeExportValue(42n, 'INTEGER')).toBe(42)
    expect(normalizeExportValue('2026-09-12', 'TEXT')).toBe('2026-09-12')

    const fakeDate = {
      getTime: () => 1789214400123.8,
      toISOString: () => '2026-09-12T12:00:00.123Z',
    }
    expect(normalizeExportValue(fakeDate, 'INTEGER')).toBe(1789214400123)
    expect(normalizeExportValue(fakeDate, 'TEXT')).toBe('2026-09-12')

    expect(normalizeExportValue([], 'TEXT')).toBe('[]')
    expect(normalizeExportValue(['contacts', 'spaces'], 'TEXT')).toBe('["contacts","spaces"]')
    expect(normalizeExportValue({ key: 'value' }, 'TEXT')).toBe('{"key":"value"}')

    expect(() => normalizeExportValue('not-a-number', 'REAL')).toThrow()
    expect(() => normalizeExportValue(Number.NaN, 'INTEGER')).toThrow()
    expect(() => normalizeExportValue(new Set(['a']), 'TEXT')).toThrow()
  })

  it('produces identical hashes for Postgres jsonb/timestamp and SQLite text/int orgs setup columns', () => {
    const cols = ['id', 'setup_dismissed_at', 'setup_dismissed_by', 'setup_skipped_steps'] as const
    const fakeDismissedAt = {
      getTime: () => 1789214400123,
      toISOString: () => '2026-09-12T12:00:00.123Z',
    }
    const fromPg = {
      id: normalizeExportValue(ORG_A, 'TEXT'),
      setup_dismissed_at: normalizeExportValue(fakeDismissedAt, 'INTEGER'),
      setup_dismissed_by: normalizeExportValue(VOL_ALICE, 'TEXT'),
      setup_skipped_steps: normalizeExportValue(['contacts', 'spaces'], 'TEXT'),
    }
    const fromSqlite = {
      id: normalizeExportValue(ORG_A, 'TEXT'),
      setup_dismissed_at: normalizeExportValue(1789214400123, 'INTEGER'),
      setup_dismissed_by: normalizeExportValue(VOL_ALICE, 'TEXT'),
      setup_skipped_steps: normalizeExportValue('["contacts","spaces"]', 'TEXT'),
    }

    expect(fromPg).toEqual(fromSqlite)
    expect(canonicalTableHash(cols, [fromPg])).toBe(canonicalTableHash(cols, [fromSqlite]))
  })

  it('produces order-independent table hashes sensitive to data and column order', () => {
    const cols = ['id', 'name', 'score'] as const
    const r1 = { id: '1', name: 'Alpha', score: 10.5 }
    const r2 = { id: '2', name: 'Beta', score: null }

    expect(canonicalTableHash(cols, [r1, r2])).toBe(canonicalTableHash(cols, [r2, r1]))
    expect(canonicalTableHash(cols, [r1, r2])).not.toBe(
      canonicalTableHash(cols, [r1, { ...r2, score: 0 }]),
    )
    expect(canonicalTableHash(cols, [])).toBe(canonicalTableHash(cols, []))
  })
})

const pgAdminUrl = process.env.PG_EXPORT_TEST_URL
const REHEARSAL_DB = 'caballus_export_rehearsal'

function dbUrlFor(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl)
  parsed.pathname = `/${databaseName}`
  return parsed.toString()
}

describe.skipIf(!pgAdminUrl)('live Postgres 18 -> per-org SQLite rehearsal', () => {
  const tempDirs: string[] = []
  let rehearsalUrl = ''

  function makeTempDataDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'caballus-pg-export-'))
    tempDirs.push(dir)
    return dir
  }

  beforeAll(async () => {
    const adminSql = postgres(pgAdminUrl!, { max: 1 })
    try {
      await adminSql.unsafe(`DROP DATABASE IF EXISTS "${REHEARSAL_DB}" WITH (FORCE)`)
      await adminSql.unsafe(`CREATE DATABASE "${REHEARSAL_DB}"`)
    } finally {
      await adminSql.end()
    }

    rehearsalUrl = dbUrlFor(pgAdminUrl!, REHEARSAL_DB)
    const sql = postgres(rehearsalUrl, { max: 1 })
    try {
      const migrationsDir = resolve(process.cwd(), 'src', 'db', 'migrations')
      const files = readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort((a, b) => a.localeCompare(b))

      for (const file of files) {
        const content = readFileSync(join(migrationsDir, file), 'utf8')
        for (const chunk of content.split('--> statement-breakpoint')) {
          const stmt = chunk.trim()
          if (stmt.length > 0) {
            await sql.unsafe(stmt)
          }
        }
      }

      const futureExpiryMs = Number(now()) + 86_400_000
      const fixedNowIso = '2026-09-12T12:00:00.000Z'

      // Two distinct organisations (Org A & Org B).
      await sql.unsafe(
        `INSERT INTO "orgs" ("id", "name", "time_zone", "barn_latitude", "barn_longitude", "uses_urgent_sms", "created_at")
         VALUES
           ($1, 'Alpha Rescue', 'America/New_York', 39.4143, -77.4105, true, $3),
           ($2, 'Beta Rescue', 'America/Chicago', 38.9072, -77.0369, false, $3)`,
        [ORG_A, ORG_B, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "shift_types" ("id", "org_id", "name", "position", "created_at")
         VALUES
           ($1, $2, 'Morning', 1, $5),
           ($3, $4, 'Evening', 2, $5)`,
        [SHIFT_TYPE_A, ORG_A, SHIFT_TYPE_B, ORG_B, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "volunteers" ("id", "org_id", "name", "email", "mobile", "sms_consent_at", "sms_consent_recorded_by", "date_of_birth", "created_at")
         VALUES
           ($1, $3, 'Alice Barn', 'alice@rescue-a.test', '+15555550101', $5, $1, '1990-05-14', $5),
           ($2, $4, 'Bob Beta', 'bob@rescue-b.test', '+15555550202', $5, $2, '1988-03-20', $5)`,
        [VOL_ALICE, VOL_BOB, ORG_A, ORG_B, fixedNowIso],
      )

      await sql.unsafe(
        `UPDATE "orgs"
         SET "setup_dismissed_at" = $2,
             "setup_dismissed_by" = $3,
             "setup_skipped_steps" = '["contacts","spaces"]'::jsonb
         WHERE "id" = $1`,
        [ORG_A, fixedNowIso, VOL_ALICE],
      )

      await sql.unsafe(
        `INSERT INTO "volunteer_roles" ("org_id", "volunteer_id", "role", "granted_at", "granted_by")
         VALUES
           ($1, $2, 'president', $5, $2),
           ($3, $4, 'volunteer', $5, $4)`,
        [ORG_A, VOL_ALICE, ORG_B, VOL_BOB, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "user" ("id", "name", "email", "email_verified", "created_at", "updated_at")
         VALUES
           ('user-alice', 'Alice Barn', 'alice@rescue-a.test', true, $1, $1),
           ('user-bob', 'Bob Beta', 'bob@rescue-b.test', true, $1, $1)`,
        [fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "volunteer_accounts" ("org_id", "volunteer_id", "user_id", "claimed_at")
         VALUES
           ($1, $2, 'user-alice', $5),
           ($3, $4, 'user-bob', $5)`,
        [ORG_A, VOL_ALICE, ORG_B, VOL_BOB, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "session" ("id", "token", "user_id", "expires_at", "ip_address", "user_agent", "created_at", "updated_at")
         VALUES
           ('sess-alice', 'tok-alpha-live-session', 'user-alice', to_timestamp($1::double precision / 1000.0), '127.0.0.1', 'vitest-agent', $2, $2),
           ('sess-bob', 'tok-beta-live-session', 'user-bob', to_timestamp($1::double precision / 1000.0), '127.0.0.2', 'vitest-agent', $2, $2)`,
        [futureExpiryMs, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "verification" ("id", "identifier", "value", "expires_at", "created_at", "updated_at")
         VALUES ('verif-otp-1', 'sign-in-otp-temp', '123456', to_timestamp($1::double precision / 1000.0), $2, $2)`,
        [futureExpiryMs, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "horses" ("id", "org_id", "name", "halter_colour", "created_at")
         VALUES
           ($1, $3, 'Clover', 'green', $5),
           ($2, $4, 'Bandit', 'blue', $5)`,
        [HORSE_A, HORSE_B, ORG_A, ORG_B, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "spaces" ("id", "org_id", "kind", "name", "created_at")
         VALUES
           ($1, $3, 'stall', 'Stall 1', $5),
           ($2, $4, 'paddock', 'West Paddock', $5)`,
        [SPACE_A, SPACE_B, ORG_A, ORG_B, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "horse_space_assignments" ("org_id", "horse_id", "kind", "space_id", "assigned_at", "assigned_by")
         VALUES ($1, $2, 'home', $3, $4, $5)`,
        [ORG_A, HORSE_A, SPACE_A, fixedNowIso, VOL_ALICE],
      )

      await sql.unsafe(
        `INSERT INTO "horse_measurements" ("id", "org_id", "horse_id", "kind", "value", "method", "taken_on", "recorded_by", "recorded_at")
         VALUES ('01950000-0011-7000-8000-000000000001', $1, $2, 'weight_lb', 1050.5, 'scale', '2026-09-10', $3, $4)`,
        [ORG_A, HORSE_A, VOL_ALICE, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "suppliers" ("id", "org_id", "name", "created_at")
         VALUES ($1, $2, 'Valley Feed', $3)`,
        [SUPPLIER_A, ORG_A, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "products" ("id", "org_id", "name", "kind", "supplier_id", "prescription", "reorder_point_days", "created_at")
         VALUES ($1, $2, 'Timothy Hay', 'hay', $3, false, 10, $4)`,
        [PRODUCT_A, ORG_A, SUPPLIER_A, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "days_of_supply_readings" ("id", "org_id", "product_id", "days_remaining", "counted_on", "recorded_by", "recorded_at")
         VALUES ('01950000-0032-7000-8000-000000000001', $1, $2, 14.25, '2026-09-12', $3, $4)`,
        [ORG_A, PRODUCT_A, VOL_ALICE, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "shift_patterns" ("id", "org_id", "weekday", "shift_type", "start_time", "target_headcount", "created_at", "created_by")
         VALUES ($1, $2, 'saturday', $3, '08:30:00', 2, $4, $5)`,
        [PATTERN_A, ORG_A, SHIFT_TYPE_A, fixedNowIso, VOL_ALICE],
      )

      await sql.unsafe(
        `INSERT INTO "shifts" ("id", "org_id", "pattern_id", "day", "shift_type", "start_time", "target_headcount", "staffing_mode", "created_at", "created_by")
         VALUES ($1, $2, $3, '2026-09-12', $4, '08:30:00', 2, 'planned', $5, $6)`,
        [SHIFT_A, ORG_A, PATTERN_A, SHIFT_TYPE_A, fixedNowIso, VOL_ALICE],
      )

      await sql.unsafe(
        `INSERT INTO "threshold_versions" ("id", "org_id", "horse_id", "kind", "stance", "value_f", "metric", "provider", "valid_from", "created_at", "created_by")
         VALUES ('01950000-0045-7000-8000-000000000001', $1, $2, 'blanket', 'below', 28.5, 'apparent', 'nws', '2026-01-01', $3, $4)`,
        [ORG_A, HORSE_A, fixedNowIso, VOL_ALICE],
      )

      await sql.unsafe(
        `INSERT INTO "weather_readings" ("id", "org_id", "day", "provider", "stale", "fetched_at", "recorded_at", "recorded_by")
         VALUES ($1, $2, '2026-09-12', 'nws', false, $3, $3, $4)`,
        [READING_A, ORG_A, fixedNowIso, VOL_ALICE],
      )

      await sql.unsafe(
        `INSERT INTO "weather_reading_hours" ("id", "org_id", "reading_id", "at", "day", "hour", "air_temp_f", "apparent_temp_f", "precipitation")
         VALUES ($1, $2, $3, $4, '2026-09-12', 8, 31.25, 27.5, false)`,
        [HOUR_A, ORG_A, READING_A, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "announcements" ("id", "org_id", "text", "expires_on", "authored_by", "authored_at")
         VALUES ('01950000-0060-7000-8000-000000000001', $1, 'Check water troughs', '2026-12-31', $2, $3)`,
        [ORG_A, VOL_ALICE, fixedNowIso],
      )

      await sql.unsafe(
        `INSERT INTO "contacts" ("id", "org_id", "name", "number", "purpose", "pinned", "created_at")
         VALUES ('01950000-0061-7000-8000-000000000001', $1, 'Dr. Vet', '+15555550999', 'Emergency vet', true, $2)`,
        [ORG_A, fixedNowIso],
      )
    } finally {
      await sql.end()
    }
  })

  afterEach(async () => {
    await closeDb()
    setDataDirForTest(null)
    setRescues(new Map())
  })

  afterAll(async () => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
    const adminSql = postgres(pgAdminUrl!, { max: 1 })
    try {
      await adminSql.unsafe(`DROP DATABASE IF EXISTS "${REHEARSAL_DB}" WITH (FORCE)`)
    } finally {
      await adminSql.end()
    }
  })

  it('exports Org A losslessly with FK/integrity checks, SHA-256 parity, and zero Org B rows', async () => {
    const tempDataDir = makeTempDataDir()
    const report = await exportOrgFromPostgres({
      databaseUrl: rehearsalUrl,
      orgId: ORG_A,
      dataDir: tempDataDir,
    })

    expect(report.integrityCheck).toBe('ok')
    expect(report.foreignKeyViolations).toBe(0)
    expect(report.tables).toHaveLength(46)

    for (const table of report.tables) {
      expect(table.pgCount, `row count parity for ${table.table}`).toBe(table.sqliteCount)
      expect(table.pgSha256, `SHA-256 parity for ${table.table}`).toBe(table.sqliteSha256)
    }

    const sqlite = new DatabaseSync(report.dbPath, { readOnly: true })
    try {
      const orgRows = sqlite
        .prepare(
          'SELECT id, barn_latitude, barn_longitude, setup_dismissed_at, setup_dismissed_by, setup_skipped_steps FROM orgs',
        )
        .all()
      expect(orgRows).toEqual([
        {
          id: ORG_A,
          barn_latitude: 39.4143,
          barn_longitude: -77.4105,
          setup_dismissed_at: 1789214400000,
          setup_dismissed_by: VOL_ALICE,
          setup_skipped_steps: '["contacts","spaces"]',
        },
      ])

      const volunteerRows = sqlite
        .prepare('SELECT id, email, date_of_birth, sms_consent_recorded_by FROM volunteers')
        .all()
      expect(volunteerRows).toEqual([
        {
          id: VOL_ALICE,
          email: 'alice@rescue-a.test',
          date_of_birth: '1990-05-14',
          sms_consent_recorded_by: VOL_ALICE,
        },
      ])

      const horseRows = sqlite.prepare('SELECT id, name FROM horses').all()
      expect(horseRows).toEqual([{ id: HORSE_A, name: 'Clover' }])

      const measurementRows = sqlite.prepare('SELECT value, taken_on FROM horse_measurements').all()
      expect(measurementRows).toEqual([{ value: 1050.5, taken_on: '2026-09-10' }])

      const supplyRows = sqlite
        .prepare('SELECT days_remaining, counted_on FROM days_of_supply_readings')
        .all()
      expect(supplyRows).toEqual([{ days_remaining: 14.25, counted_on: '2026-09-12' }])

      const shiftRows = sqlite.prepare('SELECT id, day, start_time FROM shifts').all()
      expect(shiftRows).toEqual([{ id: SHIFT_A, day: '2026-09-12', start_time: '08:30:00' }])

      const sessionRows = sqlite.prepare('SELECT token, volunteer_id FROM session').all()
      expect(sessionRows).toEqual([{ token: 'tok-alpha-live-session', volunteer_id: VOL_ALICE }])

      const verifRows = sqlite.prepare('SELECT id FROM verification').all()
      expect(verifRows).toEqual([])
    } finally {
      sqlite.close()
    }
  })

  it('preserves Better Auth HMAC session cookies against exported SQLite while rejecting Org B', async () => {
    const tempDataDir = makeTempDataDir()
    await exportOrgFromPostgres({
      databaseUrl: rehearsalUrl,
      orgId: ORG_A,
      dataDir: tempDataDir,
    })

    const originalSecret = process.env.BETTER_AUTH_SECRET
    process.env.BETTER_AUTH_SECRET = TEST_SECRET
    try {
      setDataDirForTest(tempDataDir)
      const orgIdA = servingRescue(ORG_A)

      const aliceCookie = `${DEV_SESSION_COOKIE_NAME}=${signSessionToken('tok-alpha-live-session', TEST_SECRET)}`
      const aliceReq = new Request(`http://${TEST_HOST}${API_BASE}/me`, {
        headers: { cookie: aliceCookie },
      })
      const actor = await actorFrom(orgIdA, aliceReq)
      expect(actor).not.toBeNull()
      expect(actor?.volunteerId).toBe(VOL_ALICE)
      expect(actor?.domainScopes).toContain('grants')

      const testApi = buildApi({ idempotency: sqliteIdempotency() })
      const meResponse = await testApi.fetch(aliceReq)
      expect(meResponse.status).toBe(200)
      const meBody = (await meResponse.json()) as Record<string, unknown>
      expect(meBody.volunteerId).toBe(VOL_ALICE)
      expect(meBody.name).toBe('Alice Barn')
      expect(meBody.email).toBe('alice@rescue-a.test')

      const bobCookie = `${DEV_SESSION_COOKIE_NAME}=${signSessionToken('tok-beta-live-session', TEST_SECRET)}`
      const bobReq = new Request(`http://${TEST_HOST}${API_BASE}/me`, {
        headers: { cookie: bobCookie },
      })
      expect(await actorFrom(orgIdA, bobReq)).toBeNull()
      const bobResponse = await testApi.fetch(bobReq)
      expect(bobResponse.status).toBe(401)
    } finally {
      if (originalSecret === undefined) {
        delete process.env.BETTER_AUTH_SECRET
      } else {
        process.env.BETTER_AUTH_SECRET = originalSecret
      }
    }
  })
})
