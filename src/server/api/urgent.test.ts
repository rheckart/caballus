/**
 * The Urgent Send, through the API application's own fetch entry (#77, ADR
 * 0028) — the same primary seam and the same real-Postgres discipline the rest
 * of these suites use.
 *
 * What is claimed here is the ticket's own acceptance. **Declining sends
 * nothing**: declaring Short and posting an Announcement are untouched, and the
 * send is a second endpoint nobody has to call. **The reachable count is
 * answered before the send**, from the same derivation the fan-out walks.
 * **Somebody with no number, no consent or a STOP against them is excluded and
 * counted in the shortfall.** **The hundred-and-twenty-first message in a day
 * is refused, loudly.** **With no configuration every send refuses** rather
 * than reaching nobody quietly. And **no test makes a paid call** — the
 * transport is replaced in `beforeEach`, which is what it is injectable for.
 *
 * Skipped, loudly, on a machine with no database: `docker compose up -d`,
 * then `psql -f scripts/provision-database.sql` and `npm run db:migrate`.
 */
import { and, eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { announcements, auditEntries, shiftRoster, shifts, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { contract } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import { now, type DayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue, servingRescues } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { DAILY_CAP, forgetTextsForTest, setSmsTransport, type OutgoingText } from '../sms'
import { timestampOf, today } from '../time'
import { buildApi } from './app'

const SHOUT_BARN = '00000000-0000-0000-0000-0000000000fc'
const TIME_ZONE = 'America/New_York'

describe('the Urgent Send, through the API', () => {
  let dataDir: TestDataDir

  /** Every text the run sent, in order. Nothing here reaches a carrier. */
  let texted: OutgoingText[] = []

  function orgId(): OrgId {
    return SHOUT_BARN as OrgId
  }

  function apiAs(volunteerId: string, scopes: readonly DomainScope[]) {
    return buildApi({
      idempotency: sqliteIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: scopes },
      }),
    })
  }

  function url(path: string): string {
    return `http://barn.invalid${API_BASE}${path}`
  }

  async function get(api: ReturnType<typeof apiAs>, path: string) {
    const response = await api.fetch(new Request(url(path)))
    return { status: response.status, body: (await bodyOf(response)) as Record<string, unknown> }
  }

  async function post(
    api: ReturnType<typeof apiAs>,
    path: string,
    payload: Record<string, unknown> = {},
  ) {
    const response = await api.fetch(
      new Request(url(path), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, idempotencyKey: newIdempotencyKey() }),
      }),
    )
    return { status: response.status, body: (await bodyOf(response)) as Record<string, unknown> }
  }

  async function bodyOf(response: Response): Promise<unknown> {
    const text = await response.text()
    return text === '' ? {} : (JSON.parse(text) as unknown)
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(orgId(), {
      name: 'Shout Barn Horse Rescue',
      timeZone: TIME_ZONE,
      seedShiftTypes: true,
    })
  })

  beforeEach(() => {
    // The rescue the one sender is registered for (#113): its `RESCUES` entry
    // says so, and the link in a text it sends is its own host (#83).
    servingRescue(SHOUT_BARN, { sms: true })
    texted = []
    forgetTextsForTest()
    setSmsTransport((message) => {
      texted.push(message)
      return Promise.resolve()
    })
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setSmsTransport(null)
    forgetTextsForTest()
    vi.restoreAllMocks()
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  function day(): DayString {
    return today(TIME_ZONE)
  }

  /**
   * A Volunteer, oriented so that `mayCover` would let them on a Shift, with
   * whichever of the three reachability facts the test is about.
   */
  async function volunteer(
    name: string,
    {
      mobile = null,
      consented = false,
      stopped = false,
      oriented = true,
    }: {
      mobile?: string | null
      consented?: boolean
      stopped?: boolean
      oriented?: boolean
    } = {},
  ): Promise<string> {
    const id = uuidv7()
    const stamped = timestampOf(now())
    await forOrg(orgId()).run((db) =>
      db.insert(volunteers).values({
        id,
        name,
        email: `${name.toLowerCase().replace(/\W/g, '')}-${newIdempotencyKey()}@shout.test`,
        mobile,
        orientedOn: oriented ? day() : null,
        smsConsentAt: consented ? stamped : null,
        smsStoppedAt: stopped ? stamped : null,
      }),
    )
    return id
  }

  /** Somebody who can actually be texted: a number, consent, and no STOP. */
  async function reachablePerson(name: string, mobile: string): Promise<string> {
    return volunteer(name, { mobile, consented: true })
  }

  /** A Shift today, already declared Short by `by`. */
  async function shortShift(by: string): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(shifts).values({
        id,
        day: day(),
        shiftType: 'feed_pm',
        startTime: '16:00',
        targetHeadcount: 3,
        staffingMode: 'standing_roster',
        shortDeclaredAt: timestampOf(now()),
        shortDeclaredBy: by,
      }),
    )
    return id
  }

  async function announcement(by: string, text = 'The hay comes Thursday.'): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) =>
      db.insert(announcements).values({
        id,
        text,
        expiresOn: day(),
        authoredBy: by,
      }),
    )
    return id
  }

  describe('who it reaches, answered before anybody presses send', () => {
    it('counts a number, consent and no STOP — and nothing else', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')
      await volunteer('No Number', { consented: true })
      await volunteer('No Consent', { mobile: '+14105550104' })
      await volunteer('Replied Stop', { mobile: '+14105550105', consented: true, stopped: true })

      const report = await get(apiAs(officer, ['roster']), '/reach')

      expect(report.status).toBe(200)
      expect(report.body.everyone).toEqual({ reachable: 2, total: 5 })
    })

    it('is on the read-everything floor, because it answers counts and never a number', async () => {
      // It has to be: whoever holds Shift Authority over a Shift may send about
      // it and may hold no Domain Scope at all, and a read cannot declare Shift
      // Authority (ADR 0016).
      const plain = await volunteer('Plain Volunteer')

      const report = await get(apiAs(plain, []), '/reach')

      expect(report.status).toBe(200)
      expect(JSON.stringify(report.body)).not.toContain('4105550')
    })

    it('counts a Shift by who could cover it, not by everybody', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const rostered = await reachablePerson('Ruth Calloway', '+14105550102')
      await reachablePerson('Free Volunteer', '+14105550103')
      // Could cover, cannot be reached: in the total and out of the reachable,
      // which is the shortfall the sender has to see.
      await volunteer('No Consent', { mobile: '+14105550106' })
      // A Candidate: no Orientation, so `mayCover` refuses and a text asking
      // them to cover would be asking for something the app would then refuse.
      // Out of both numbers — the shortfall is about people who could come.
      await volunteer('Not Oriented', {
        mobile: '+14105550104',
        consented: true,
        oriented: false,
      })
      const shiftId = await shortShift(officer)
      await forOrg(orgId()).run((db) =>
        db.insert(shiftRoster).values({
          id: uuidv7(),
          shiftId,
          volunteerId: rostered,
          position: 'volunteer',
          origin: 'standing_roster',
        }),
      )

      const report = await get(apiAs(officer, ['roster']), '/reach')

      const forShift = (report.body.shifts as { shiftId: string; reach: unknown }[]).find(
        (one) => one.shiftId === shiftId,
      )
      // Kate and the free volunteer are reachable; the third could come and
      // cannot be told. Joy is already coming, and the Candidate could not be
      // put on it at all — neither is in either number.
      expect(forShift?.reach).toEqual({ reachable: 2, total: 3 })
    })
  })

  describe('a Shift declared Short', () => {
    it('sends nothing until somebody asks for it', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')

      // Declaring Short is one act; the text is another. Declining the second
      // sends nothing, which is what two endpoints make true by construction.
      await shortShift(officer)

      expect(texted).toEqual([])
    })

    it('texts the people who could cover, in words a volunteer can act on', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')
      const shiftId = await shortShift(officer)

      const sent = await post(apiAs(officer, ['roster']), '/shifts/short/text', { shiftId })

      expect(sent.status).toBe(200)
      expect(sent.body).toEqual({ recipients: 2, sent: 2, unreachable: 0 })
      expect(texted.map((message) => message.to).sort()).toEqual(['+14105550101', '+14105550102'])
      // The reply is the receipt: somebody taps Cover, which is already a
      // record with a name on it (ADR 0028).
      expect(texted[0]?.text).toBe(
        `Caballus: Feed PM on ${day()} at 16:00 is short. Cover it: https://barn.invalid/shifts Reply STOP to stop.`,
      )
    })

    it('counts the unreachable in the shortfall rather than hiding them', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await volunteer('No Number', { consented: true })
      await volunteer('Replied Stop', { mobile: '+14105550105', consented: true, stopped: true })
      const shiftId = await shortShift(officer)

      const sent = await post(apiAs(officer, ['roster']), '/shifts/short/text', { shiftId })

      expect(sent.body).toEqual({ recipients: 1, sent: 1, unreachable: 2 })
    })

    it('refuses a Shift nobody has called short', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = uuidv7()
      await forOrg(orgId()).run((db) =>
        db.insert(shifts).values({
          id: shiftId,
          day: day(),
          shiftType: 'feed_am',
          startTime: '06:30',
          targetHeadcount: 3,
          staffingMode: 'standing_roster',
        }),
      )

      const refused = await post(apiAs(officer, ['roster']), '/shifts/short/text', { shiftId })

      expect(refused.status).toBe(409)
      expect(refused.body).toEqual({ error: 'not_short' })
      expect(texted).toEqual([])
    })

    it('refuses a second send against the same declaration', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)
      const api = apiAs(officer, ['roster'])
      await post(api, '/shifts/short/text', { shiftId })
      texted = []

      const again = await post(api, '/shifts/short/text', { shiftId })

      expect(again.status).toBe(409)
      expect(again.body).toEqual({ error: 'already_sent' })
      expect(texted).toEqual([])
    })

    it('lets a Shift called short a second time be sent a second time', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)
      const api = apiAs(officer, ['roster'])
      await post(api, '/shifts/short/text', { shiftId })

      // Cleared and declared again: a second genuine shortage on the same Shift
      // is a second thing worth saying, and no column had to be reset for it.
      const clearedAt = timestampOf(now())
      await forOrg(orgId()).run(async (db) => {
        await db
          .update(shifts)
          .set({ shortClearedAt: clearedAt, shortClearedBy: officer })
          .where(eq(shifts.id, shiftId))
        await db
          .update(shifts)
          .set({
            shortDeclaredAt: timestampOf(now()),
            shortDeclaredBy: officer,
            shortClearedAt: null,
            shortClearedBy: null,
          })
          .where(eq(shifts.id, shiftId))
      })
      texted = []

      const again = await post(api, '/shifts/short/text', { shiftId })

      expect(again.status).toBe(200)
      expect(texted).toHaveLength(1)
    })

    it('refuses somebody who is neither on the Shift nor holding a Scope', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)
      const stranger = await volunteer('Plain Volunteer')

      const refused = await post(apiAs(stranger, []), '/shifts/short/text', { shiftId })

      expect(refused.status).toBe(403)
      expect(texted).toEqual([])
    })

    it('takes it from a rostered Lead who holds no Domain Scope at all', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)
      const lead = await reachablePerson('Lead Volunteer', '+14105550109')
      await forOrg(orgId()).run((db) =>
        db.insert(shiftRoster).values({
          id: uuidv7(),
          shiftId,
          volunteerId: lead,
          position: 'lead',
          origin: 'standing_roster',
        }),
      )

      const sent = await post(apiAs(lead, []), '/shifts/short/text', { shiftId })

      expect(sent.status).toBe(200)
    })
  })

  describe('an Announcement whose news will not keep', () => {
    it('sends nothing when it is posted, and everything when somebody asks', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')
      const announcementId = await announcement(officer)

      // ADR 0018 said the app sends nothing about an Announcement. Posting still
      // sends nothing; this is the second act that amends it.
      expect(texted).toEqual([])

      const sent = await post(apiAs(officer, ['financial']), '/announcements/text', {
        announcementId,
      })

      expect(sent.status).toBe(200)
      expect(sent.body).toEqual({ recipients: 2, sent: 2, unreachable: 0 })
      // The Announcement's own words, unedited: nothing is said in a text that
      // is not already written somewhere it will still be true tomorrow.
      expect(texted[0]?.text).toBe(
        'Caballus: The hay comes Thursday. More: https://barn.invalid Reply STOP to stop.',
      )
    })

    it('refuses a second send, because nobody is told twice', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const announcementId = await announcement(officer)
      const api = apiAs(officer, ['roster'])
      await post(api, '/announcements/text', { announcementId })

      const again = await post(api, '/announcements/text', { announcementId })

      expect(again.status).toBe(409)
      expect(again.body).toEqual({ error: 'already_sent' })
    })

    it('refuses somebody holding no Domain Scope at all', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const announcementId = await announcement(officer)
      const plain = await volunteer('Plain Volunteer')

      const refused = await post(apiAs(plain, []), '/announcements/text', { announcementId })

      expect(refused.status).toBe(403)
      expect(texted).toEqual([])
    })
  })

  describe('the machinery', () => {
    it('refuses every send when there is no transport at all', async () => {
      setSmsTransport(null)
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)

      const refused = await post(apiAs(officer, ['roster']), '/shifts/short/text', { shiftId })

      // Loudly, and as a fact about the deployment rather than about this
      // Shift: `sent: 0` would read like everybody has left the rescue.
      expect(refused.status).toBe(503)
      expect(refused.body).toEqual({ error: 'sms_not_configured' })
    })

    it('refuses every send from a rescue the sender is not registered for (#113)', async () => {
      // A second rescue on the same deployment: its entry has no `"sms": true`,
      // because the one Twilio sender is registered for the existing rescue
      // alone (ADR 0028). Nothing leaves, and it is said the way a box with no
      // Twilio says it.
      servingRescue(SHOUT_BARN)
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')
      const shiftId = await shortShift(officer)
      const api = apiAs(officer, ['roster'])

      const reach = await get(api, '/reach')
      expect(reach.body.texts).toBe(false)

      const short = await post(api, '/shifts/short/text', { shiftId })
      expect(short.status).toBe(503)
      expect(short.body).toEqual({ error: 'sms_not_configured' })

      const posted = await post(api, '/announcements', {
        text: 'The hay comes Thursday.',
        expiresOn: day(),
      })
      const announcement = await post(api, '/announcements/text', {
        announcementId: posted.body.announcementId,
      })
      expect(announcement.status).toBe(503)
      expect(texted).toEqual([])

      // And the registered rescue still sends, and says so before the confirm.
      servingRescue(SHOUT_BARN, { sms: true })
      expect((await get(api, '/reach')).body.texts).toBe(true)
      expect((await post(api, '/shifts/short/text', { shiftId })).status).toBe(200)
    })

    it('links to the host of the rescue that sent it (#113)', async () => {
      servingRescues({ 'shout-barn.example': SHOUT_BARN }, { 'shout-barn.example': { sms: true } })
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')
      const shiftId = await shortShift(officer)

      await apiAs(officer, ['roster']).fetch(
        new Request(`http://shout-barn.example${API_BASE}/shifts/short/text`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ shiftId, idempotencyKey: newIdempotencyKey() }),
        }),
      )

      expect(texted.map((one) => one.text).join('\n')).toContain(
        'https://shout-barn.example/shifts',
      )
    })

    it('refuses the hundred-and-twenty-first message in a day, and says so in the log', async () => {
      const lines: string[] = []
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        lines.push(String(chunk))
        return true
      })
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      await reachablePerson('Ruth Calloway', '+14105550102')
      const shiftId = await shortShift(officer)
      // The cap is process-wide and rolling; spend all but one of it.
      let spent = 0
      setSmsTransport(() => {
        spent += 1
        texted.push({ to: 'filler', text: '' })
        return Promise.resolve()
      })
      const { sendText } = await import('../sms')
      for (let index = 0; index < DAILY_CAP - 1; index += 1) {
        await sendText(SHOUT_BARN as OrgId, { to: 'x', text: 'y' })
      }
      expect(spent).toBe(DAILY_CAP - 1)

      const sent = await post(apiAs(officer, ['roster']), '/shifts/short/text', { shiftId })

      // One got through and the other did not, reported rather than assumed.
      expect(sent.body).toMatchObject({ recipients: 2, sent: 1 })
      expect(lines.join('')).toContain('urgent_send_not_sent')
    })

    it('writes down a STOP the carrier reports, so the next count is right', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const gone = await reachablePerson('Ruth Calloway', '+14105550102')
      const shiftId = await shortShift(officer)
      setSmsTransport((message) => {
        if (message.to === '+14105550102') {
          return Promise.reject(new Error('Twilio answered 400 (21610): unsubscribed'))
        }
        texted.push(message)
        return Promise.resolve()
      })

      const sent = await post(apiAs(officer, ['roster']), '/shifts/short/text', { shiftId })

      expect(sent.body).toMatchObject({ recipients: 2, sent: 1 })
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ smsStoppedAt: volunteers.smsStoppedAt })
          .from(volunteers)
          .where(eq(volunteers.id, gone)),
      )
      // Twilio is the system of record for an opt-out and legally has to be;
      // this is the rescue's copy, so *this reaches 47 of 60* is right next time.
      expect(row?.smsStoppedAt).not.toBeNull()
    })

    it('carries the send back on the read, so no screen offers one twice', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)
      const api = apiAs(officer, ['roster'])
      const announcementId = await announcement(officer)

      const before = await get(api, '/shifts')
      expect(
        (
          before.body.shifts as { id: string; short: { urgentSentAt: number | null } | null }[]
        ).find((one) => one.id === shiftId)?.short?.urgentSentAt,
      ).toBeNull()

      await post(api, '/shifts/short/text', { shiftId })
      await post(api, '/announcements/text', { announcementId })

      // *Nobody is told twice* has to be visible and not only enforced: a
      // screen that offered the send would be quoting a reachable count for a
      // request the server would refuse.
      const after = await get(api, '/shifts')
      expect(
        (after.body.shifts as { id: string; short: { urgentSentAt: number | null } | null }[]).find(
          (one) => one.id === shiftId,
        )?.short?.urgentSentAt,
      ).toEqual(expect.any(Number))

      const wall = await get(api, '/announcements')
      expect(
        (wall.body.announcements as { id: string; urgentSentAt: number | null }[]).find(
          (one) => one.id === announcementId,
        )?.urgentSentAt,
      ).toEqual(expect.any(Number))
    })

    it('offers the send afresh when a Shift is called short a second time', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const shiftId = await shortShift(officer)
      const api = apiAs(officer, ['roster'])
      await post(api, '/shifts/short/text', { shiftId })

      await forOrg(orgId()).run(async (db) => {
        await db
          .update(shifts)
          .set({ shortClearedAt: timestampOf(now()), shortClearedBy: officer })
          .where(eq(shifts.id, shiftId))
        await db
          .update(shifts)
          .set({
            shortDeclaredAt: timestampOf(now()),
            shortDeclaredBy: officer,
            shortClearedAt: null,
            shortClearedBy: null,
          })
          .where(eq(shifts.id, shiftId))
      })

      // A send older than the declaration belongs to a shortage somebody
      // already cleared, so nothing had to be reset for this to read as unsent.
      const after = await get(api, '/shifts')
      expect(
        (after.body.shifts as { id: string; short: { urgentSentAt: number | null } | null }[]).find(
          (one) => one.id === shiftId,
        )?.short?.urgentSentAt,
      ).toBeNull()
    })

    it('declares neverQueued on both sends, because the app is the medium here', () => {
      // ADR 0018's restated rule. Declaring Short queues — a Shift needing
      // people is true whether or not the app knows — and a text about Tuesday
      // arriving on Thursday is the failure that rule exists to prevent.
      expect(contract.writes['/shifts/short/text'].neverQueued).toBe(true)
      expect(contract.writes['/announcements/text'].neverQueued).toBe(true)
      expect('neverQueued' in contract.writes['/shifts/short']).toBe(false)
    })
  })

  /**
   * Clearing a recorded STOP (#82, ADR 0028).
   *
   * The un-stop is an act inside the app rather than a webhook: START, YES and
   * UNSTOP are keywords the campaign registers and Twilio honours, and this
   * application never hears about it. Until this existed the column was written
   * in one place and cleared nowhere, so somebody who did exactly what they
   * were told to do to come back stayed out of every count permanently.
   */
  describe('clearing a recorded STOP, which the carrier never tells us about', () => {
    it('lets a roster holder clear it, and counts them again immediately', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const back = await volunteer('Ruth Calloway', {
        mobile: '+14105550102',
        consented: true,
        stopped: true,
      })
      const api = apiAs(officer, ['roster'])
      expect((await get(api, '/reach')).body.everyone).toEqual({ reachable: 1, total: 2 })

      const cleared = await post(api, '/volunteers/sms-stop-clearance', { volunteerId: back })

      expect(cleared.status).toBe(204)
      // The acceptance in one line: *this reaches 47 of 60* stops being wrong
      // about the one person who asked to be counted.
      expect((await get(api, '/reach')).body.everyone).toEqual({ reachable: 2, total: 2 })
    })

    it('lets a Volunteer clear their own, with no Domain Scope and no volunteerId', async () => {
      const mine = await volunteer('Beth Ann', {
        mobile: '+14105550103',
        consented: true,
        stopped: true,
      })

      // The floor, and the payload has no field that could name anybody else:
      // the subject is the actor structurally (ADR 0027).
      const cleared = await post(apiAs(mine, []), '/me/sms-stop-clearance')

      expect(cleared.status).toBe(204)
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ smsStoppedAt: volunteers.smsStoppedAt })
          .from(volunteers)
          .where(eq(volunteers.id, mine)),
      )
      expect(row?.smsStoppedAt).toBeNull()
      expect(Object.keys(contract.writes['/me/sms-stop-clearance'].accepts.shape)).toEqual([])
    })

    it('does not touch consent, so somebody who never agreed stays unreachable', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const never = await volunteer('No Consent', { mobile: '+14105550104', stopped: true })
      const api = apiAs(officer, ['roster'])

      await post(api, '/volunteers/sms-stop-clearance', { volunteerId: never })

      // Two facts, two columns. This is not a second consent, and clearing one
      // must never quietly answer the other's question.
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({
            smsConsentAt: volunteers.smsConsentAt,
            smsStoppedAt: volunteers.smsStoppedAt,
          })
          .from(volunteers)
          .where(eq(volunteers.id, never)),
      )
      expect(row?.smsConsentAt).toBeNull()
      expect(row?.smsStoppedAt).toBeNull()
      expect((await get(api, '/reach')).body.everyone).toEqual({ reachable: 1, total: 2 })
    })

    it('lets the carrier win again: a later 21610 re-stamps the column', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const back = await volunteer('Ruth Calloway', {
        mobile: '+14105550102',
        consented: true,
        stopped: true,
      })
      const api = apiAs(officer, ['roster'])
      await post(api, '/volunteers/sms-stop-clearance', { volunteerId: back })
      const shiftId = await shortShift(officer)
      setSmsTransport((message) => {
        if (message.to === '+14105550102') {
          return Promise.reject(new Error('Twilio answered 400 (21610): unsubscribed'))
        }
        texted.push(message)
        return Promise.resolve()
      })

      await post(api, '/shifts/short/text', { shiftId })

      // Clearing is our copy alone. Twilio is the system of record and legally
      // has to be, so somebody who never actually texted START comes straight
      // back out on the next send.
      const [row] = await forOrg(orgId()).run((db) =>
        db
          .select({ smsStoppedAt: volunteers.smsStoppedAt })
          .from(volunteers)
          .where(eq(volunteers.id, back)),
      )
      expect(row?.smsStoppedAt).not.toBeNull()
    })

    it('is quiet about a Volunteer who has no STOP recorded, rather than writing noise', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const fine = await reachablePerson('Ruth Calloway', '+14105550102')

      const cleared = await post(apiAs(officer, ['roster']), '/volunteers/sms-stop-clearance', {
        volunteerId: fine,
      })

      expect(cleared.status).toBe(204)
      // An entry saying a STOP went from absent to absent is noise in the one
      // record that has to stay readable.
      const entries = await forOrg(orgId()).run((db) =>
        db
          .select({ id: auditEntries.id })
          .from(auditEntries)
          .where(and(eq(auditEntries.entityId, fine), eq(auditEntries.field, 'sms_stopped'))),
      )
      expect(entries.length).toBe(0)
    })

    it('audits the clearance as a current-state edit, with no reason', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const back = await volunteer('Ruth Calloway', {
        mobile: '+14105550102',
        consented: true,
        stopped: true,
      })

      await post(apiAs(officer, ['roster']), '/volunteers/sms-stop-clearance', {
        volunteerId: back,
      })

      // Never a grant: nobody asks why the texts came back on (ADR 0027).
      const [entry] = await forOrg(orgId()).run((db) =>
        db
          .select({
            actorVolunteerId: auditEntries.actorVolunteerId,
            field: auditEntries.field,
            before: auditEntries.before,
            after: auditEntries.after,
            reason: auditEntries.reason,
          })
          .from(auditEntries)
          .where(and(eq(auditEntries.entityId, back), eq(auditEntries.field, 'sms_stopped'))),
      )
      expect(entry?.actorVolunteerId).toBe(officer)
      expect(entry?.before).toBe('recorded')
      expect(entry?.after).toBe('cleared')
      expect(entry?.reason).toBeNull()
    })

    it('refuses a roster clearance from somebody without the Scope', async () => {
      const officer = await reachablePerson('Kate Ellery', '+14105550101')
      const back = await volunteer('Ruth Calloway', {
        mobile: '+14105550102',
        consented: true,
        stopped: true,
      })

      const refused = await post(apiAs(officer, []), '/volunteers/sms-stop-clearance', {
        volunteerId: back,
      })

      expect(refused.status).toBe(403)
    })

    it('offers no way to write a STOP, because that column is the carrier’s answer', () => {
      // `sms_stopped_at` is the rescue's copy of what a volunteer told Twilio.
      // A Coordinator writing *into* it would make two different facts
      // indistinguishable; withdrawing consent is the other column.
      expect(Object.keys(contract.writes).filter((path) => path.includes('sms-stop'))).toEqual([
        '/me/sms-stop-clearance',
        '/volunteers/sms-stop-clearance',
      ])
    })
  })
})
