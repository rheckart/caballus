/**
 * Out-of-band SQLite migration CLI (`npm run db:migrate`, ADR 0007, ADR 0033).
 *
 * Usage:
 *   npm run db:migrate [-- --org <orgId>] [--data-dir <dir>] [--backup-dir <dir>]
 *
 * Migrates `<dataDir>/orgs/<orgId>.db` when `--org` is supplied, or every
 * `*.db` file under `<dataDir>/orgs/` otherwise.
 */
import { join, resolve } from 'node:path'

import { dataDir } from './for-org'
import { migrateAllOrgDatabases, migrateOrgDatabase } from './migrate'

interface MigrateCliArgs {
  readonly orgId?: string
  readonly dataDir?: string
  readonly backupDir?: string
}

function parseMigrateCliArgs(argv: readonly string[]): MigrateCliArgs {
  let orgId: string | undefined
  let targetDataDir: string | undefined
  let backupDir: string | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--org') {
      const value = argv[i + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error('--org requires a non-empty organisation id')
      }
      if (value.includes('/') || value.includes('\\') || value.includes('..')) {
        throw new Error(`Invalid organisation id: ${value}`)
      }
      orgId = value.trim()
      i += 1
    } else if (arg === '--data-dir') {
      const value = argv[i + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error('--data-dir requires a directory path')
      }
      targetDataDir = resolve(value)
      i += 1
    } else if (arg === '--backup-dir') {
      const value = argv[i + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error('--backup-dir requires a directory path')
      }
      backupDir = resolve(value)
      i += 1
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return {
    ...(orgId !== undefined ? { orgId } : {}),
    ...(targetDataDir !== undefined ? { dataDir: targetDataDir } : {}),
    ...(backupDir !== undefined ? { backupDir } : {}),
  }
}

try {
  const args = parseMigrateCliArgs(process.argv.slice(2))
  const baseDataDir = args.dataDir ?? dataDir()

  if (args.orgId !== undefined) {
    const file = `${args.orgId}.db`
    const dbPath = join(baseDataDir, 'orgs', file)
    const backupPath = args.backupDir !== undefined ? join(args.backupDir, file) : undefined
    const result = migrateOrgDatabase(dbPath, backupPath !== undefined ? { backupPath } : undefined)
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        dataDir: baseDataDir,
        count: 1,
        results: [result],
      })}\n`,
    )
  } else {
    const results = migrateAllOrgDatabases(
      baseDataDir,
      args.backupDir !== undefined ? { backupDir: args.backupDir } : undefined,
    )
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        dataDir: baseDataDir,
        count: results.length,
        results,
      })}\n`,
    )
  }
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })}\n`,
  )
  process.exit(1)
}
