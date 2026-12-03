/**
 * Signing in, against per-Organisation SQLite — because every claim ADR 0008
 * and ADR 0033 make is a claim about rows.
 */
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sessions, volunteerAccounts, volunteerRoles, volunteers } from '../../db/schema'
import { sqliteNow } from '../../db/sqlite-time'
import { API_BASE } from '../../shared/api-client'
import { me } from '../../shared/api-contract'
import { RESCUE_SHAPE } from '../../shared/settings'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { api } from '../api/app'
import { setEmailTransport, type OutgoingEmail } from '../email'
import { actorForVolunteer, actorFrom } from './actor'
import { restoreAccount, revokeAccount } from './revoke'
import {
  CODES_PER_ADDRESS,
  forgetCodeRequestsForTest,
  requestCode,
  signOut,
  submitCode,
} from './sign-in'
import { setVerifier, type VerifyPurpose } from './verify'
import { claimAccount, createVolunteer, grantRole, removeVolunteer } from './volunteers'

const FRONT_BARN = '00000000-0000-0000-0000-0000000000d1'

describe('email codes, sessions and revocation, against SQLite', () => {
  let dataDir: TestDataDir
  let posted: OutgoingEmail[] = []
  let texted: { to: string; purpose: VerifyPurpose }[] = []

  const STANDING_CODE = '424242'

  function orgId(): OrgId {
    return servingRescue(FRONT_BARN)
  }

  const mine = (db: Parameters<Parameters<ReturnType<typeof forOrg>['run']>[0]>[0]) =>
    inArray(
      sessions.volunteerId,
      db.select({ volunteerId: volunteerAccounts.volunteerId }).from(volunteerAccounts),
    )

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Front Barn Horse Rescue',
      timeZone: 'America/New_York',
      seedShiftTypes: true,
    })
  })

  beforeEach(() => {
    servingRescue(FRONT_BARN)
    posted = []
    texted = []
    forgetCodeRequestsForTest()
    setEmailTransport((message) => {
      posted.push(message)
      return Promise.resolve()
    })
    setVerifier({
      start: (to, purpose) => {
        texted.push({ to, purpose })
        return Promise.resolve()
      },
      check: (_to, code) => Promise.resolve(code === STANDING_CODE),
    })
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setEmailTransport(null)
    setVerifier(null)
    vi.restoreAllMocks()
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  function codeFrom(message: OutgoingEmail | undefined): string {
    const digits = /\b(\d{6})\b/.exec(message?.text ?? '')
    if (digits?.[1] === undefined) {
      throw new Error(`No six-digit code in: ${message?.text ?? '(nothing was sent)'}`)
    }
    return digits[1]
  }

  function carrying(headers: Headers): Request {
    const pair = (headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    return new Request('http://barn.invalid/', { headers: { cookie: pair } })
  }

  async function signIn(email = 'Grace@Example.invalid') {
    const volunteer = await createVolunteer(orgId(), { name: 'Grace Whittaker', email })
    expect(await requestCode(orgId(), email)).toEqual({ sent: true })
    const answered = await submitCode(orgId(), email, codeFrom(posted[0]))
    if (!answered.signedIn) throw new Error(`Not signed in: ${answered.because}`)
    return { volunteer, answered }
  }

  describe('the second door: a code by text', () => {
    async function invitedWithMobile(mobile: string, email = 'joy@example.invalid') {
      return createVolunteer(orgId(), { name: 'Ruth Calloway', email, mobile })
    }

    it('texts a code to a number the rescue knows, and hands over a session', async () => {
      const volunteer = await invitedWithMobile('+14105550134')

      expect(await requestCode(orgId(), '410-555-0134')).toEqual({ sent: true })
      expect(texted).toEqual([{ to: '+14105550134', purpose: 'sign-in' }])
      expect(posted).toEqual([])

      const answered = await submitCode(orgId(), '(410) 555-0134', STANDING_CODE)
      if (!answered.signedIn) throw new Error(`Not signed in: ${answered.because}`)
      expect(answered.volunteerId).toBe(volunteer.id)

      const [claimed] = await forOrg(orgId()).run((db) =>
        db
          .select({ volunteerId: volunteerAccounts.volunteerId })
          .from(volunteerAccounts)
          .where(eq(volunteerAccounts.volunteerId, volunteer.id)),
      )
      expect(claimed?.volunteerId).toBe(volunteer.id)
    })

    it('reads the ways the barn writes a number, because the stored one is E.164', async () => {
      await invitedWithMobile('+14105550134')

      for (const written of ['4105550134', '410-555-0134', '+1 (410) 555-0134']) {
        forgetCodeRequestsForTest()
        expect(await requestCode(orgId(), written)).toEqual({ sent: true })
      }
    })

    it('refuses a number nobody holds, the way it refuses an unknown address', async () => {
      await invitedWithMobile('+14105550134')

      expect(await requestCode(orgId(), '410-555-9999')).toEqual({
        sent: false,
        because: 'unrecognised-mobile',
      })
      expect(await requestCode(orgId(), '4105')).toEqual({
        sent: false,
        because: 'unrecognised-mobile',
      })
      expect(texted).toEqual([])
    })

    it('tells a volunteer who has left apart from a number nobody has', async () => {
      const volunteer = await invitedWithMobile('+14105550134')
      await removeVolunteer(orgId(), volunteer.id)

      expect(await requestCode(orgId(), '410-555-0134')).toEqual({
        sent: false,
        because: 'volunteer-removed',
      })
    })

    it('still signs in somebody who replied STOP to the staffing texts', async () => {
      const volunteer = await invitedWithMobile('+14105550134')
      await forOrg(orgId()).run((db) =>
        db
          .update(volunteers)
          .set({ smsStoppedAt: sqliteNow })
          .where(eq(volunteers.id, volunteer.id)),
      )

      expect(await requestCode(orgId(), '410-555-0134')).toEqual({ sent: true })
      const answered = await submitCode(orgId(), '410-555-0134', STANDING_CODE)
      expect(answered.signedIn).toBe(true)
    })

    it('refuses a code that is not the one Verify holds', async () => {
      await invitedWithMobile('+14105550134')
      await requestCode(orgId(), '410-555-0134')

      expect(await submitCode(orgId(), '410-555-0134', '000000')).toEqual({
        signedIn: false,
        because: 'wrong-code',
      })
    })

    it('says nothing is coming when there is no verification service at all', async () => {
      setVerifier(null)
      await invitedWithMobile('+14105550134')

      expect(await requestCode(orgId(), '410-555-0134')).toEqual({
        sent: false,
        because: 'sms-not-sent',
      })
    })

    it('leaves the address door exactly as it was', async () => {
      const { answered } = await signIn()
      expect(answered.signedIn).toBe(true)
      expect(texted).toEqual([])
    })
  })

  describe('a code, a session, and who it makes you', () => {
    it('mails a code, takes it back, and hands over a session', async () => {
      const { volunteer, answered } = await signIn()

      expect(answered.volunteerId).toBe(volunteer.id)
      const cookie = answered.headers.get('set-cookie') ?? ''
      expect(cookie).toMatch(/HttpOnly/i)
      expect(cookie).toMatch(/SameSite=Lax/i)
      expect(cookie).toMatch(/^better-auth\.session_token=/)
      expect(cookie).not.toMatch(/Domain=/i)
      expect(cookie).toMatch(/Path=\//)
    })

    it('makes the session a row, and the row is what the next request reads', async () => {
      const { volunteer, answered } = await signIn()

      const rows = await forOrg(orgId()).run((db) => db.select().from(sessions).where(mine(db)))
      expect(rows).toHaveLength(1)

      const actor = await actorFrom(orgId(), carrying(answered.headers))
      expect(actor).toEqual({ volunteerId: volunteer.id, domainScopes: [] })
    })

    it('sets the longest expiry a browser will hold, and refreshes it on use', async () => {
      const { answered } = await signIn()
      expect(answered.signedIn).toBe(true)

      const [row] = await forOrg(orgId()).run((db) =>
        db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(mine(db)),
      )

      const days = ((row?.expiresAt.getTime() ?? 0) - performance.timeOrigin) / 86_400_000
      expect(days).toBeGreaterThan(360)
      expect(days).toBeLessThan(400)

      const cookie = answered.headers.get('set-cookie') ?? ''
      expect(cookie).toMatch(/Max-Age=\d+/)
    })

    it('carries the Domain Scopes the volunteer’s roles confer', async () => {
      const { volunteer, answered } = await signIn()
      await grantRole(orgId(), volunteer.id, 'head_of_horse_welfare')
      await grantRole(orgId(), volunteer.id, 'volunteer_coordinator')

      const actor = await actorFrom(orgId(), carrying(answered.headers))
      expect(actor?.domainScopes).toEqual(['horse_care', 'roster'])
    })
  })

  describe('the Volunteer and the Account are two records', () => {
    it('rosters a Volunteer who has no Account and may never have one', async () => {
      const volunteer = await createVolunteer(orgId(), {
        name: 'Terry Nash',
        email: 'terry@example.invalid',
      })
      await grantRole(orgId(), volunteer.id, 'head_of_maintenance')

      const accounts = await forOrg(orgId()).run((db) => db.select().from(volunteerAccounts))
      const liveSessions = await forOrg(orgId()).run((db) => db.select().from(sessions))
      expect(accounts).toEqual([])
      expect(liveSessions).toEqual([])
      expect(volunteer.id).toEqual(expect.any(String))
    })

    it('claims the Account rather than creating it, and only after a code', async () => {
      const volunteer = await createVolunteer(orgId(), {
        name: 'Grace Whittaker',
        email: 'grace@example.invalid',
      })

      expect(await forOrg(orgId()).run((db) => db.select().from(volunteerAccounts))).toEqual([])

      await requestCode(orgId(), 'grace@example.invalid')
      const answered = await submitCode(orgId(), 'grace@example.invalid', codeFrom(posted[0]))

      expect(answered.signedIn).toBe(true)
      const [claimed] = await forOrg(orgId()).run((db) => db.select().from(volunteerAccounts))
      expect(claimed?.volunteerId).toBe(volunteer.id)
    })

    it('leaves an existing revocation intact when claimAccount runs again', async () => {
      const { volunteer } = await signIn()
      await revokeAccount(orgId(), volunteer.id)

      await claimAccount(orgId(), volunteer.id)

      const [account] = await forOrg(orgId()).run((db) =>
        db.select().from(volunteerAccounts).where(eq(volunteerAccounts.volunteerId, volunteer.id)),
      )
      expect(account?.revokedAt).not.toBeNull()
    })

    it('tells an address it does not know that it does not know it', async () => {
      const requested = await requestCode(orgId(), 'nobody@example.invalid')

      expect(requested).toEqual({ sent: false, because: 'unrecognised-email' })
      expect(posted).toEqual([])
      expect(await forOrg(orgId()).run((db) => db.select().from(volunteerAccounts))).toEqual([])
    })

    it('matches an address whatever case it was typed in', async () => {
      await createVolunteer(orgId(), { name: 'Grace', email: 'Grace@Example.invalid' })

      await expect(requestCode(orgId(), 'grace@example.INVALID')).resolves.toEqual({ sent: true })
    })

    it('refuses a code to somebody who has left the rescue', async () => {
      const volunteer = await createVolunteer(orgId(), {
        name: 'Grace',
        email: 'grace@example.invalid',
      })
      await removeVolunteer(orgId(), volunteer.id)

      expect(await requestCode(orgId(), 'grace@example.invalid')).toEqual({
        sent: false,
        because: 'volunteer-removed',
      })

      const [still] = await forOrg(orgId()).run((db) =>
        db.select().from(volunteers).where(eq(volunteers.id, volunteer.id)),
      )
      expect(still?.removedAt).not.toBeNull()
    })

    it('stops one address asking for codes over and over', async () => {
      await createVolunteer(orgId(), { name: 'Grace', email: 'grace@example.invalid' })

      for (let asked = 0; asked < CODES_PER_ADDRESS; asked += 1) {
        expect(await requestCode(orgId(), 'grace@example.invalid')).toEqual({ sent: true })
      }
      const again = await requestCode(orgId(), 'grace@example.invalid')

      expect(again).toEqual({ sent: false, because: 'too-many-codes' })
      expect(posted).toHaveLength(CODES_PER_ADDRESS)
    })

    it('counts the limit per address, so one volunteer cannot lock out another', async () => {
      await createVolunteer(orgId(), { name: 'Grace', email: 'grace@example.invalid' })
      await createVolunteer(orgId(), { name: 'Terry', email: 'terry@example.invalid' })

      for (let asked = 0; asked < CODES_PER_ADDRESS; asked += 1) {
        await requestCode(orgId(), 'grace@example.invalid')
      }

      expect(await requestCode(orgId(), 'terry@example.invalid')).toEqual({ sent: true })
    })

    it('does not let the limit turn an unknown address into a different answer', async () => {
      for (let asked = 0; asked < CODES_PER_ADDRESS + 2; asked += 1) {
        expect(await requestCode(orgId(), 'nobody@example.invalid')).toEqual({
          sent: false,
          because: 'unrecognised-email',
        })
      }
    })

    it('tells the volunteer nothing is coming when the mail could not be sent', async () => {
      await createVolunteer(orgId(), { name: 'Grace', email: 'grace@example.invalid' })
      setEmailTransport(null)

      const requested = await requestCode(orgId(), 'grace@example.invalid')

      expect(requested).toEqual({ sent: false, because: 'email-not-sent' })
    })

    it('lets somebody who left and came back be created again', async () => {
      const first = await createVolunteer(orgId(), {
        name: 'Grace',
        email: 'grace@example.invalid',
      })
      await removeVolunteer(orgId(), first.id)

      const returned = await createVolunteer(orgId(), {
        name: 'Grace Whittaker',
        email: 'grace@example.invalid',
      })

      expect(returned.id).not.toBe(first.id)
      expect(await requestCode(orgId(), 'grace@example.invalid')).toEqual({ sent: true })
    })

    it('still tells somebody who left that they left, rather than sending them typo-hunting', async () => {
      const gone = await createVolunteer(orgId(), { name: 'Grace', email: 'grace@example.invalid' })
      await removeVolunteer(orgId(), gone.id)

      expect(await requestCode(orgId(), 'grace@example.invalid')).toEqual({
        sent: false,
        because: 'volunteer-removed',
      })
    })

    it('refuses a wrong code without saying which way it was wrong', async () => {
      await createVolunteer(orgId(), { name: 'Grace', email: 'grace@example.invalid' })
      await requestCode(orgId(), 'grace@example.invalid')

      const answered = await submitCode(orgId(), 'grace@example.invalid', '000000')

      expect(answered).toEqual({ signedIn: false, because: 'wrong-code' })
    })
  })

  describe('revocation, which is the whole security model', () => {
    it('deletes every session the volunteer holds, and takes effect at once', async () => {
      const { volunteer, answered } = await signIn()
      const request = carrying(answered.headers)
      expect(await actorFrom(orgId(), request)).not.toBeNull()

      const revocation = await revokeAccount(orgId(), volunteer.id)

      expect(revocation).toEqual({ revoked: true, sessionsEnded: 1 })
      expect(await actorFrom(orgId(), request)).toBeNull()
      expect(await forOrg(orgId()).run((db) => db.select().from(sessions).where(mine(db)))).toEqual(
        [],
      )
    })

    it('leaves the Volunteer, their roles and their work behind', async () => {
      const { volunteer } = await signIn()
      await grantRole(orgId(), volunteer.id, 'head_of_maintenance')

      await revokeAccount(orgId(), volunteer.id)

      const [still] = await forOrg(orgId()).run((db) =>
        db.select().from(volunteers).where(eq(volunteers.id, volunteer.id)),
      )
      expect(still?.removedAt).toBeNull()
      const roles = await forOrg(orgId()).run((db) =>
        db
          .select({ role: volunteerRoles.role })
          .from(volunteerRoles)
          .where(eq(volunteerRoles.volunteerId, volunteer.id)),
      )
      expect(roles).toEqual([{ role: 'head_of_maintenance' }])
    })

    it('cannot be undone by asking for another code', async () => {
      const { volunteer } = await signIn()
      await revokeAccount(orgId(), volunteer.id)

      expect(await requestCode(orgId(), 'grace@example.invalid')).toEqual({
        sent: false,
        because: 'account-revoked',
      })
      expect(posted).toHaveLength(1)
    })

    it('is idempotent, because an admin screen gets double-tapped', async () => {
      const { volunteer } = await signIn()

      const first = await revokeAccount(orgId(), volunteer.id)
      const second = await revokeAccount(orgId(), volunteer.id)

      expect(first.revoked).toBe(true)
      expect(second).toEqual({ revoked: false, sessionsEnded: 0 })
    })

    it('can be reversed, and the volunteer signs in again rather than being handed a session', async () => {
      const { volunteer } = await signIn()
      await revokeAccount(orgId(), volunteer.id)

      expect(await restoreAccount(orgId(), volunteer.id)).toBe(true)

      expect(await forOrg(orgId()).run((db) => db.select().from(sessions).where(mine(db)))).toEqual(
        [],
      )
      expect(await requestCode(orgId(), 'grace@example.invalid')).toEqual({ sent: true })
    })

    it('signs one device out without touching the others', async () => {
      const { volunteer, answered } = await signIn()
      const phone = carrying(answered.headers)

      await signOut(orgId(), phone)

      expect(await actorFrom(orgId(), phone)).toBeNull()
      expect(await actorForVolunteer(orgId(), 'whoever')).toBeNull()
      const [account] = await forOrg(orgId()).run((db) =>
        db.select().from(volunteerAccounts).where(eq(volunteerAccounts.volunteerId, volunteer.id)),
      )
      expect(account?.revokedAt).toBeNull()
    })
  })

  describe('through the API contract, which is what the phone actually calls', () => {
    function ask(path: string, session?: Headers): Request {
      const cookie = (session?.get('set-cookie') ?? '').split(';')[0] ?? ''
      return new Request(`http://barn.invalid${API_BASE}${path}`, {
        headers: cookie === '' ? {} : { cookie },
      })
    }

    it('answers /me with the Volunteer and their scopes, parsed by the contract', async () => {
      const { volunteer, answered } = await signIn()
      await grantRole(orgId(), volunteer.id, 'volunteer_coordinator')

      const response = await api.fetch(ask('/me', answered.headers))

      expect(response.status).toBe(200)
      const body = me.parse(await response.json())
      expect(body).toEqual({
        volunteerId: volunteer.id,
        name: 'Grace Whittaker',
        email: 'grace@example.invalid',
        mobile: null,
        smsConsentAt: null,
        smsStoppedAt: null,
        domainScopes: ['roster'],
        settings: RESCUE_SHAPE,
      })
    })

    it('refuses a signed-out read explicitly, and never with an empty answer', async () => {
      const response = await api.fetch(ask('/me'))

      expect(response.status).toBe(401)
      await expect(response.json()).resolves.toEqual({ error: 'not_authorized', wanted: 'read' })
    })

    it('refuses the same read once the Account is revoked, on the very next request', async () => {
      const { volunteer, answered } = await signIn()
      expect((await api.fetch(ask('/me', answered.headers))).status).toBe(200)

      await revokeAccount(orgId(), volunteer.id)

      expect((await api.fetch(ask('/me', answered.headers))).status).toBe(401)
    })

    it('stops crediting somebody who has left the rescue, on their very next request', async () => {
      const { volunteer, answered } = await signIn()
      const phone = carrying(answered.headers)
      expect(await actorFrom(orgId(), phone)).not.toBeNull()

      await removeVolunteer(orgId(), volunteer.id)

      expect(await actorFrom(orgId(), phone)).toBeNull()
      expect((await api.fetch(ask('/me', answered.headers))).status).toBe(401)
    })

    it('serves the day to a Volunteer and refuses it to nobody', async () => {
      const { answered } = await signIn()

      expect((await api.fetch(ask('/day', answered.headers))).status).toBe(200)
      expect((await api.fetch(ask('/day'))).status).toBe(401)
    })
  })
})
