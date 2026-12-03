/**
 * An Organisation's Settings, through the API application's own fetch entry
 * (ADR 0031, #127): switched under `grants` with a reason the audit entry
 * carries, refused while a Feature that needs one is in use, and a write to a
 * Feature switched off refused in words while its reads still answer.
 *
 * Skipped, loudly, on a machine with no database.
 */
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { closeDb } from '../../db/for-org'
import { postgresIdempotency } from '../../db/idempotency'
import { API_BASE, newIdempotencyKey } from '../../shared/api-client'
import type { DomainScope } from '../../shared/domain-scopes'
import { RESCUE_SHAPE } from '../../shared/settings'
import { anonymousContext } from '../request-context'
import { buildApi } from './app'
import { servingRescue } from '../../test/rescue'
import { seedRescueShiftTypes } from '../../test/shift-types'

const applicationUrl = process.env.DATABASE_URL ?? ''
const ownerUrl = process.env.ADMIN_DATABASE_URL ?? ''
const reachable = applicationUrl !== '' && ownerUrl !== ''

const CHORE_FARM = '00000000-0000-0000-0000-000000000127'

describe.skipIf(!reachable)("An Organisation's Settings, through the API", () => {
  const owner = postgres(ownerUrl, { max: 1 })

  function apiAs(volunteerId: string, scopes: readonly DomainScope[]) {
    return buildApi({
      idempotency: postgresIdempotency(),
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
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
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
    const text = await response.text()
    return {
      status: response.status,
      body: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
    }
  }

  beforeAll(async () => {
    servingRescue(CHORE_FARM)
    await wipe()
    await owner`
      insert into orgs (id, name, time_zone)
      values (${CHORE_FARM}, 'Chore Farm', 'America/New_York')
    `
    await seedRescueShiftTypes(owner, CHORE_FARM)
  })

  afterEach(async () => {
    await wipe({ keepOrg: true })
    await owner`
      update orgs set orientation_required = true, release_required = true,
        consent_required = true, uses_medication_authority = true, uses_leads = true,
        uses_weather = true, uses_supplies = true, uses_board = true,
        uses_attendance = true, uses_horse_records = true, uses_urgent_sms = true
      where id = ${CHORE_FARM}
    `
  })

  afterAll(async () => {
    await wipe()
    await owner.end()
    await closeDb()
  })

  async function wipe({ keepOrg = false }: { keepOrg?: boolean } = {}): Promise<void> {
    await owner`delete from audit_entries where org_id = ${CHORE_FARM}`
    await owner`delete from days_of_supply_readings where org_id = ${CHORE_FARM}`
    await owner`delete from products where org_id = ${CHORE_FARM}`
    await owner`delete from idempotency_keys where org_id = ${CHORE_FARM}`
    await owner`delete from volunteers where org_id = ${CHORE_FARM}`
    if (!keepOrg) {
      await owner`delete from shift_types where org_id = ${CHORE_FARM}`
      await owner`delete from orgs where id = ${CHORE_FARM}`
    }
  }

  async function someone(scopes: readonly DomainScope[]) {
    const [row] = await owner`
      insert into volunteers (id, org_id, name, email)
      values (gen_random_uuid(), ${CHORE_FARM}, 'Mike', ${`mike-${newIdempotencyKey()}@farm.test`})
      returning id
    `
    return { id: String(row?.id), api: apiAs(String(row?.id), scopes) }
  }

  it('starts with every Setting on, which is how an existing Organisation behaves', async () => {
    const { api } = await someone([])

    const me = await get(api, '/me')

    expect(me.status).toBe(200)
    expect(me.body.settings).toEqual(RESCUE_SHAPE)
  })

  it('switches a Feature off under grants, with the actor and the reason on the audit entry', async () => {
    const owner_ = await someone(['grants'])

    const switched = await post(owner_.api, '/organisation/settings', {
      setting: 'supplies',
      on: false,
      reason: 'The farm does not count its feed.',
    })

    expect(switched.status).toBe(200)
    expect((switched.body.settings as Record<string, boolean>).supplies).toBe(false)
    const entries = await owner`
      select actor_volunteer_id, entity, field, before, after, reason from audit_entries
      where org_id = ${CHORE_FARM}
    `
    expect(entries).toEqual([
      {
        actor_volunteer_id: owner_.id,
        entity: 'organisation',
        field: 'supplies',
        before: 'on',
        after: 'off',
        reason: 'The farm does not count its feed.',
      },
    ])
    expect(((await get(owner_.api, '/me')).body.settings as Record<string, boolean>).supplies).toBe(
      false,
    )
  })

  it('is refused without grants', async () => {
    const { api } = await someone(['roster', 'supplies'])

    const refused = await post(api, '/organisation/settings', {
      setting: 'supplies',
      on: false,
      reason: 'Because.',
    })

    expect(refused.status).toBe(403)
  })

  it('needs a reason in words, not whitespace', async () => {
    const { api } = await someone(['grants'])

    const refused = await post(api, '/organisation/settings', {
      setting: 'weather',
      on: false,
      reason: '   ',
    })

    expect(refused).toEqual({ status: 400, body: { error: 'reason_required' } })
  })

  it('refuses a write to a Feature switched off in words, and its reads still answer', async () => {
    const officer = await someone(['grants', 'supplies'])
    const [product] = await owner`
      insert into products (id, org_id, name, kind, prescription)
      values (gen_random_uuid(), ${CHORE_FARM}, 'Timothy hay', 'feed', false)
      returning id
    `
    await post(officer.api, '/organisation/settings', {
      setting: 'supplies',
      on: false,
      reason: 'Nobody counts.',
    })

    const refused = await post(officer.api, '/supplies/readings', {
      productId: String(product?.id),
      daysRemaining: 10,
      countedOn: '2026-11-21',
    })

    expect(refused.status).toBe(403)
    expect(refused.body).toEqual({
      error: 'feature_not_used',
      feature: 'supplies',
      message: 'This organisation does not use Supplies.',
    })
    expect((await get(officer.api, '/supplies')).status).toBe(200)
    // Products stay: a Feed Schedule names them whether or not anybody counts.
    const edited = await post(officer.api, '/products/edit', {
      productId: String(product?.id),
      name: 'Orchard hay',
    })
    expect(edited.status).toBeLessThan(300)
  })

  it('refuses horse records going off while the Board is on, and names the Board', async () => {
    const { api } = await someone(['grants'])
    await post(api, '/organisation/settings', {
      setting: 'medication_authority',
      on: false,
      reason: 'Anyone may give a dose here.',
    })

    const refused = await post(api, '/organisation/settings', {
      setting: 'horse_records',
      on: false,
      reason: 'No horses.',
    })

    expect(refused).toEqual({ status: 409, body: { error: 'feature_needed', by: ['board'] } })
  })

  it('refuses the Board coming on without horse records, and switches nothing else on', async () => {
    const { api } = await someone(['grants'])
    for (const setting of ['board', 'medication_authority', 'horse_records']) {
      await post(api, '/organisation/settings', { setting, on: false, reason: 'Chores only.' })
    }

    const refused = await post(api, '/organisation/settings', {
      setting: 'board',
      on: true,
      reason: 'A tablet arrived.',
    })

    expect(refused).toEqual({
      status: 409,
      body: { error: 'feature_needs', needs: ['horse_records'] },
    })
    const settings = (await get(api, '/me')).body.settings as Record<string, boolean>
    expect(settings.horse_records).toBe(false)
    expect(settings.board).toBe(false)
  })
})
