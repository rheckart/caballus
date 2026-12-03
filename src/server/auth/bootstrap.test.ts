/**
 * `npm run bootstrap`, against a real Postgres — because the claim under test
 * is a claim about rows: that the founding President holds `president`, and
 * that they clear ADR 0017's release gate without anybody having recorded a
 * signature about them.
 *
 * Skipped, loudly, on a machine with no database: `docker compose up -d`, then
 * `psql -f scripts/provision-database.sql` and `npm run db:migrate`.
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeDb, forOrg, type OrgId } from '../../db/for-org'
import { peopleList } from '../roster/people'
import { publishReleaseVersion } from '../roster/releases'
import { dayString } from '../../shared/time'
import { bootstrap, runBootstrap } from './bootstrap'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const FRONT_BARN = '00000000-0000-0000-0000-0000000000f1'

describe.skipIf(!reachable)('bootstrap', () => {
  const owner = postgres(ownerUrl, { max: 1 })

  function orgId(): OrgId {
    return FRONT_BARN as OrgId
  }

  afterEach(async () => {
    await wipe({ keepOrg: false })
  })

  afterAll(async () => {
    await owner.end()
    await closeDb()
  })

  async function wipe({ keepOrg }: { keepOrg: boolean }): Promise<void> {
    await owner`delete from audit_entries where org_id = ${FRONT_BARN}`
    await owner`delete from release_signatures where org_id = ${FRONT_BARN}`
    await owner`delete from release_versions where org_id = ${FRONT_BARN}`
    await owner`delete from volunteer_roles where org_id = ${FRONT_BARN}`
    await owner`delete from volunteers where org_id = ${FRONT_BARN}`
    if (!keepOrg) {
      await owner`delete from shift_types where org_id = ${FRONT_BARN}`
      await owner`delete from orgs where id = ${FRONT_BARN}`
    }
  }

  it('grants the founding President a release signature nobody else could ever record', async () => {
    const member = await bootstrap({
      orgId: FRONT_BARN as OrgId,
      organisation: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
      name: 'Grace Whittaker',
      email: 'grace@barn.test',
    })

    const [person] = await forOrg(orgId()).run((db) =>
      peopleList(db, dayString('2025-01-01'), true),
    )
    expect(person?.id).toBe(member.volunteerId)
    expect(person?.roles).toContain('president')
    // The release gate is the one this fix closes: it must not appear among
    // the gaps, and it would with no signature on file.
    expect(person?.gaps).not.toContain('no_current_release')

    const [signature] = await owner`
      select recorded_by from release_signatures where org_id = ${FRONT_BARN}
    `
    // No actor: the bootstrap floor, not a volunteer vouching for themselves.
    expect(signature?.recorded_by).toBeNull()
  })

  it('signs against an already-published Release Version rather than inventing one', async () => {
    const orgRow = await owner`
      insert into orgs (id, name, time_zone)
      values (${FRONT_BARN}, 'Front Barn Horse Rescue', 'America/New_York')
      returning id
    `
    expect(orgRow.length).toBe(1)

    const published = await forOrg(orgId()).run((db) =>
      publishReleaseVersion(db, orgId(), null, {
        label: 'The real paperwork',
        validFrom: dayString('2020-01-01'),
        obsoletesPrior: false,
      }),
    )

    await bootstrap({
      orgId: FRONT_BARN as OrgId,
      organisation: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
      name: 'Grace Whittaker',
      email: 'grace@barn.test',
    })

    const versions =
      await owner`select id, label from release_versions where org_id = ${FRONT_BARN}`
    expect(versions).toHaveLength(1)

    const [signature] = await owner`
      select release_version_id from release_signatures where org_id = ${FRONT_BARN}
    `
    expect(String(signature?.release_version_id)).toBe(published.id)
  })

  it('does not duplicate the signature on a second, idempotent run', async () => {
    const first = await bootstrap({
      orgId: FRONT_BARN as OrgId,
      organisation: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
      name: 'Grace Whittaker',
      email: 'grace@barn.test',
    })

    const second = await bootstrap({
      orgId: FRONT_BARN as OrgId,
      organisation: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
      name: 'Grace Whittaker',
      email: 'grace@barn.test',
    })
    expect(second.volunteerId).toBe(first.volunteerId)
    expect(second.created).toBe(false)

    const signatures = await owner`
      select id from release_signatures where org_id = ${FRONT_BARN}
    `
    expect(signatures).toHaveLength(1)
  })

  describe('the command, with no organisation configured anywhere (#112)', () => {
    let written = ''

    beforeEach(() => {
      written = ''
      process.exitCode = undefined
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        written += String(chunk)
        return true
      })
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        written += String(chunk)
        return true
      })
    })

    afterEach(() => {
      vi.restoreAllMocks()
      process.exitCode = undefined
    })

    it('mints the organisation and prints the RESCUES entry to add', async () => {
      await runBootstrap(['Back Barn Rescue', 'America/Chicago', 'Hal Moss', 'hal@barn.test'])

      const minted = /"orgId": "([0-9a-f-]{36})"/.exec(written)?.[1]
      expect(minted).toBeDefined()
      expect(written).toContain('Add this rescue to RESCUES')
      const [org] = await owner`select name from orgs where id = ${minted ?? ''}`
      expect(org?.name).toBe('Back Barn Rescue')
      await wipeOrg(minted ?? '')
    })

    it('finishes or re-grants an existing rescue with --org', async () => {
      await runBootstrap([
        '--org',
        FRONT_BARN,
        'Front Barn Horse Rescue',
        'America/New_York',
        'Grace Whittaker',
        'grace@barn.test',
      ])
      await runBootstrap([
        'Front Barn Horse Rescue',
        'America/New_York',
        'Grace Whittaker',
        'grace@barn.test',
        '--org',
        FRONT_BARN,
      ])

      expect(written).toContain('was already a volunteer here, and now holds President')
      expect(written).toContain(`"orgId": "${FRONT_BARN}"`)
      const orgs = await owner`select id from orgs where id = ${FRONT_BARN}`
      expect(orgs).toHaveLength(1)
    })

    it('creates an Organisation with every Feature off under --shape farm (ADR 0031)', async () => {
      await runBootstrap([
        '--org',
        FRONT_BARN,
        '--shape',
        'farm',
        'Front Barn Farm',
        'America/New_York',
        'Mike Dar',
        'mike@farm.test',
      ])

      const [org] = await owner`
        select orientation_required, release_required, consent_required,
          uses_medication_authority, uses_leads, uses_weather, uses_supplies, uses_board,
          uses_attendance, uses_horse_records, uses_urgent_sms
        from orgs where id = ${FRONT_BARN}
      `
      expect(Object.values(org ?? {})).toEqual(Array(11).fill(false))
      expect(await owner`select id from shift_types where org_id = ${FRONT_BARN}`).toEqual([])
    })

    it('seeds a rescue with the barn’s three Shift Types and a farm with none (#135)', async () => {
      const run = (shape: string, org: string) =>
        runBootstrap([
          '--org',
          org,
          '--shape',
          shape,
          `Shaped ${shape}`,
          'America/New_York',
          'Grace Whittaker',
          `grace-${shape}@barn.test`,
        ])
      await run('rescue', FRONT_BARN)

      const rescue = await owner`
        select id, name from shift_types where org_id = ${FRONT_BARN} order by position
      `
      expect(rescue.map((row) => ({ id: row.id as string, name: row.name as string }))).toEqual([
        { id: 'feed_am', name: 'Feed AM' },
        { id: 'lunch', name: 'Lunch' },
        { id: 'feed_pm', name: 'Feed PM' },
      ])
    })

    it('starts a rescue with everything on, and never reshapes one that exists', async () => {
      const run = (shape: string) =>
        runBootstrap([
          '--org',
          FRONT_BARN,
          '--shape',
          shape,
          'Front Barn Horse Rescue',
          'America/New_York',
          'Grace Whittaker',
          'grace@barn.test',
        ])
      await run('rescue')
      await run('farm')

      expect(written).toContain('already existed, so --shape changed nothing')
      const [org] = await owner`
        select uses_board, uses_horse_records, orientation_required from orgs where id = ${FRONT_BARN}
      `
      expect(org).toEqual({
        uses_board: true,
        uses_horse_records: true,
        orientation_required: true,
      })
    })

    it('makes the first officer an Owner under --role owner (ADR 0031)', async () => {
      await runBootstrap([
        '--org',
        FRONT_BARN,
        '--role',
        'owner',
        'Front Barn Farm',
        'America/New_York',
        'Mike Dar',
        'mike@farm.test',
      ])

      expect(written).toContain('Created Front Barn Farm and its first Owner, Mike Dar')
      const roles = await owner`select role from volunteer_roles where org_id = ${FRONT_BARN}`
      expect(roles.map((row) => row.role)).toEqual(['owner'])
    })

    it('refuses a first officer who is not a President or an Owner', async () => {
      await runBootstrap(['--role', 'treasurer', 'A', 'America/New_York', 'B', 'b@barn.test'])

      expect(process.exitCode).toBe(2)
    })

    it('refuses a shape it does not know', async () => {
      await runBootstrap(['--shape', 'ranch', 'A', 'America/New_York', 'B', 'b@barn.test'])

      expect(process.exitCode).toBe(2)
    })

    it('places the barn on create, and moves it on a run that only says --barn (#113)', async () => {
      await runBootstrap([
        '--org',
        FRONT_BARN,
        '--barn',
        '39.4143,-77.4105',
        'Front Barn Horse Rescue',
        'America/New_York',
        'Grace Whittaker',
        'grace@barn.test',
      ])
      let [org] =
        await owner`select barn_latitude, barn_longitude from orgs where id = ${FRONT_BARN}`
      expect([Number(org?.barn_latitude), Number(org?.barn_longitude)]).toEqual([39.4143, -77.4105])

      // The existing rescue's own step, straight after the migration: no name,
      // no President, just where the barn is.
      await runBootstrap(['--org', FRONT_BARN, '--barn', '39.5,-77.5'])
      ;[org] = await owner`select barn_latitude, barn_longitude from orgs where id = ${FRONT_BARN}`
      expect([Number(org?.barn_latitude), Number(org?.barn_longitude)]).toEqual([39.5, -77.5])
      expect(process.exitCode).toBeUndefined()
    })

    it.each([['39.4'], ['north,west'], ['91,0'], ['0,181'], ['39.4,']])(
      'refuses a barn at %s',
      async (barn) => {
        await runBootstrap(['--org', FRONT_BARN, '--barn', barn])
        expect(process.exitCode).toBe(2)
        expect(written).toContain('--barn <lat>,<lon>')
      },
    )

    it('refuses to place a barn for a rescue that does not exist', async () => {
      await expect(runBootstrap(['--org', FRONT_BARN, '--barn', '39,-77'])).rejects.toThrow(
        /no organisation/,
      )
    })

    it('refuses an --org that is not an id, and says how it is used', async () => {
      await runBootstrap(['--org', 'front-barn', 'A', 'America/New_York', 'B', 'b@barn.test'])
      expect(process.exitCode).toBe(2)
      expect(written).toContain('Usage: npm run bootstrap')
    })
  })

  async function wipeOrg(id: string): Promise<void> {
    await owner`delete from audit_entries where org_id = ${id}`
    await owner`delete from release_signatures where org_id = ${id}`
    await owner`delete from release_versions where org_id = ${id}`
    await owner`delete from volunteer_roles where org_id = ${id}`
    await owner`delete from volunteers where org_id = ${id}`
    await owner`delete from shift_types where org_id = ${id}`
    await owner`delete from orgs where id = ${id}`
  }
})
