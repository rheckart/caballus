/**
 * The only sanctioned way to reach an Organisation's database (ADR 0033, ADR 0007).
 *
 * Physical tenancy replaces Postgres row-level security: each `OrgId` maps to
 * `<DATA_DIR>/orgs/<orgId>.db`, opened fail-closed if provisioned and
 * serialized on a per-Organisation `BEGIN IMMEDIATE` transaction lock so
 * concurrent writers wait on `busy_timeout` instead of hitting write-upgrade
 * `SQLITE_BUSY` errors.
 *
 * The branded `OrgId` stays the compile-time guard (`src/server/request-context.ts`),
 * and the `dbClient` ESLint rule keeps every other module importing from here.
 */
import { withOrgLock, type Database } from './client'

declare const orgIdBrand: unique symbol

/** An organisation id that came from the request, not from a row. */
export type OrgId = string & { readonly [orgIdBrand]: true }

/** The handle inside a `BEGIN IMMEDIATE` Organisation transaction. */
export type OrgScopedDatabase = Parameters<Parameters<Database['transaction']>[0]>[0]

export interface OrgScope {
  readonly orgId: OrgId
  /** Runs `work` inside a `BEGIN IMMEDIATE` transaction against this org's DB. */
  run<T>(work: (db: OrgScopedDatabase) => Promise<T>): Promise<T>
}

export {
  closeDb,
  closeOrgDb,
  dataDir,
  orgDbPath,
  OrgDatabaseNotProvisionedError,
  setDataDirForTest,
} from './client'

export function forOrg(orgId: OrgId): OrgScope {
  return {
    orgId,
    run(work) {
      return withOrgLock(orgId, (db) => db.transaction(work, { behavior: 'immediate' }))
    },
  }
}
