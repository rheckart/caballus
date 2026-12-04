/**
 * Two rescues behind two hosts, end to end (#112, ADR 0030, ADR 0033), against
 * separate SQLite files.
 */
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg } from '../../db/for-org'
import { horses } from '../../db/schema'
import { API_BASE } from '../../shared/api-client'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescues } from '../../test/rescue'
import { forgetCodeRequestsForTest, requestCode, submitCode } from '../auth/sign-in'
import { createVolunteer } from '../auth/volunteers'
import { setEmailTransport, type OutgoingEmail } from '../email'
import { setRescues, UNKNOWN_RESCUE } from '../rescues'
import { api } from './app'

const RESCUE_A = '00000000-0000-0000-0000-0000000000b8'
const RESCUE_B = '00000000-0000-0000-0000-0000000000b9'
const HOST_A = 'rescue-a.test'
const HOST_B = 'rescue-b.test:3000'

describe('a rescue is the host it is reached at', () => {
  let dataDir: TestDataDir
  let posted: OutgoingEmail[] = []

  function served() {
    const ids = servingRescues({ [HOST_A]: RESCUE_A, [HOST_B]: RESCUE_B })
    return { a: ids[HOST_A], b: ids[HOST_B] }
  }

  async function seedHorses(): Promise<void> {
    const { a, b } = served()
    if (a === undefined || b === undefined) throw new Error('Missing rescue orgs')
    await forOrg(a).run((db) => db.insert(horses).values({ id: uuidv7(), name: 'Applejack' }))
    await forOrg(b).run((db) => db.insert(horses).values({ id: uuidv7(), name: 'Biscuit' }))
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    const { a, b } = served()
    if (a === undefined || b === undefined) throw new Error('Missing rescue orgs')
    await dataDir.provisionOrg(a, {
      name: 'Rescue A',
      timeZone: 'America/New_York',
      seedShiftTypes: true,
    })
    await dataDir.provisionOrg(b, {
      name: 'Rescue B',
      timeZone: 'America/Chicago',
    })
    await seedHorses()
  })

  beforeEach(() => {
    posted = []
    forgetCodeRequestsForTest()
    setEmailTransport((message) => {
      posted.push(message)
      return Promise.resolve()
    })
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setEmailTransport(null)
    setRescues(null)
    vi.restoreAllMocks()
    const { a, b } = served()
    if (a !== undefined) await dataDir.wipeOrg(a, { keepOrg: true })
    if (b !== undefined) await dataDir.wipeOrg(b, { keepOrg: true })
    await seedHorses()
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function signedInAt(host: string, email: string): Promise<string> {
    const orgId = served()[host === HOST_A ? 'a' : 'b']
    if (orgId === undefined) throw new Error(`No rescue at ${host}`)
    await createVolunteer(orgId, { name: 'Someone', email })
    expect(await requestCode(orgId, email)).toEqual({ sent: true })
    const code = /\b(\d{6})\b/.exec(posted.findLast((sent) => sent.to === email)?.text ?? '')?.[1]
    const answered = await submitCode(orgId, email, code ?? '')
    if (!answered.signedIn) throw new Error(`Not signed in: ${answered.because}`)
    return (answered.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  }

  async function horsesAt(host: string, cookie?: string) {
    const response = await api.fetch(
      new Request(`http://internal${API_BASE}/horses`, {
        headers: { host, ...(cookie === undefined ? {} : { cookie }) },
      }),
    )
    return { status: response.status, body: (await response.json()) as unknown }
  }

  function names(body: unknown): string[] {
    const listed = (body as { horses?: { name: string }[] }).horses ?? []
    return listed.map((horse) => horse.name)
  }

  it('reads each rescue’s own horses at its own host, and only those', async () => {
    const cookieA = await signedInAt(HOST_A, 'ann@hosts.test')
    forgetCodeRequestsForTest()
    const cookieB = await signedInAt(HOST_B, 'ben@hosts.test')

    const atA = await horsesAt(HOST_A, cookieA)
    expect(atA.status).toBe(200)
    expect(names(atA.body)).toEqual(['Applejack'])

    const atB = await horsesAt(HOST_B, cookieB)
    expect(atB.status).toBe(200)
    expect(names(atB.body)).toEqual(['Biscuit'])
  })

  it('makes a cookie minted at one host nobody at the other', async () => {
    const cookieA = await signedInAt(HOST_A, 'cat@hosts.test')
    forgetCodeRequestsForTest()
    await signedInAt(HOST_B, 'cat@hosts.test')

    const crossed = await horsesAt(HOST_B, cookieA)
    expect(crossed.status).toBe(401)
    expect(names(crossed.body)).toEqual([])
  })

  it('answers a host nobody mapped with a 404 and a sentence, never the first rescue', async () => {
    const cookieA = await signedInAt(HOST_A, 'dee@hosts.test')

    const elsewhere = await horsesAt('rescue-c.test', cookieA)
    expect(elsewhere.status).toBe(404)
    expect(elsewhere.body).toEqual({ error: 'unknown_rescue', message: UNKNOWN_RESCUE })

    expect((await horsesAt('rescue-b.test')).status).toBe(404)
  })
})
