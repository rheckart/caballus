/**
 * Physical per-Organisation auth isolation across two SQLite files (ADR 0030, ADR 0033).
 */
import { asc, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sessions, volunteerAccounts, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { api } from '../api/app'
import { setEmailTransport, type OutgoingEmail } from '../email'
import { actorForVolunteer, actorFrom } from './actor'
import { forgetCodeRequestsForTest, requestCode, submitCode } from './sign-in'
import { setVerifier } from './verify'
import { createVolunteer, grantRole } from './volunteers'

const RESCUE_A = '00000000-0000-0000-0000-0000000000a5'
const RESCUE_B = '00000000-0000-0000-0000-0000000000a6'
const OURS = '@one-rescue.test'

describe('an Account belongs to one rescue, against per-org SQLite databases', () => {
  let dataDir: TestDataDir
  let posted: OutgoingEmail[] = []

  const STANDING_CODE = '424242'

  function at(rescue: string): OrgId {
    return servingRescue(rescue)
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(at(RESCUE_A), {
      name: 'Rescue A',
      timeZone: 'America/New_York',
      seedShiftTypes: true,
    })
    await dataDir.provisionOrg(at(RESCUE_B), {
      name: 'Rescue B',
      timeZone: 'America/Chicago',
    })
  })

  beforeEach(() => {
    posted = []
    forgetCodeRequestsForTest()
    setEmailTransport((message) => {
      posted.push(message)
      return Promise.resolve()
    })
    setVerifier({
      start: () => Promise.resolve(),
      check: (_to, code) => Promise.resolve(code === STANDING_CODE),
    })
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setEmailTransport(null)
    setVerifier(null)
    vi.restoreAllMocks()
    await dataDir.wipeOrg(RESCUE_A as OrgId, { keepOrg: true })
    await dataDir.wipeOrg(RESCUE_B as OrgId, { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  function codeFor(email: string): string {
    const message = posted.findLast((sent) => sent.to === email)
    const digits = /\b(\d{6})\b/.exec(message?.text ?? '')
    if (digits?.[1] === undefined) throw new Error(`No code was mailed to ${email}`)
    return digits[1]
  }

  function cookieOf(headers: Headers): string {
    return (headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  }

  function carrying(cookie: string): Request {
    return new Request('http://barn.invalid/', { headers: { cookie } })
  }

  async function byEmail(rescue: string, email: string) {
    expect(await requestCode(at(rescue), email)).toEqual({ sent: true })
    const answered = await submitCode(at(rescue), email, codeFor(email))
    if (!answered.signedIn) throw new Error(`Not signed in at ${rescue}: ${answered.because}`)
    return answered
  }

  async function byText(rescue: string, mobile: string) {
    expect(await requestCode(at(rescue), mobile)).toEqual({ sent: true })
    const answered = await submitCode(at(rescue), mobile, STANDING_CODE)
    if (!answered.signedIn) throw new Error(`Not signed in at ${rescue}: ${answered.because}`)
    return answered
  }

  it('gives rescue B no way into rescue A’s officer, across physically separate DBs', async () => {
    const officer = await createVolunteer(at(RESCUE_A), {
      name: 'Ada President',
      email: `ada${OURS}`,
    })
    await grantRole(at(RESCUE_A), officer.id, 'president')
    const officerSignedIn = await byEmail(RESCUE_A, `ada${OURS}`)

    const impostor = await createVolunteer(at(RESCUE_B), {
      name: 'Not Ada',
      email: `ada${OURS}`,
      mobile: '+14105550188',
    })
    const impostorSignedIn = await byText(RESCUE_B, '410-555-0188')

    expect(impostorSignedIn.volunteerId).toBe(impostor.id)
    expect(impostor.id).not.toBe(officer.id)

    // Presented at A, B's session cookie resolves to nobody because sessions
    // live only inside B's SQLite file.
    const impostorCookie = cookieOf(impostorSignedIn.headers)
    expect(await actorFrom(at(RESCUE_A), carrying(impostorCookie))).toBeNull()
    expect(await actorForVolunteer(at(RESCUE_A), impostor.id)).toBeNull()

    // Rescue A has zero session or account rows belonging to B's volunteer.
    const aSessions = await forOrg(at(RESCUE_A)).run((db) =>
      db.select({ volunteerId: sessions.volunteerId }).from(sessions),
    )
    expect(aSessions.map((row) => row.volunteerId)).toEqual([officer.id])

    // Officer at A stays intact.
    posted = []
    forgetCodeRequestsForTest()
    const again = await byEmail(RESCUE_A, `ada${OURS}`)
    expect(again.volunteerId).toBe(officer.id)
    expect(await actorFrom(at(RESCUE_A), carrying(cookieOf(officerSignedIn.headers)))).toEqual({
      volunteerId: officer.id,
      domainScopes: expect.arrayContaining(['grants']) as unknown,
    })
  })

  it('gives somebody who volunteers at both rescues independent Accounts and sessions', async () => {
    const atA = await createVolunteer(at(RESCUE_A), { name: 'Bea Both', email: `bea${OURS}` })
    const atB = await createVolunteer(at(RESCUE_B), { name: 'Bea Both', email: `bea${OURS}` })

    const signedInAtA = await byEmail(RESCUE_A, `bea${OURS}`)
    forgetCodeRequestsForTest()
    const signedInAtB = await byEmail(RESCUE_B, `bea${OURS}`)

    const claimedA = await forOrg(at(RESCUE_A)).run((db) =>
      db.select({ volunteerId: volunteerAccounts.volunteerId }).from(volunteerAccounts),
    )
    const claimedB = await forOrg(at(RESCUE_B)).run((db) =>
      db.select({ volunteerId: volunteerAccounts.volunteerId }).from(volunteerAccounts),
    )
    expect(claimedA).toEqual([{ volunteerId: atA.id }])
    expect(claimedB).toEqual([{ volunteerId: atB.id }])

    const cookieA = cookieOf(signedInAtA.headers)
    const cookieB = cookieOf(signedInAtB.headers)
    expect((await actorFrom(at(RESCUE_A), carrying(cookieA)))?.volunteerId).toBe(atA.id)
    expect((await actorFrom(at(RESCUE_B), carrying(cookieB)))?.volunteerId).toBe(atB.id)
    expect(await actorFrom(at(RESCUE_B), carrying(cookieA))).toBeNull()
    expect(await actorFrom(at(RESCUE_A), carrying(cookieB))).toBeNull()
  })

  it('leaves the sign-in at A untouched by /me/email at B', async () => {
    const atA = await createVolunteer(at(RESCUE_A), { name: 'Cal Both', email: `cal${OURS}` })
    await createVolunteer(at(RESCUE_B), { name: 'Cal Both', email: `cal${OURS}` })
    await byEmail(RESCUE_A, `cal${OURS}`)
    forgetCodeRequestsForTest()
    const cookieB = cookieOf((await byEmail(RESCUE_B, `cal${OURS}`)).headers)

    at(RESCUE_B)
    const asked = await api.fetch(
      new Request(`http://barn.invalid${API_BASE}/me/email/code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieB },
        body: JSON.stringify({ email: `cal.new${OURS}`, idempotencyKey: newIdempotencyKey() }),
      }),
    )
    expect(asked.status).toBe(204)
    const moved = await api.fetch(
      new Request(`http://barn.invalid${API_BASE}/me/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: cookieB },
        body: JSON.stringify({
          email: `cal.new${OURS}`,
          code: codeFor(`cal.new${OURS}`),
          idempotencyKey: newIdempotencyKey(),
        }),
      }),
    )
    expect(moved.status).toBe(200)

    const [aVolunteer] = await forOrg(at(RESCUE_A)).run((db) =>
      db.select({ email: volunteers.email }).from(volunteers).orderBy(asc(volunteers.id)),
    )
    expect(aVolunteer?.email).toBe(`cal${OURS}`)

    const [bVolunteer] = await forOrg(at(RESCUE_B)).run((db) =>
      db
        .select({ email: volunteers.email })
        .from(volunteers)
        .where(eq(volunteers.email, `cal.new${OURS}`)),
    )
    expect(bVolunteer?.email).toBe(`cal.new${OURS}`)

    forgetCodeRequestsForTest()
    expect((await byEmail(RESCUE_A, `cal${OURS}`)).volunteerId).toBe(atA.id)
  })
})
