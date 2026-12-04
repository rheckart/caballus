/**
 * SQLite integration tests for the transactional SMS and Email outboxes
 * and `afterCommit` idempotency semantics (ADR 0033).
 */
import { eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { forOrg, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { announcements, outboxEmail, outboxSms, volunteers } from '../../db/schema'
import { sqliteNow } from '../../db/sqlite-time'
import { buildApi } from '../../server/api/app'
import { setEmailTransport, type OutgoingEmail } from '../../server/email'
import { anonymousContext } from '../../server/request-context'
import { DAILY_CAP, forgetTextsForTest, setSmsTransport, type OutgoingText } from '../../server/sms'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { dayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { drainEmailBatch, drainPendingEmailOutbox, enqueueEmailBatch } from './email'
import { recoverPendingOutboxes } from './recovery'
import { drainPendingSmsOutbox, drainSmsBatch, enqueueSmsBatch } from './sms'

const OUTBOX_BARN = '00000000-0000-0000-0000-0000000000da'
const UNPROVISIONED_BARN = '00000000-0000-0000-0000-0000000000db'
const TIME_ZONE = 'America/New_York'

describe('transactional SMS & email outbox (SQLite)', () => {
  let dataDir: TestDataDir
  let texted: OutgoingText[] = []
  let emailed: OutgoingEmail[] = []

  beforeAll(async () => {
    dataDir = createTestDataDir()
    await dataDir.provisionOrg(OUTBOX_BARN as OrgId, {
      name: 'Outbox Test Rescue',
      timeZone: TIME_ZONE,
      seedShiftTypes: true,
    })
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
    await dataDir.wipeOrg(OUTBOX_BARN as OrgId, { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function seedVolunteer(mobile: string): Promise<string> {
    const id = uuidv7()
    await forOrg(OUTBOX_BARN as OrgId).run((db) =>
      db.insert(volunteers).values({
        id,
        name: 'Volunteer',
        email: `v-${newIdempotencyKey()}@outbox.test`,
        mobile,
        smsConsentAt: sqliteNow,
      }),
    )
    return id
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

    forgetTextsForTest()
    texted = []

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

    await forOrg(orgId).run((db) =>
      db
        .update(outboxSms)
        .set({ status: 'sent', sentAt: sqliteNow, attempts: 1 })
        .where(eq(outboxSms.volunteerId, goodId)),
    )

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
    expect(texted).toEqual([])

    const [volRow] = await forOrg(orgId).run((db) =>
      db
        .select({ smsStoppedAt: volunteers.smsStoppedAt })
        .from(volunteers)
        .where(eq(volunteers.id, stoppedId)),
    )
    expect(volRow?.smsStoppedAt).not.toBeNull()

    const rows = await forOrg(orgId).run((db) =>
      db
        .select({ status: outboxSms.status })
        .from(outboxSms)
        .where(eq(outboxSms.batchId, enqueued.batchId)),
    )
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

    await forOrg(orgId).run((db) =>
      db
        .update(outboxEmail)
        .set({ status: 'sent', sentAt: sqliteNow, attempts: 1 })
        .where(eq(outboxEmail.recipient, 'a@test.invalid')),
    )

    const recovered = await drainPendingEmailOutbox(orgId)
    expect(recovered).toEqual({ batches: 1, sent: 1, failed: 0 })
    expect(emailed.map((m) => m.to)).toEqual(['b@test.invalid'])

    const retry = await drainEmailBatch(orgId, batch.batchId)
    expect(retry).toEqual({ sent: 0, failed: 0 })
  })

  it('never re-executes afterCommit or double-sends on an idempotent replay', async () => {
    const volunteerId = await seedVolunteer('+14105550101')
    const announcementId = uuidv7()
    await forOrg(OUTBOX_BARN as OrgId).run((db) =>
      db.insert(announcements).values({
        id: announcementId,
        text: 'Hay arrives today.',
        expiresOn: dayString('2099-01-01'),
        authoredBy: volunteerId,
      }),
    )

    const api = buildApi({
      idempotency: sqliteIdempotency(),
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
    expect(texted).toHaveLength(1)
  })

  it('recovers pending SMS and email batches across orgs while skipping unprovisioned orgs', async () => {
    const orgId = OUTBOX_BARN as OrgId
    const vAlreadySent = await seedVolunteer('+14105550101')
    const vPending = await seedVolunteer('+14105550102')

    await forOrg(orgId).run((db) =>
      enqueueSmsBatch(db, orgId, [
        { kind: 'shift_short', volunteerId: vAlreadySent, recipient: '+14105550101', body: 'old' },
        { kind: 'shift_short', volunteerId: vPending, recipient: '+14105550102', body: 'new' },
      ]),
    )
    await forOrg(orgId).run((db) =>
      db
        .update(outboxSms)
        .set({ status: 'sent', sentAt: sqliteNow, attempts: 1 })
        .where(eq(outboxSms.volunteerId, vAlreadySent)),
    )

    await forOrg(orgId).run((db) =>
      enqueueEmailBatch(db, orgId, [
        { kind: 'staffing_digest', recipient: 'done@test.invalid', subject: 'S', body: 'B' },
        { kind: 'staffing_digest', recipient: 'todo@test.invalid', subject: 'S', body: 'B' },
      ]),
    )
    await forOrg(orgId).run((db) =>
      db
        .update(outboxEmail)
        .set({ status: 'sent', sentAt: sqliteNow, attempts: 1 })
        .where(eq(outboxEmail.recipient, 'done@test.invalid')),
    )

    const report = await recoverPendingOutboxes([
      UNPROVISIONED_BARN as OrgId,
      orgId,
      orgId, // duplicate should be deduplicated
    ])

    expect(report).toEqual({
      orgsChecked: 1,
      orgsSkipped: 1,
      smsBatches: 1,
      smsSent: 1,
      smsFailed: 0,
      smsUnsubscribed: 0,
      emailBatches: 1,
      emailSent: 1,
      emailFailed: 0,
    })
    expect(texted.map((m) => m.to)).toEqual(['+14105550102'])
    expect(emailed.map((m) => m.to)).toEqual(['todo@test.invalid'])
  })
})
