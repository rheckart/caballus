/**
 * Announcements and Contacts, through the API application's own fetch entry
 * — the same primary seam `src/server/api/horses.test.ts` uses (#46, ADR
 * 0014, ADR 0018).
 *
 * Skipped, loudly, on a machine with no database: `docker compose up -d`,
 * then `psql -f scripts/provision-database.sql` and `npm run db:migrate`.
 */
import { and, asc, eq } from 'drizzle-orm'
import { v7 as uuidv7 } from 'uuid'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { forOrg, OrgDatabaseNotProvisionedError, type OrgId } from '../../db/for-org'
import { sqliteIdempotency } from '../../db/idempotency'
import { announcements, auditEntries, volunteers } from '../../db/schema'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import { contract } from '../../shared/api-contract'
import type { DomainScope } from '../../shared/domain-scopes'
import { dayString } from '../../shared/time'
import { createTestDataDir, type TestDataDir } from '../../test/org-db'
import { servingRescue } from '../../test/rescue'
import { anonymousContext } from '../request-context'
import { addDays } from '../time'
import { buildApi } from './app'

const FIELD_BARN = '00000000-0000-0000-0000-0000000000ed'

describe('Announcements and Contacts, through the API', () => {
  let dataDir: TestDataDir

  function orgId(): OrgId {
    return FIELD_BARN as OrgId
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

  async function get(
    api: ReturnType<typeof apiAs>,
    path: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await api.fetch(new Request(url(path)))
    return { status: response.status, body: (await bodyOf(response)) as Record<string, unknown> }
  }

  async function post(
    api: ReturnType<typeof apiAs>,
    path: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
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
    if (text === '') return {}
    return JSON.parse(text) as unknown
  }

  beforeAll(async () => {
    dataDir = createTestDataDir()
    servingRescue(FIELD_BARN)
    await dataDir.provisionOrg(orgId(), {
      name: 'Field Barn Horse Rescue',
      timeZone: 'America/New_York',
      seedShiftTypes: true,
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await dataDir.wipeOrg(orgId(), { keepOrg: true })
  })

  afterAll(async () => {
    await dataDir.cleanup()
  })

  async function seedVolunteer(name: string, email: string): Promise<string> {
    const id = uuidv7()
    await forOrg(orgId()).run((db) => db.insert(volunteers).values({ id, name, email }))
    return id
  }

  async function scopeHolder(scope: DomainScope) {
    const id = await seedVolunteer(
      `Holder of ${scope}`,
      `${scope}-${newIdempotencyKey()}@barn.test`,
    )
    return apiAs(id, [scope])
  }

  async function reader() {
    const id = await seedVolunteer('Reader Volunteer', `reader-${newIdempotencyKey()}@barn.test`)
    return apiAs(id, [])
  }

  async function today(api: ReturnType<typeof apiAs>): Promise<string> {
    return ((await get(api, '/day')).body as { day: string }).day
  }

  /**
   * An expiry comfortably ahead of the organisation's own today, for the tests
   * that are about something other than expiry.
   *
   * Derived rather than written down: a hardcoded date is a test that passes
   * until the day it silently becomes a test of the expiry rule instead, which
   * is exactly what `2026-08-20` did here on the 22nd.
   */
  async function stillPosted(api: ReturnType<typeof apiAs>): Promise<string> {
    const { day, timeZone } = (await get(api, '/day')).body as { day: string; timeZone: string }
    return addDays(dayString(day), 30, timeZone)
  }

  describe('Announcements', () => {
    it('is posted by any single Domain Scope, and carries text, author and expiry', async () => {
      // The Treasurer's scope guards nothing else in v1 (ADR 0018) — the
      // sharpest case that `holds-any-scope` exists to reach.
      const treasurer = await scopeHolder('financial')
      const day = await today(treasurer)

      const posted = await post(treasurer, '/announcements', {
        text: 'The board meeting moved to the 12th.',
        expiresOn: day,
      })
      expect(posted.status).toBe(201)

      const listed = await get(await reader(), '/announcements')
      expect(listed.body.announcements).toEqual([
        expect.objectContaining({
          text: 'The board meeting moved to the 12th.',
          expiresOn: day,
          authoredByName: 'Holder of financial',
          lastEditedBy: null,
        }),
      ])
    })

    it('refuses a signed-in Volunteer holding no Domain Scope', async () => {
      const asking = await reader()
      const posted = await post(asking, '/announcements', {
        text: 'The hay comes Thursday.',
        expiresOn: await stillPosted(asking),
      })
      expect(posted.status).toBe(403)
    })

    it('writes no audit entry, ever, because a Scope holder reads it off the row', async () => {
      const holder = await scopeHolder('roster')
      const posted = await post(holder, '/announcements', {
        text: 'The vet is here Tuesday.',
        expiresOn: await stillPosted(holder),
      })
      const announcementId = posted.body.announcementId as string

      const audited = await forOrg(orgId()).run((db) =>
        db.select().from(auditEntries).where(eq(auditEntries.entityId, announcementId)),
      )
      expect(audited).toHaveLength(0)
    })

    it('is edited in place by a Domain Scope holder other than the author, keeping who last touched it', async () => {
      const author = await scopeHolder('horse_care')
      const posted = await post(author, '/announcements', {
        text: 'The water in the tack room is off until Saturday.',
        expiresOn: await stillPosted(author),
      })
      const announcementId = posted.body.announcementId as string

      const editor = await scopeHolder('roster')
      const edited = await post(editor, '/announcements/edit', {
        announcementId,
        text: 'The water in the tack room is back on.',
      })
      expect(edited.status).toBe(204)

      const listed = await get(await reader(), '/announcements')
      expect(listed.body.announcements).toEqual([
        expect.objectContaining({
          text: 'The water in the tack room is back on.',
          lastEditedByName: 'Holder of roster',
        }),
      ])
    })

    it('leaves an expired Announcement off the read without deleting the row', async () => {
      const holder = await scopeHolder('roster')
      const posted = await post(holder, '/announcements', {
        text: 'Long gone.',
        expiresOn: '2020-01-01',
      })
      const announcementId = posted.body.announcementId as string

      const listed = await get(await reader(), '/announcements')
      expect(listed.body.announcements).toEqual([])

      const stillThere = await forOrg(orgId()).run((db) =>
        db
          .select({ id: announcements.id })
          .from(announcements)
          .where(eq(announcements.id, announcementId)),
      )
      expect(stillThere).toHaveLength(1)
    })

    it('refuses a subject by construction — there is no field for one to name', async () => {
      const holder = await scopeHolder('roster')
      const posted = await post(holder, '/announcements', {
        text: 'Storm goes to the clinic on Tuesday.',
        expiresOn: await stillPosted(holder),
        // A caller trying to smuggle a subject through finds no such field —
        // the extra key is simply not part of what the contract accepts, and
        // the write still succeeds without it landing anywhere.
        horseId: '00000000-0000-0000-0000-000000000001',
      })
      expect(posted.status).toBe(201)

      const listed = await get(await reader(), '/announcements')
      const announcements = listed.body.announcements as Record<string, unknown>[]
      expect(announcements[0]).not.toHaveProperty('horseId')
    })

    it('declares neverQueued, because the app is the medium and not the ledger (ADR 0018)', () => {
      expect(contract.writes['/announcements'].neverQueued).toBe(true)
      expect(contract.writes['/announcements/edit'].neverQueued).toBe(true)
    })
  })

  describe('Contacts', () => {
    it('is posted under roster, with an audit entry, and read by everyone', async () => {
      const roster = await scopeHolder('roster')
      const posted = await post(roster, '/contacts', {
        name: 'Wolf Creek Equine Clinic',
        number: '555-0100',
        hours: '9am–5pm M–F',
        purpose: 'Vet office',
      })
      expect(posted.status).toBe(201)
      const contactId = posted.body.contactId as string

      const audited = await forOrg(orgId()).run((db) =>
        db
          .select({
            entity: auditEntries.entity,
            entityId: auditEntries.entityId,
            after: auditEntries.after,
          })
          .from(auditEntries)
          .where(and(eq(auditEntries.entity, 'contact'), eq(auditEntries.entityId, contactId))),
      )
      expect(audited).toHaveLength(1)

      const listed = await get(await reader(), '/contacts')
      expect(listed.body.contacts).toEqual([
        expect.objectContaining({ name: 'Wolf Creek Equine Clinic', purpose: 'Vet office' }),
      ])
    })

    it('refuses to post a Contact without roster', async () => {
      const posted = await post(await scopeHolder('horse_care'), '/contacts', {
        name: 'Terry H.',
        number: '555-0101',
        purpose: 'Maintenance',
      })
      expect(posted.status).toBe(403)
    })

    it('edits a Contact in place, auditing only the changed fields', async () => {
      const roster = await scopeHolder('roster')
      const posted = await post(roster, '/contacts', {
        name: 'Dana H.',
        number: '555-0102',
        purpose: 'Barn supplies',
      })
      const contactId = posted.body.contactId as string

      const edited = await post(roster, '/contacts/edit', {
        contactId,
        number: '555-0199',
        reason: 'new cell',
      })
      expect(edited.status).toBe(204)

      const listed = await get(await reader(), '/contacts')
      expect(listed.body.contacts).toEqual([
        expect.objectContaining({ name: 'Dana H.', number: '555-0199' }),
      ])
    })

    it('pins one Contact as the Boss, and pinning a second unpins the first (#141)', async () => {
      const roster = await scopeHolder('roster')
      const first = (
        await post(roster, '/contacts', { name: 'Mike', number: '555-0110', purpose: 'The Boss' })
      ).body.contactId as string
      const second = (
        await post(roster, '/contacts', { name: 'Jo', number: '555-0111', purpose: 'Foreman' })
      ).body.contactId as string

      expect((await post(roster, '/contacts/pin', { contactId: first, pinned: true })).status).toBe(
        204,
      )
      expect(
        (await post(roster, '/contacts/pin', { contactId: second, pinned: true })).status,
      ).toBe(204)

      const listed = (await get(await reader(), '/contacts')).body.contacts as {
        name: string
        pinned: boolean
      }[]
      expect(listed.map(({ name, pinned }) => [name, pinned])).toEqual([
        ['Jo', true],
        ['Mike', false],
      ])
      const audited = await forOrg(orgId()).run((db) =>
        db
          .select({
            entityId: auditEntries.entityId,
            before: auditEntries.before,
            after: auditEntries.after,
          })
          .from(auditEntries)
          .where(and(eq(auditEntries.entity, 'contact'), eq(auditEntries.field, 'pinned')))
          .orderBy(asc(auditEntries.id)),
      )
      expect(audited.map((row) => [row.entityId, row.before, row.after])).toEqual(
        expect.arrayContaining([
          [first, 'false', 'true'],
          [first, 'true', 'false'],
          [second, 'false', 'true'],
        ]),
      )
      expect(audited).toHaveLength(3)
    })

    it('refuses to pin without roster', async () => {
      const roster = await scopeHolder('roster')
      const contactId = (
        await post(roster, '/contacts', { name: 'Mike', number: '555-0110', purpose: 'The Boss' })
      ).body.contactId as string

      const pinned = await post(await scopeHolder('horse_care'), '/contacts/pin', {
        contactId,
        pinned: true,
      })

      expect(pinned.status).toBe(403)
    })

    it('carries no field an Escalation could resolve to — the read is flat', async () => {
      const roster = await scopeHolder('roster')
      await post(roster, '/contacts', {
        name: 'Property owner',
        number: '555-0103',
        purpose: 'Emergency',
      })

      const listed = await get(await reader(), '/contacts')
      const contact = (listed.body.contacts as Record<string, unknown>[])[0]
      expect(Object.keys(contact ?? {}).sort()).toEqual(
        // `pinned` says whose buttons sit on the Work Surface (#141), and points
        // at nothing either.
        ['id', 'name', 'number', 'hours', 'purpose', 'pinned'].sort(),
      )
    })

    it('adds and edits a standing rule under roster', async () => {
      const roster = await scopeHolder('roster')
      const added = await post(roster, '/standing-rules', { text: 'No scissors in fields.' })
      expect(added.status).toBe(201)
      const standingRuleId = added.body.standingRuleId as string

      const edited = await post(roster, '/standing-rules/edit', {
        standingRuleId,
        text: 'Take turns wide.',
      })
      expect(edited.status).toBe(204)

      const listed = await get(await reader(), '/contacts')
      expect(listed.body.standingRules).toEqual([
        expect.objectContaining({ text: 'Take turns wide.' }),
      ])
    })
  })

  describe('the tenancy guarantee', () => {
    it('fails closed when another organisation database is not provisioned', async () => {
      const unprovisioned = '00000000-0000-0000-0000-0000000000f0' as OrgId
      await expect(
        forOrg(unprovisioned).run((db) => db.select().from(announcements)),
      ).rejects.toBeInstanceOf(OrgDatabaseNotProvisionedError)
    })

    it('sees no Announcement of another organisation', async () => {
      const elsewhere = '00000000-0000-0000-0000-0000000000ef' as OrgId
      await dataDir.provisionOrg(elsewhere, {
        name: 'Somebody Else',
        timeZone: 'America/Chicago',
        seedShiftTypes: true,
      })
      try {
        const ghostId = uuidv7()
        await forOrg(elsewhere).run(async (db) => {
          await db.insert(volunteers).values({
            id: ghostId,
            name: 'Ghost',
            email: 'ghost@barn.test',
          })
          await db.insert(announcements).values({
            id: uuidv7(),
            text: 'Not ours',
            expiresOn: '2030-01-01',
            authoredBy: ghostId,
          })
        })

        const listed = await get(await reader(), '/announcements')
        const texts = (listed.body.announcements as Record<string, unknown>[]).map(
          (announcement) => announcement.text,
        )
        expect(texts).not.toContain('Not ours')
      } finally {
        await dataDir.wipeOrg(elsewhere)
      }
    })
  })
})
