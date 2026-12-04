/**
 * `npm run bootstrap` against provisioned per-Organisation SQLite databases
 * (ADR 0008, ADR 0031, ADR 0033).
 */
import { asc, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import {
  orgs,
  releaseSignatures,
  releaseVersions,
  shiftTypes,
  volunteerRoles,
} from '../../db/schema'
import { dayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { peopleList } from '../roster/people'
import { publishReleaseVersion } from '../roster/releases'
import { bootstrap, runBootstrap } from './bootstrap'

const FRONT_BARN = '00000000-0000-0000-0000-0000000000f1'

describe('bootstrap', () => {
  let dataDir: TestDataDir

  beforeAll(() => {
    dataDir = createTestDataDir()
  })

  function orgId(): OrgId {
    return FRONT_BARN as OrgId
  }

  afterEach(async () => {
    await dataDir.wipeOrg(orgId())
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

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
    expect(person?.gaps).not.toContain('no_current_release')

    const [signature] = await forOrg(orgId()).run((db) =>
      db.select({ recordedBy: releaseSignatures.recordedBy }).from(releaseSignatures),
    )
    expect(signature?.recordedBy).toBeNull()
  })

  it('signs against an already-published Release Version rather than inventing one', async () => {
    await dataDir.provisionOrg(orgId(), {
      name: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
    })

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

    const versions = await forOrg(orgId()).run((db) =>
      db.select({ id: releaseVersions.id, label: releaseVersions.label }).from(releaseVersions),
    )
    expect(versions).toHaveLength(1)

    const [signature] = await forOrg(orgId()).run((db) =>
      db.select({ releaseVersionId: releaseSignatures.releaseVersionId }).from(releaseSignatures),
    )
    expect(signature?.releaseVersionId).toBe(published.id)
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

    const signatures = await forOrg(orgId()).run((db) =>
      db.select({ id: releaseSignatures.id }).from(releaseSignatures),
    )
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
      const [org] = await forOrg((minted ?? '') as OrgId).run((db) =>
        db.select({ name: orgs.name }).from(orgs),
      )
      expect(org?.name).toBe('Back Barn Rescue')
      await dataDir.wipeOrg((minted ?? '') as OrgId)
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
      const orgRows = await forOrg(orgId()).run((db) =>
        db.select({ id: orgs.id }).from(orgs).where(eq(orgs.id, FRONT_BARN)),
      )
      expect(orgRows).toHaveLength(1)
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

      const [org] = await forOrg(orgId()).run((db) =>
        db
          .select({
            orientationRequired: orgs.orientationRequired,
            releaseRequired: orgs.releaseRequired,
            consentRequired: orgs.consentRequired,
            usesMedicationAuthority: orgs.usesMedicationAuthority,
            usesLeads: orgs.usesLeads,
            usesWeather: orgs.usesWeather,
            usesSupplies: orgs.usesSupplies,
            usesBoard: orgs.usesBoard,
            usesAttendance: orgs.usesAttendance,
            usesHorseRecords: orgs.usesHorseRecords,
            usesUrgentSms: orgs.usesUrgentSms,
          })
          .from(orgs)
          .where(eq(orgs.id, FRONT_BARN)),
      )
      expect(Object.values(org ?? {})).toEqual(Array(11).fill(false))
      expect(
        await forOrg(orgId()).run((db) => db.select({ id: shiftTypes.id }).from(shiftTypes)),
      ).toEqual([])
    })

    it('seeds a rescue with the barn’s three Shift Types and a farm with none (#135)', async () => {
      await runBootstrap([
        '--org',
        FRONT_BARN,
        '--shape',
        'rescue',
        'Shaped rescue',
        'America/New_York',
        'Grace Whittaker',
        'grace-rescue@barn.test',
      ])

      const rescue = await forOrg(orgId()).run((db) =>
        db
          .select({ id: shiftTypes.id, name: shiftTypes.name })
          .from(shiftTypes)
          .orderBy(asc(shiftTypes.position)),
      )
      expect(rescue).toEqual([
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
      const [org] = await forOrg(orgId()).run((db) =>
        db
          .select({
            usesBoard: orgs.usesBoard,
            usesHorseRecords: orgs.usesHorseRecords,
            orientationRequired: orgs.orientationRequired,
          })
          .from(orgs)
          .where(eq(orgs.id, FRONT_BARN)),
      )
      expect(org).toEqual({
        usesBoard: true,
        usesHorseRecords: true,
        orientationRequired: true,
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
      const roles = await forOrg(orgId()).run((db) =>
        db.select({ role: volunteerRoles.role }).from(volunteerRoles),
      )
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
      let [org] = await forOrg(orgId()).run((db) =>
        db
          .select({ lat: orgs.barnLatitude, lon: orgs.barnLongitude })
          .from(orgs)
          .where(eq(orgs.id, FRONT_BARN)),
      )
      expect([Number(org?.lat), Number(org?.lon)]).toEqual([39.4143, -77.4105])

      await runBootstrap(['--org', FRONT_BARN, '--barn', '39.5,-77.5'])
      ;[org] = await forOrg(orgId()).run((db) =>
        db
          .select({ lat: orgs.barnLatitude, lon: orgs.barnLongitude })
          .from(orgs)
          .where(eq(orgs.id, FRONT_BARN)),
      )
      expect([Number(org?.lat), Number(org?.lon)]).toEqual([39.5, -77.5])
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
})
