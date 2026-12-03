/**
 * A Volunteer editing their own contact details, against a real Postgres and a
 * real Better Auth (#68, ADR 0027).
 *
 * The name and the mobile are an ordinary current-state edit, and the only
 * thing worth pinning about them is who the audit entry names: the actor and
 * the subject are one person, and there is no `reason`, because nobody will
 * ever ask why you changed your own phone number.
 *
 * **The email cannot be asserted against a fake.** ADR 0027's whole argument is
 * that `volunteers.email` is the credential — `requestCode` gates on it — so
 * every claim here is a claim about rows two libraries own between them: that
 * the address moved and the Account did not (ADR 0030), that the new address is the one a code now goes
 * to and the old one is not, that the code was minted under a type the login
 * screen structurally cannot reach, that it is spent after one use, and that
 * every other session is gone. A stub would agree with all of it while the
 * database said something else, which is the failure that ends in a volunteer
 * locked out of the only account they have.
 *
 * Better Auth's `user`, `session` and `verification` carry no `org_id`, so they
 * are shared with every other suite on the box rather than fenced by the
 * policies. The wipe below is scoped to this file's own Volunteers and
 * addresses instead of emptying them, so that running beside a suite that also
 * signs somebody in cannot delete a row out from under it.
 *
 * Skipped, loudly, on a machine with no database or no `BETTER_AUTH_SECRET`:
 * `docker compose up -d`, then `psql -f scripts/provision-database.sql` and
 * `npm run db:migrate`.
 */
import { asc, eq, like } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import {
  auditEntries,
  sessions,
  verifications,
  volunteerAccounts,
  volunteers,
} from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { contract, me } from '../../shared/api-contract'
import { RESCUE_SHAPE } from '../../shared/settings'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import {
  CODES_PER_ADDRESS,
  forgetCodeRequestsForTest,
  requestCode,
  submitCode,
} from '../auth/sign-in'
import { setVerifier, type VerifyPurpose } from '../auth/verify'
import { forgetSendsForTest, setEmailTransport, type OutgoingEmail } from '../email'
import { anonymousContext } from '../request-context'
import { forgetTextsForTest, setSmsTransport, type OutgoingText } from '../sms'
import { api, buildApi } from './app'

const HILL_BARN = '00000000-0000-0000-0000-0000000000f9'

/** Every test address in this suite ends with this suffix. */
const OURS = '@own.test'

/** An audit entry in the shape the claims here are about. */
interface AuditRow {
  readonly actor: string
  readonly entity: string
  readonly subject: string
  readonly field: string | null
  readonly before: string | null
  readonly after: string | null
  readonly reason: string | null
}

describe('your own contact details, through the API', () => {
  let dataDir: TestDataDir

  /** Every message the run sent, so a test can read a code the way a volunteer does. */
  let posted: OutgoingEmail[] = []

  /** Every text the run sent, and every verification it started (#78). */
  let texted: OutgoingText[] = []
  let verified: { to: string; purpose: VerifyPurpose }[] = []

  /** What the fake verifier accepts. Verify owns the code, so a test picks one. */
  const STANDING_CODE = '424242'

  function orgId(): OrgId {
    // The rescue the one Twilio sender is registered for (#113), so the notice
    // to a number somebody moved off can leave.
    return servingRescue(HILL_BARN, { sms: true })
  }

  /**
   * An API with the actor asserted rather than signed in.
   *
   * For the refusals that land before `/me/email` ever looks at a session — and
   * for the one that is *about* not having an Account, which by definition
   * cannot be reached through a session at all.
   */
  function apiAs(volunteerId: string): typeof api {
    return buildApi({
      idempotency: sqliteIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: [] },
      }),
    })
  }

  function url(path: string): string {
    return `http://barn.invalid${API_BASE}${path}`
  }

  function headersFor(cookie?: string): Record<string, string> {
    return cookie === undefined ? {} : { cookie }
  }

  interface Answered {
    readonly status: number
    readonly body: Record<string, unknown>
  }

  async function get(target: typeof api, path: string, cookie?: string): Promise<Answered> {
    const response = await target.fetch(new Request(url(path), { headers: headersFor(cookie) }))
    return { status: response.status, body: await bodyOf(response) }
  }

  async function post(
    target: typeof api,
    path: string,
    payload: Record<string, unknown>,
    cookie?: string,
  ): Promise<Answered> {
    const response = await target.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headersFor(cookie) },
        body: JSON.stringify({ ...payload, idempotencyKey: newIdempotencyKey() }),
      }),
    )
    return { status: response.status, body: await bodyOf(response) }
  }

  async function bodyOf(response: Response): Promise<Record<string, unknown>> {
    const text = await response.text()
    if (text === '') return {}
    return JSON.parse(text) as Record<string, unknown>
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Hill Barn Horse Rescue',
      timeZone: 'America/New_York',
      seedShiftTypes: true,
    })
  })

  beforeEach(() => {
    orgId()
    posted = []
    texted = []
    verified = []
    forgetCodeRequestsForTest()
    forgetSendsForTest()
    forgetTextsForTest()
    setEmailTransport((message) => {
      posted.push(message)
      return Promise.resolve()
    })
    // **No test makes a paid call** (#77, #78): both doors out are replaced.
    setSmsTransport((message) => {
      texted.push(message)
      return Promise.resolve()
    })
    setVerifier({
      start: (to, purpose) => {
        verified.push({ to, purpose })
        return Promise.resolve()
      },
      check: (_to, code) => Promise.resolve(code === STANDING_CODE),
    })
    // The transport logs the address and subject of everything it sends, and a
    // suite that signs several people in would otherwise write a page of it.
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    // The transport is process-wide, so it is put back rather than left
    // pointing at an array the next test has already replaced.
    setEmailTransport(null)
    setSmsTransport(null)
    setVerifier(null)
    vi.restoreAllMocks()
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function seedVolunteer(
    name: string,
    email: string,
    mobile: string | null = null,
  ): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) => db.insert(volunteers).values({ id, name, email, mobile }))
    return id
  }

  /** The six digits out of the last thing mailed to an address. */
  function codeFor(email: string): string {
    const message = posted.findLast((sent) => sent.to === email)
    const digits = /\b(\d{6})\b/.exec(message?.text ?? '')
    if (digits?.[1] === undefined) {
      throw new Error(`No six-digit code was mailed to ${email}`)
    }
    return digits[1]
  }

  /** Coded and signed in, answering with the cookie a phone would hold. */
  async function signIn(email: string): Promise<string> {
    expect(await requestCode(orgId(), email)).toEqual({ sent: true })
    const answered = await submitCode(orgId(), email, codeFor(email))
    if (!answered.signedIn) throw new Error(`Not signed in: ${answered.because}`)
    return (answered.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  }

  /** A Volunteer who has claimed an Account and is holding a session. */
  async function signedIn(
    name: string,
    email: string,
  ): Promise<{ volunteerId: string; cookie: string }> {
    const volunteerId = await seedVolunteer(name, email)
    const cookie = await signIn(email)
    return { volunteerId, cookie }
  }

  async function claimedAccount(volunteerId: string) {
    const [row] = await forOrg(orgId()).run((db) =>
      db.select().from(volunteerAccounts).where(eq(volunteerAccounts.volunteerId, volunteerId)),
    )
    return row
  }

  async function emailOfVolunteer(volunteerId: string): Promise<string> {
    const [row] = await forOrg(orgId()).run((db) =>
      db.select({ email: volunteers.email }).from(volunteers).where(eq(volunteers.id, volunteerId)),
    )
    return String(row?.email)
  }

  /** Asks for the code and hands it straight back, which is the two-step flow. */
  async function askForCode(cookie: string, email: string): Promise<string> {
    const asked = await post(api, '/me/email/code', { email }, cookie)
    expect(asked.status).toBe(204)
    return codeFor(email)
  }

  /** A code that is definitely not the one that was minted. */
  function notTheCode(code: string): string {
    return code === '000000' ? '111111' : '000000'
  }

  async function auditHere(): Promise<AuditRow[]> {
    const rows = await forOrg(orgId()).run((db) =>
      db
        .select({
          actor: auditEntries.actorVolunteerId,
          entity: auditEntries.entity,
          subject: auditEntries.entityId,
          field: auditEntries.field,
          before: auditEntries.before,
          after: auditEntries.after,
          reason: auditEntries.reason,
        })
        .from(auditEntries)
        .orderBy(asc(auditEntries.field)),
    )
    return rows.map((row) => ({
      actor: String(row.actor),
      entity: String(row.entity),
      subject: String(row.subject),
      field: row.field,
      before: row.before,
      after: row.after,
      reason: row.reason,
    }))
  }

  describe('the name, which commits immediately', () => {
    it('changes your own name, and names you as both the actor and the subject', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`)

      const saved = await post(apiAs(volunteerId), '/me/contact-details', { name: 'Kate Nash' })

      expect(saved.status).toBe(204)
      const [row] = await forOrg(orgId()).run((db) =>
        db.select({ name: volunteers.name }).from(volunteers).where(eq(volunteers.id, volunteerId)),
      )
      expect(row?.name).toBe('Kate Nash')
      // The whole of what ADR 0027 asks the entry to say: one person in both
      // columns, and **no reason** — a reason exists because somebody is
      // explaining a decision about another person, which this is not.
      expect(await auditHere()).toEqual([
        {
          actor: volunteerId,
          entity: 'volunteer',
          subject: volunteerId,
          field: 'name',
          before: 'Kate Ellery',
          after: 'Kate Nash',
          reason: null,
        },
      ])
    })

    it('writes nothing when the name did not move', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`)
      const mine = apiAs(volunteerId)

      expect((await post(mine, '/me/contact-details', { name: 'Kate Ellery' })).status).toBe(204)

      // An entry saying a name changed from *Kate* to *Kate* is noise in the
      // one record that has to stay readable.
      expect(await auditHere()).toEqual([])
    })

    it('carries no mobile at all, which is #78 moving it behind a code', async () => {
      // Structural rather than checked: the field is not in the contract, so
      // there is no shape in which this endpoint moves a credential.
      expect(Object.keys(contract.writes['/me/contact-details'].accepts.shape)).toEqual(['name'])
    })

    it('answers /me with your own email and mobile, which the redaction was never about', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '410-555-0117')

      const read = await get(apiAs(volunteerId), '/me')

      expect(read.status).toBe(200)
      // Parsed against the contract rather than asserted loosely: the answer the
      // server sends and the shape the phone was promised are one declaration
      // (ADR 0021). `behindRoster` on the people list protects *other people's*
      // details; it was never about your own, which you read on your own screen.
      expect(me.parse(read.body)).toEqual({
        volunteerId,
        name: 'Kate Ellery',
        email: `kate${OURS}`,
        mobile: '410-555-0117',
        // Your own texting state, so the screen can offer the STOP door #82
        // added rather than a button against a fact it cannot see.
        smsConsentAt: null,
        smsStoppedAt: null,
        domainScopes: [],
        settings: RESCUE_SHAPE,
      })
    })
  })

  describe('the email, which is the credential', () => {
    it('moves the address, leaves the Account, and the new address signs in', async () => {
      const kate = await signedIn('Kate Ellery', `kate${OURS}`)

      const beforeClaim = await claimedAccount(kate.volunteerId)
      expect(beforeClaim).toBeDefined()

      const code = await askForCode(kate.cookie, `kate.nash${OURS}`)
      const changed = await post(api, '/me/email', { email: `kate.nash${OURS}`, code }, kate.cookie)

      expect(changed.status).toBe(200)
      expect(await emailOfVolunteer(kate.volunteerId)).toBe(`kate.nash${OURS}`)
      // And **only** `volunteers` (ADR 0030, ADR 0033): the claimed account row
      // is keyed by the Volunteer, so it stays the same claimed record.
      expect(await claimedAccount(kate.volunteerId)).toEqual(beforeClaim)

      // And the credential has actually moved, which is the only test of it
      // that matters: `requestCode` gates on `volunteers.email`, so this is the
      // difference between a changed address and a locked-out volunteer.
      expect(await requestCode(orgId(), `kate.nash${OURS}`)).toEqual({ sent: true })
      expect(await requestCode(orgId(), `kate${OURS}`)).toEqual({
        sent: false,
        because: 'unrecognised-email',
      })

      // Onto the same Account: the code went to the new address and was checked
      // against the Volunteer, which is the row her other sessions already belong to.
      const answered = await submitCode(orgId(), `kate.nash${OURS}`, codeFor(`kate.nash${OURS}`))
      if (!answered.signedIn) throw new Error(`Not signed in: ${answered.because}`)
      expect(await claimedAccount(kate.volunteerId)).toEqual(beforeClaim)
    })

    it('tells the old address that its account has moved', async () => {
      const kate = await signedIn('Kate Ellery', `kate${OURS}`)
      const code = await askForCode(kate.cookie, `kate.nash${OURS}`)

      await post(api, '/me/email', { email: `kate.nash${OURS}`, code }, kate.cookie)

      // The only way a person losing their account finds out. Without it a
      // stolen session becomes a stolen account silently and permanently.
      const notice = posted.findLast(
        (sent) => sent.to === `kate${OURS}` && !sent.subject.includes('your Caballus code'),
      )
      expect(notice?.subject).toBe('Your Caballus sign-in address was changed')
      expect(notice?.text).toContain(`kate.nash${OURS}`)
    })

    it('mints a code the login screen cannot use', async () => {
      const kate = await signedIn('Kate Ellery', `kate${OURS}`)

      const code = await askForCode(kate.cookie, `kate.nash${OURS}`)

      // Keyed `change-email` rather than `sign-in`, which is what makes the
      // replay structurally impossible rather than merely refused.
      const rows = await forOrg(orgId()).run((db) =>
        db
          .select({ identifier: verifications.identifier })
          .from(verifications)
          .where(like(verifications.identifier, `%kate.nash${OURS}`)),
      )
      expect(rows.map((row) => String(row.identifier))).toEqual([
        `change-email-otp-kate.nash${OURS}`,
      ])

      // `submitCode` refuses because no Volunteer holds that address yet and no
      // `sign-in-otp-<volunteerId>` row matches the minted change-email OTP.
      expect(await submitCode(orgId(), `kate.nash${OURS}`, code)).toEqual({
        signedIn: false,
        because: 'unrecognised-email',
      })

      // And nothing was signed up along the way: no new volunteer or account
      // was created for the candidate address.
      const foundVolunteers = await forOrg(orgId()).run((db) =>
        db
          .select({ id: volunteers.id })
          .from(volunteers)
          .where(eq(volunteers.email, `kate.nash${OURS}`)),
      )
      expect(foundVolunteers).toHaveLength(0)
    })

    it('ends every other session and leaves the one that made the change', async () => {
      const kate = await signedIn('Kate Ellery', `kate${OURS}`)
      // A second device — the tablet in the barn, signed in as her.
      const tablet = await signIn(`kate${OURS}`)
      const initialSessions = await forOrg(orgId()).run((db) =>
        db
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.volunteerId, kate.volunteerId)),
      )
      expect(initialSessions).toHaveLength(2)

      const code = await askForCode(kate.cookie, `kate.nash${OURS}`)
      const changed = await post(api, '/me/email', { email: `kate.nash${OURS}`, code }, kate.cookie)

      // Answered rather than merely done: a person who has just changed their
      // credential should be told that the tablet is now signed out.
      expect(changed.body).toEqual({ sessionsEnded: 1 })
      const left = await forOrg(orgId()).run((db) =>
        db
          .select({ token: sessions.token })
          .from(sessions)
          .where(eq(sessions.volunteerId, kate.volunteerId)),
      )
      expect(left).toHaveLength(1)
      // And the survivor is the one that made the change rather than whichever
      // happened to be listed first.
      expect(kate.cookie).toContain(String(left[0]?.token))
      expect((await get(api, '/me', tablet)).status).toBe(401)
      expect((await get(api, '/me', kate.cookie)).status).toBe(200)
    })

    it('refuses a wrong code without spending the whole code', async () => {
      const kate = await signedIn('Kate Ellery', `kate${OURS}`)
      const code = await askForCode(kate.cookie, `kate.nash${OURS}`)

      const mistyped = await post(
        api,
        '/me/email',
        { email: `kate.nash${OURS}`, code: notTheCode(code) },
        kate.cookie,
      )

      expect(mistyped.status).toBe(409)
      expect(mistyped.body).toEqual({ error: 'wrong_code' })
      expect(await emailOfVolunteer(kate.volunteerId)).toBe(`kate${OURS}`)

      // A mistyped digit costs an attempt and not the code — the volunteer is
      // holding a message with six digits in it and has no way to ask for the
      // same one again.
      const second = await post(api, '/me/email', { email: `kate.nash${OURS}`, code }, kate.cookie)
      expect(second.status).toBe(200)
      expect(await emailOfVolunteer(kate.volunteerId)).toBe(`kate.nash${OURS}`)
    })

    it('refuses a code that has already been used', async () => {
      const kate = await signedIn('Kate Ellery', `kate${OURS}`)
      const first = await askForCode(kate.cookie, `kate.nash${OURS}`)
      expect(
        (await post(api, '/me/email', { email: `kate.nash${OURS}`, code: first }, kate.cookie))
          .status,
      ).toBe(200)

      // Back again, so that the old address is free and the spent code is the
      // only thing standing between the replay and a second change.
      const back = await askForCode(kate.cookie, `kate${OURS}`)
      expect(
        (await post(api, '/me/email', { email: `kate${OURS}`, code: back }, kate.cookie)).status,
      ).toBe(200)

      const replayed = await post(
        api,
        '/me/email',
        { email: `kate.nash${OURS}`, code: first },
        kate.cookie,
      )

      // Consumed exactly once, which is what lets the code be the pending state
      // instead of a table (ADR 0027).
      expect(replayed.status).toBe(409)
      expect(replayed.body).toEqual({ error: 'no_code' })
      expect(await emailOfVolunteer(kate.volunteerId)).toBe(`kate${OURS}`)
    })

    it('refuses an address another live Volunteer holds, at both doors', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`)
      await seedVolunteer('Joy Whittaker', `joy${OURS}`)
      const mine = apiAs(volunteerId)

      // Checked before the code is minted as well as before it is spent: the
      // unique indexes would refuse either way, but inside the transaction,
      // which answers a 500 rather than a sentence a volunteer can act on.
      const asked = await post(mine, '/me/email/code', { email: `joy${OURS}` })
      expect(asked.status).toBe(409)
      expect(asked.body).toEqual({ error: 'email_taken' })
      expect(posted).toEqual([])

      const applied = await post(mine, '/me/email', { email: `joy${OURS}`, code: '123456' })
      expect(applied.status).toBe(409)
      expect(applied.body).toEqual({ error: 'email_taken' })
    })

    it('refuses your own current address, however it is spelled', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`)
      const mine = apiAs(volunteerId)

      expect((await post(mine, '/me/email/code', { email: `kate${OURS}` })).body).toEqual({
        error: 'email_unchanged',
      })
      // Normalised once, on the way in, because the uniqueness of an address
      // within a rescue is a plain index and an index only holds if everything
      // writing to it agrees on the spelling.
      expect(
        (await post(mine, '/me/email/code', { email: ` KATE${OURS.toUpperCase()} ` })).body,
      ).toEqual({ error: 'email_unchanged' })
      expect(posted).toEqual([])
    })

    it('refuses somebody who has never signed in', async () => {
      const volunteerId = await seedVolunteer('Terry Nash', `terry${OURS}`)

      const applied = await post(apiAs(volunteerId), '/me/email', {
        email: `terry.new${OURS}`,
        code: '123456',
      })

      // A self-edit of the email always implies a claimed Account, because it
      // takes a session to reach. The unclaimed case is `roster`'s door, where
      // there is no credential in use to protect (ADR 0027).
      expect(applied.status).toBe(409)
      expect(applied.body).toEqual({ error: 'account_not_claimed' })
    })

    it('spends the same per-address budget the login screen does', async () => {
      const volunteerId = await seedVolunteer('Grace Whittaker', `grace${OURS}`)
      const mine = apiAs(volunteerId)
      const wanted = `grace.new${OURS}`

      for (let attempt = 0; attempt < CODES_PER_ADDRESS; attempt += 1) {
        expect((await post(mine, '/me/email/code', { email: wanted })).status).toBe(204)
      }

      // One window across both doors (#68). This endpoint takes an arbitrary
      // address from any signed-in volunteer, and the only thing above it is
      // the `DAILY_CAP` the whole rescue shares — so a loop here would stop
      // sign-in working for everybody, which is the denial of service ADR
      // 0008's limit exists to prevent.
      const spent = await post(mine, '/me/email/code', { email: wanted })
      expect(spent.status).toBe(429)
      expect(spent.body).toEqual({ error: 'too_many_codes' })
      expect(posted).toHaveLength(CODES_PER_ADDRESS)
    })

    it('declares neverQueued on both email writes, because a code is a credential', () => {
      expect(contract.writes['/me/email/code'].neverQueued).toBe(true)
      expect(contract.writes['/me/email'].neverQueued).toBe(true)
      // And the plain edit does not, because it is an ordinary write about the
      // past and safe to send twice (ADR 0005).
      expect('neverQueued' in contract.writes['/me/contact-details']).toBe(false)
    })
  })

  /**
   * Changing the number you sign in with (#78, ADR 0029).
   *
   * The trap ADR 0027 walked out of once, for a second field: the moment a text
   * is how somebody logs in, a new number is a permanent lockout only a
   * Coordinator can undo. So the flow is the address flow's — a code to the
   * **new** number, of a type structurally unreachable from the login screen,
   * and nothing moves until it comes back.
   */
  describe('changing the number you sign in with', () => {
    it('sends a code to the new number and moves nothing yet', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')
      const mine = apiAs(volunteerId)

      const asked = await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })

      expect(asked.status).toBe(204)
      // Twilio Verify, on the **change** Service — not the sign-in one, which
      // is what makes this code structurally unreachable from `/login`.
      expect(verified).toEqual([{ to: '+14105550199', purpose: 'change-mobile' }])
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ mobile: volunteers.mobile })
          .from(volunteers)
          .where(eq(volunteers.id, volunteerId)),
      )
      expect(row?.mobile).toBe('+14105550117')
    })

    it('moves the number when the code comes back, and tells the old one', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')
      const mine = apiAs(volunteerId)
      await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })

      const changed = await post(mine, '/me/mobile', {
        mobile: '410-555-0199',
        code: STANDING_CODE,
      })

      expect(changed.status).toBe(204)
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ mobile: volunteers.mobile })
          .from(volunteers)
          .where(eq(volunteers.id, volunteerId)),
      )
      // Stored in one spelling, because a code sent here signs somebody in.
      expect(row?.mobile).toBe('+14105550199')
      // The old number is told, because the person who can no longer sign in at
      // that handset is the one who most needs to know.
      expect(texted.map((message) => message.to)).toEqual(['+14105550117'])
      expect(await auditHere()).toEqual([
        expect.objectContaining({
          actor: volunteerId,
          subject: volunteerId,
          field: 'mobile',
          before: '+14105550117',
          after: '+14105550199',
          reason: null,
        }),
      ])
    })

    it('moves the number and texts nobody at a rescue the sender is not registered for (#113)', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')
      const mine = apiAs(volunteerId)
      await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })
      servingRescue(HILL_BARN)

      try {
        const changed = await post(mine, '/me/mobile', {
          mobile: '410-555-0199',
          code: STANDING_CODE,
        })

        // The credential still moves — Verify is not a send (ADR 0029) — and the
        // notice, which is one, does not leave.
        expect(changed.status).toBe(204)
        const [row] = await forOrg(orgId()).run((db) =>
          db
            .select({ mobile: volunteers.mobile })
            .from(volunteers)
            .where(eq(volunteers.id, volunteerId)),
        )
        expect(row?.mobile).toBe('+14105550199')
        expect(texted).toEqual([])
      } finally {
        orgId()
      }
    })

    it('completes the change even when the notice to the old number fails', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')
      const mine = apiAs(volunteerId)
      await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })
      setSmsTransport(() => Promise.reject(new Error('Twilio said no')))

      // Refusing a completed credential change over an undeliverable notice
      // leaves somebody with a number they cannot sign in at (ADR 0027).
      const changed = await post(mine, '/me/mobile', {
        mobile: '410-555-0199',
        code: STANDING_CODE,
      })

      expect(changed.status).toBe(204)
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ mobile: volunteers.mobile })
          .from(volunteers)
          .where(eq(volunteers.id, volunteerId)),
      )
      expect(row?.mobile).toBe('+14105550199')
    })

    it('refuses a wrong code and moves nothing', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')
      const mine = apiAs(volunteerId)
      await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })

      const refused = await post(mine, '/me/mobile', { mobile: '410-555-0199', code: '000000' })

      expect(refused.status).toBe(409)
      expect(refused.body).toEqual({ error: 'wrong_code' })
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ mobile: volunteers.mobile })
          .from(volunteers)
          .where(eq(volunteers.id, volunteerId)),
      )
      expect(row?.mobile).toBe('+14105550117')
    })

    it('refuses a number another live Volunteer already holds', async () => {
      await seedVolunteer('Ruth Calloway', `joy${OURS}`, '+14105550199')
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')

      const refused = await post(apiAs(volunteerId), '/me/mobile/code', { mobile: '410-555-0199' })

      expect(refused.status).toBe(409)
      expect(refused.body).toEqual({ error: 'mobile_taken' })
      expect(verified).toEqual([])
    })

    it('refuses something that is not a number at all', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`)

      const refused = await post(apiAs(volunteerId), '/me/mobile/code', { mobile: 'ask Kate' })

      expect(refused.status).toBe(409)
      expect(refused.body).toEqual({ error: 'mobile_invalid' })
    })

    it('gives the number up with no code, because that locks nobody out', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')

      const removed = await post(apiAs(volunteerId), '/me/mobile/removal', {})

      expect(removed.status).toBe(204)
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ mobile: volunteers.mobile })
          .from(volunteers)
          .where(eq(volunteers.id, volunteerId)),
      )
      expect(row?.mobile).toBeNull()
      expect(await auditHere()).toEqual([
        expect.objectContaining({ field: 'mobile', before: '+14105550117', after: null }),
      ])
    })

    it('spends the budget before it sends, never after', async () => {
      const volunteerId = await seedVolunteer('Kate Ellery', `kate${OURS}`, '+14105550117')
      const mine = apiAs(volunteerId)

      for (let index = 0; index < CODES_PER_ADDRESS; index += 1) {
        expect((await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })).status).toBe(204)
      }
      const spent = await post(mine, '/me/mobile/code', { mobile: '410-555-0199' })

      expect(spent.status).toBe(429)
      expect(spent.body).toEqual({ error: 'too_many_codes' })
      // The point: the refused one never reached the vendor. A send above a
      // spent budget is a paid message that left before the 429 came back, and
      // this endpoint takes an arbitrary number from any signed-in volunteer.
      expect(verified).toHaveLength(CODES_PER_ADDRESS)
    })

    it('declares neverQueued on all three, because a credential is not replayable', () => {
      expect(contract.writes['/me/mobile/code'].neverQueued).toBe(true)
      expect(contract.writes['/me/mobile'].neverQueued).toBe(true)
      // Even the removal, which **is** safe to repeat: replayed from a pocket
      // days later it would take away a number somebody has since put back.
      expect(contract.writes['/me/mobile/removal'].neverQueued).toBe(true)
    })
  })

  /**
   * A Worker with only a mobile number (#134, ADR 0031's amendment to ADR
   * 0029): created from a name and a number, signed in by text, never able to
   * give up their only credential, adding an address through a code, and
   * refused a Role until they have one.
   */
  describe('a Worker with only a mobile number', () => {
    const MIKE = '+14105550188'

    function officer(volunteerId: string, scopes: ('roster' | 'grants')[]): typeof api {
      return buildApi({
        idempotency: sqliteIdempotency(),
        context: (request) => ({
          ...anonymousContext(request),
          actor: { volunteerId, domainScopes: scopes },
        }),
      })
    }

    async function invitedByText(): Promise<string> {
      const coordinatorId = await seedVolunteer('Coordinator Cate', `cate${OURS}`)
      const created = await post(officer(coordinatorId, ['roster']), '/volunteers', {
        name: 'Mike Farmhand',
        mobile: '410-555-0188',
        smsConsent: false,
      })
      expect(created.status).toBe(201)
      return created.body.volunteerId as string
    }

    async function signedInByText(): Promise<string> {
      expect(await requestCode(orgId(), MIKE)).toEqual({ sent: true })
      const answered = await submitCode(orgId(), MIKE, STANDING_CODE)
      if (!answered.signedIn) throw new Error(`Not signed in: ${answered.because}`)
      return (answered.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    }

    it('is created from a name and a mobile, signs in by text, and reads the barn', async () => {
      const mikeId = await invitedByText()

      const cookie = await signedInByText()
      expect(verified).toEqual([{ to: MIKE, purpose: 'sign-in' }])
      expect(posted).toEqual([])

      const mine = me.parse((await get(api, '/me', cookie)).body)
      expect(mine.volunteerId).toBe(mikeId)
      expect(mine.email).toBeNull()
      expect(mine.mobile).toBe(MIKE)
      expect((await get(api, '/shifts', cookie)).status).toBe(200)
    })

    it('is refused with neither an address nor a mobile', async () => {
      const coordinatorId = await seedVolunteer('Coordinator Cate', `cate${OURS}`)

      const refused = await post(officer(coordinatorId, ['roster']), '/volunteers', {
        name: 'Nobody Reachable',
        email: '',
        smsConsent: false,
      })

      expect(refused).toEqual({ status: 409, body: { error: 'credential_required' } })
    })

    it('cannot remove the only credential it has', async () => {
      await invitedByText()
      const cookie = await signedInByText()

      const refused = await post(api, '/me/mobile/removal', {}, cookie)

      expect(refused).toEqual({ status: 409, body: { error: 'last_credential' } })
    })

    it('adds an address through a code, with no notice to an address that never existed', async () => {
      const mikeId = await invitedByText()
      const cookie = await signedInByText()

      const code = await askForCode(cookie, `mike${OURS}`)
      const added = await post(api, '/me/email', { email: `mike${OURS}`, code }, cookie)

      expect(added.status).toBe(200)
      expect(await emailOfVolunteer(mikeId)).toBe(`mike${OURS}`)
      // The code, and nothing else: there was no old address to tell.
      expect(posted.map((sent) => sent.to)).toEqual([`mike${OURS}`])
      // And now the number may go, because the address still signs him in.
      expect((await post(api, '/me/mobile/removal', {}, cookie)).status).toBe(204)
    })

    it('is refused a Role in words until there is an address, singly and in a batch', async () => {
      const mikeId = await invitedByText()
      const grantorId = await seedVolunteer('Owner Olu', `olu${OURS}`)
      const grantor = officer(grantorId, ['grants'])

      const refused = await post(grantor, '/volunteers/roles', {
        volunteerId: mikeId,
        role: 'volunteer_coordinator',
      })
      expect(refused).toEqual({ status: 409, body: { error: 'email_required_for_role' } })

      const batch = await post(grantor, '/volunteers/roles/batch', {
        volunteerIds: [mikeId],
        role: 'volunteer_coordinator',
      })
      expect(batch.body).toEqual({
        done: [],
        skipped: [{ volunteerId: mikeId, because: 'email_required_for_role' }],
      })

      await forOrg(orgId()).run((db) =>
        db
          .update(volunteers)
          .set({ email: `mike${OURS}` })
          .where(eq(volunteers.id, mikeId)),
      )
      const granted = await post(grantor, '/volunteers/roles', {
        volunteerId: mikeId,
        role: 'volunteer_coordinator',
      })
      expect(granted.status).toBe(204)
    })
  })
})
