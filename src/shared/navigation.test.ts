/**
 * The two things a hand-declared navigation can get wrong, asserted.
 *
 * The first is a screen added without an entry, which ADR 0026 says must fail
 * the build rather than appear for everybody — so the table below is read off
 * the filesystem rather than written out a second time. A route file is a
 * Destination unless it is one of the five kinds that cannot be one, and each
 * exclusion is named.
 *
 * The second is `navigationFor` offering something it should not, or hiding a
 * group instead of emptying it.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { ACCOUNT_DESTINATION, DESTINATIONS, SETUP_DESTINATION, navigationFor } from './navigation'
import { DOMAIN_SCOPES } from './domain-scopes'
import { FARM_SHAPE, RESCUE_SHAPE } from './settings'

const ROUTES = 'src/routes'

/**
 * Every route file in the application, as the path the router serves it at.
 *
 * Five kinds are dropped, and none of them is a Destination:
 *
 * - **`__root` and `api.$`** are not screens at all — the shell itself, and
 *   the catch-all that hands `/api/v1` to Hono.
 * - **Anything with a `$` segment** is a detail screen — `/horses/$horseId`,
 *   `/shifts/$shiftId` — reached *from* a Destination and never listed as one.
 * - **`/login`** is the screen you reach by not being signed in, and the shell
 *   stays off it (ADR 0022's other half).
 * - **`/privacy` and `/terms`** are the public legal pages a carrier's vetting
 *   reviewer reads with no session (#80, ADR 0028). They are routes only
 *   because a 10DLC campaign form takes a URL and a section of `/` is not one;
 *   offering a privacy policy in a volunteer's sidebar is the marketing-page
 *   failure `landing.tsx` is in `src/components/` to avoid. They are reached
 *   from the public page's own footer, and the shell stays off them.
 * - **`.test.tsx`** is a test beside the screen it tests.
 */
function screensOnDisk(directory = ROUTES, prefix = ''): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return screensOnDisk(join(directory, entry.name), `${prefix}/${entry.name}`)
    }
    const name = entry.name.replace(/\.tsx?$/, '')
    if (name.includes('.test')) return []
    if (name === '__root' || name === 'api.$') return []

    const path = name === 'index' ? prefix || '/' : `${prefix}/${name.replaceAll('.', '/')}`
    if (path.includes('$')) return []
    if (path === '/login' || path === '/privacy' || path === '/terms') return []
    return [path]
  })
}

it('offers every screen the shell can render, and invents none', () => {
  const declared = [
    ...DESTINATIONS.map((destination) => destination.to),
    // In neither group — the account footer's own — and still declared, which
    // is what keeps this claim about *every* screen rather than most of them.
    ACCOUNT_DESTINATION.to,
  ]

  expect([...declared].sort()).toEqual([...screensOnDisk()].sort())
})

it('names a Domain Scope this build knows, or none at all', () => {
  for (const destination of DESTINATIONS) {
    for (const scope of destination.scopes) {
      expect(DOMAIN_SCOPES).toContain(scope)
    }
  }
})

describe('what a person is offered', () => {
  it('offers a Volunteer holding nothing General alone, with no Admin heading', () => {
    const offered = navigationFor([], RESCUE_SHAPE)

    expect(offered.map((group) => group.group)).toEqual(['general'])
    // The one General Destination behind a Scope goes with it (#43 put the
    // Attendance ledger behind `roster`), and the rest stay.
    expect(offered[0]?.destinations.map((destination) => destination.to)).toEqual([
      '/',
      '/shifts',
      '/horses',
      '/board',
      '/supplies',
      '/contacts',
      '/escalations',
      '/history',
    ])
  })

  it('offers a President everything', () => {
    const offered = navigationFor(DOMAIN_SCOPES, RESCUE_SHAPE)

    expect(offered.map((group) => group.group)).toEqual(['general', 'admin'])
    expect(offered.flatMap((group) => group.destinations)).toEqual(DESTINATIONS)
  })

  it('offers a Coordinator the roster desk and not the horse desk', () => {
    const admin = navigationFor(['roster'], RESCUE_SHAPE).find((group) => group.group === 'admin')

    expect(admin?.destinations.map((destination) => destination.to)).toEqual([
      '/setup',
      '/admin/volunteers',
      '/admin/shift-patterns',
      '/admin/shift-types',
      '/admin/attendance',
      '/admin/release-versions',
      '/admin/contacts',
      '/admin/whiteboard-read',
      '/admin/audit',
    ])
  })

  it('declares SETUP_DESTINATION for setup-capable Officers only (ADR 0026, ADR 0034)', () => {
    expect(SETUP_DESTINATION).toEqual({
      to: '/setup',
      label: 'Organisation Setup',
      group: 'admin',
      feature: null,
      scopes: ['grants', 'roster', 'horse_care'],
    })
    expect(SETUP_DESTINATION.label).not.toMatch(/orientation|onboarding/i)
  })

  it('offers a two-Scope Destination to a holder of either', () => {
    const products = (held: 'horse_care' | 'supplies') =>
      navigationFor([held], RESCUE_SHAPE)
        .flatMap((group) => group.destinations)
        .some((destination) => destination.to === '/admin/products')

    expect(products('horse_care')).toBe(true)
    expect(products('supplies')).toBe(true)
  })

  it('hides every Destination of a Feature the Organisation does not use', () => {
    const offered = navigationFor(DOMAIN_SCOPES, FARM_SHAPE).flatMap((group) => group.destinations)

    const hidden = DESTINATIONS.filter((destination) => !offered.includes(destination)).map(
      (destination) => destination.to,
    )
    expect(hidden).toEqual([
      '/horses',
      '/board',
      '/supplies',
      '/attendance',
      '/admin/horses',
      '/admin/products',
      '/admin/thresholds',
      '/admin/attendance',
      '/admin/release-versions',
    ])
  })

  it('offers /admin/products whenever horse_records OR supplies is on, and hides it when both are off', () => {
    const hasProducts = (settings: typeof RESCUE_SHAPE) =>
      navigationFor(DOMAIN_SCOPES, settings)
        .flatMap((group) => group.destinations)
        .some((destination) => destination.to === '/admin/products')

    expect(hasProducts({ ...FARM_SHAPE, horse_records: true })).toBe(true)
    expect(hasProducts({ ...FARM_SHAPE, supplies: true })).toBe(true)
    expect(hasProducts({ ...FARM_SHAPE })).toBe(false)
  })

  it('offers the supplies desk to a holder of `supplies` and nothing else of the desk', () => {
    const admin = navigationFor(['supplies'], RESCUE_SHAPE).find((group) => group.group === 'admin')

    expect(admin?.destinations.map((destination) => destination.to)).toEqual(['/admin/products'])
  })
})
