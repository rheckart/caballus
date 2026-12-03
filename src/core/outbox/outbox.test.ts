/**
 * Postgres integration tests for the transactional SMS and Email outboxes
 * and `afterCommit` idempotency semantics (ADR 0033).
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeDb, forOrg, type OrgId } from '../../db/for-org'
import { postgresIdempotency } from '../../db/idempotency'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { buildApi } from '../../server/api/app'
import { setEmailTransport, type OutgoingEmail } from '../../server/email'
import { anonymousContext } from '../../server/request-context'
import { DAILY_CAP, forgetTextsForTest, setSmsTransport, type OutgoingText } from '../../server/sms'
import { seedRescueShiftTypes } from '../../test/shift-types'
import { servingRescue } from '../../test/rescue'
import { drainPendingEmailOutbox, drainEmailBatch, enqueueEmailBatch } from './email'
import { drainPendingSmsOutbox, drainSmsBatch, enqueueSmsBatch } from './sms'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const OUTBOX_BARN = '00000000-0000-0000-0000-0000000000da'
const TIME_ZONE = 'America/New_York'

describe.skipIf(!reachable)('transactional SMS & email outbox (Postgres)', () => {
  const owner = postgres(ownerUrl, { max: 1 })
  let texted: OutgoingText[] = []
  let emailed: OutgoingEmail[] = []

  beforeAll(async () => {
    await wipe()
    await owner`
      insert into orgs (id, name, time_zone)
      values (${OUTBOX_BARN}, 'Outbox Test Rescue', ${TIME_ZONE})
    `
    await seedRescueShiftTypes(owner, OUTBOX_BARN)
  })

  beforeEach(() => {
    servingRescue(OUTBOX_BARN, { sms: true })
    forgetTextsForTest()
    texted = []
    emailed = []
    setSmsTransport((message) => {
      texted.push(message)
      return Promise.resolve()
    })
    setEmailTransport((message) => {
      emailed.push(message)
      return Promise.resolve()
    })
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(async () => {
    setSmsTransport(null)
    setEmailTransport(null)
    forgetTextsForTest()
    vi.restoreAllMocks()
    await wipe({ keepOrg: true })
  })

  afterAll(async () => {
    await wipe()
    await owner.end()
    await closeDb()
  })

  async function wipe({ keepOrg = false }: { keepOrg?: boolean } = {}): Promise<void> {
    await owner`delete from outbox_sms where org_id = ${OUTBOX_BARN}`
    await owner`delete from outbox_email where org_id = ${OUTBOX_BARN}`
    await owner`delete from audit_entries where org_id = ${OUTBOX_BARN}`
    await owner`delete from announcements where org_id = ${OUTBOX_BARN}`
    await owner`delete from idempotency_keys where org_id = ${OUTBOX_BARN}`
    await owner`delete from volunteers where org_id = ${OUTBOX_BARN}`
    if (!keepOrg) {
      await owner`delete from shift_types where org_id = ${OUTBOX_BARN}`
      await owner`delete from orgs where id = ${OUTBOX_BARN}`
    }
  }

  async function seedVolunteer(mobile: string): Promise<string> {
    const [row] = await owner`
      insert into volunteers (id, org_id, name, email, mobile, sms_consent_at)
      values (gen_random_uuid(), ${OUTBOX_BARN}, 'Volunteer', ${`v-${newIdempotencyKey()}@outbox.test`}, ${mobile}, now())
      returning id
    `
    return String(row?.id)
  }

  it('enqueues SMS atomically inside tx and drains outside tx with durable 24h cap across restart', async () => {
    const orgId = OUTBOX_BARN as OrgId
    const vId = await seedVolunteer('+14105550101')

    const items = Array.from({ length: DAILY_CAP }, (_, index) => ({
      kind: 'shift_short',
      volunteerId: vId,
      recipient: '+14105550101',
      body: `msg-${String(index)}`,
    }))

    const first = await forOrg(orgId).run((db) => enqueueSmsBatch(db, orgId, items))
    expect(first.queued).toBe(DAILY_CAP)
    expect(first.refusedByCap).toBe(0)

    const drained = await drainSmsBatch(orgId, first.batchId)
    expect(drained).toEqual({ sent: DAILY_CAP, failed: 0, unsubscribed: 0 })
    expect(texted).toHaveLength(DAILY_CAP)

    // Simulate process restart clearing the in-memory cap window.
    forgetTextsForTest()
    texted = []

    // The durable DB cap in `outbox_sms` still blocks the 121st message!
    const overflow = await forOrg(orgId).run((db) =>
      enqueueSmsBatch(db, orgId, [
        { kind: 'shift_short', volunteerId: vId, recipient: '+14105550101', body: 'msg-overflow' },
      ]),
    )
    expect(overflow.queued).toBe(0)
    expect(overflow.refusedByCap).toBe(1)

    const afterOverflow = await drainSmsBatch(orgId, overflow.batchId)
    expect(afterOverflow).toEqual({ sent: 0, failed: 0, unsubscribed: 0 })
    expect(texted).toHaveLength(0)
  })

  it('sweeps pending SMS rows on recovery without resending already-sent rows, and records 21610 STOP', async () => {
    const orgId = OUTBOX_BARN as OrgId
    const goodId = await seedVolunteer('+14105550101')
    const stoppedId = await seedVolunteer('+14105550102')

    const enqueued = await forOrg(orgId).run((db) =>
      enqueueSmsBatch(db, orgId, [
        { kind: 'announcement', volunteerId: goodId, recipient: '+14105550101', body: 'hi' },
        { kind: 'announcement', volunteerId: stoppedId, recipient: '+14105550102', body: 'hi' },
      ]),
    )

    // Pre-mark goodId as already sent before recovery sweep.
    await owner`
      update outbox_sms set status = 'sent', sent_at = now(), attempts = 1
      where org_id = ${OUTBOX_BARN} and volunteer_id = ${goodId}
    `

    setSmsTransport((message) => {
      if (message.to === '+14105550102') {
        return Promise.reject(new Error('Twilio answered 400 (21610): unsubscribed'))
      }
      texted.push(message)
      return Promise.resolve()
    })

    const recovered = await drainPendingSmsOutbox(orgId)
    expect(recovered.batches).toBe(1)
    expect(recovered.sent).toBe(0)
    expect(recovered.unsubscribed).toBe(1)
    // goodId was NEVER re-sent!
    expect(texted).toEqual([])

    const [volRow] = await owner`select sms_stopped_at from volunteers where id = ${stoppedId}`
    expect(volRow?.sms_stopped_at).not.toBeNull()
    const rows = await owner`select status from outbox_sms where batch_id = ${enqueued.batchId}`
    expect(rows.map((r) => r.status).sort()).toEqual(['sent', 'unsubscribed'])
  })

  it('enqueues and drains email batches with recovery without double-send', async () => {
    const orgId = OUTBOX_BARN as OrgId
    const batch = await forOrg(orgId).run((db) =>
      enqueueEmailBatch(db, orgId, [
        { kind: 'staffing_digest', recipient: 'a@test.invalid', subject: 'S', body: 'B' },
        { kind: 'staffing_digest', recipient: 'b@test.invalid', subject: 'S', body: 'B' },
      ]),
    )
    expect(batch.queued).toBe(2)

    await owner`
      update outbox_email set status = 'sent', sent_at = now(), attempts = 1
      where org_id = ${OUTBOX_BARN} and recipient = 'a@test.invalid'
    `

    const recovered = await drainPendingEmailOutbox(orgId)
    expect(recovered).toEqual({ batches: 1, sent: 1, failed: 0 })
    expect(emailed.map((m) => m.to)).toEqual(['b@test.invalid'])

    const retry = await drainEmailBatch(orgId, batch.batchId)
    expect(retry).toEqual({ sent: 0, failed: 0 })
  })

  it('never re-executes afterCommit or double-sends on an idempotent replay', async () => {
    const volunteerId = await seedVolunteer('+14105550101')
    const [ann] = await owner`
      insert into announcements (id, org_id, text, expires_on, authored_by)
      values (gen_random_uuid(), ${OUTBOX_BARN}, 'Hay arrives today.', '2099-01-01', ${volunteerId})
      returning id
    `
    const announcementId = String(ann?.id)

    const api = buildApi({
      idempotency: postgresIdempotency(),
      context: (request) => ({
        ...anonymousContext(request),
        actor: { volunteerId, domainScopes: ['roster'] },
      }),
    })

    const key = newIdempotencyKey()
    const send = () =>
      api.fetch(
        new Request(`http://barn.invalid${API_BASE}/announcements/text`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ announcementId, idempotencyKey: key }),
        }),
      )

    const first = await send()
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ recipients: 1, sent: 1, unreachable: 0 })
    expect(texted).toHaveLength(1)

    const replay = await send()
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ recipients: 1, sent: 1, unreachable: 0 })
    // Replayed from idempotency_keys; zero additional Twilio calls!
    expect(texted).toHaveLength(1)
  })
})
