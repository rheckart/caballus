/**
 * Postgres -> per-Organisation SQLite export CLI (`npm run db:export-pg`, ADR 0033).
 *
 * Usage:
 *   npm run db:export-pg -- (--org <orgId> | --all) [--database-url <url>] [--data-dir <dir>] [--overwrite]
 */
import { resolve } from 'node:path'

import { exportAllOrgsFromPostgres, exportOrgFromPostgres } from './export-pg-to-sqlite'
import { dataDir } from './for-org'

interface ExportCliArgs {
  readonly databaseUrl: string
  readonly orgId?: string
  readonly all: boolean
  readonly dataDir?: string
  readonly overwrite: boolean
}

function parseExportCliArgs(argv: readonly string[]): ExportCliArgs {
  let databaseUrl = process.env.DATABASE_URL
  let orgId: string | undefined
  let all = false
  let targetDataDir: string | undefined
  let overwrite = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--database-url') {
      const value = argv[i + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error('--database-url requires a non-empty Postgres connection string')
      }
      databaseUrl = value.trim()
      i += 1
    } else if (arg === '--org') {
      const value = argv[i + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error('--org requires a non-empty organisation id')
      }
      orgId = value.trim()
      i += 1
    } else if (arg === '--all') {
      all = true
    } else if (arg === '--data-dir') {
      const value = argv[i + 1]
      if (value === undefined || value.trim() === '' || value.startsWith('-')) {
        throw new Error('--data-dir requires a directory path')
      }
      targetDataDir = resolve(value)
      i += 1
    } else if (arg === '--overwrite') {
      overwrite = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (databaseUrl === undefined || databaseUrl.trim() === '') {
    throw new Error('Postgres URL is required via --database-url or DATABASE_URL')
  }
  if (all && orgId !== undefined) {
    throw new Error('Pass either --org <orgId> or --all, not both')
  }
  if (!all && orgId === undefined) {
    throw new Error('Specify --org <orgId> or --all')
  }

  return {
    databaseUrl,
    ...(orgId !== undefined ? { orgId } : {}),
    all,
    ...(targetDataDir !== undefined ? { dataDir: targetDataDir } : {}),
    overwrite,
  }
}

try {
  const args = parseExportCliArgs(process.argv.slice(2))
  const resolvedDataDir = args.dataDir ?? dataDir()

  const reports = args.all
    ? await exportAllOrgsFromPostgres({
        databaseUrl: args.databaseUrl,
        dataDir: resolvedDataDir,
        overwrite: args.overwrite,
      })
    : [
        await exportOrgFromPostgres({
          databaseUrl: args.databaseUrl,
          orgId: args.orgId!,
          dataDir: resolvedDataDir,
          overwrite: args.overwrite,
        }),
      ]

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      dataDir: resolvedDataDir,
      count: reports.length,
      reports,
    })}\n`,
  )
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })}\n`,
  )
  process.exit(1)
}
