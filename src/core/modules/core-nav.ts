/**
 * Core navigation destinations and mobile tabs — strictly the surfaces that
 * exist in a bare Chore / Farm Organisation with every Feature switched off
 * (ADR 0031, ADR 0033).
 *
 * Notice `/admin/products` is NOT in Core: Products only exist to serve Horse
 * Records or Supplies, so those two Features contribute it via `CoreModuleHost`.
 */
import type { DomainScope } from '../../shared/domain-scopes'
import type { NavigationGroup } from '../../shared/navigation'

export interface CoreNavDestination {
  readonly to: string
  readonly label: string
  readonly group: NavigationGroup
  readonly scopes: readonly DomainScope[]
}

export const CORE_NAV_DESTINATIONS: readonly CoreNavDestination[] = [
  { to: '/', label: 'Home', group: 'general', scopes: [] },
  { to: '/shifts', label: 'Shifts', group: 'general', scopes: [] },
  { to: '/contacts', label: 'Contacts', group: 'general', scopes: [] },
  { to: '/escalations', label: 'Escalations', group: 'general', scopes: [] },
  { to: '/history', label: 'History', group: 'general', scopes: [] },

  {
    to: '/setup',
    label: 'Organisation Setup',
    group: 'admin',
    scopes: ['grants', 'roster', 'horse_care'],
  },
  { to: '/admin/volunteers', label: 'Volunteers', group: 'admin', scopes: ['roster'] },
  { to: '/admin/spaces', label: 'Spaces', group: 'admin', scopes: ['horse_care'] },
  { to: '/admin/shift-patterns', label: 'Shift patterns', group: 'admin', scopes: ['roster'] },
  { to: '/admin/shift-types', label: 'Shift types', group: 'admin', scopes: ['roster'] },
  { to: '/admin/tasks', label: 'Tasks', group: 'admin', scopes: ['horse_care'] },
  { to: '/admin/contacts', label: 'Contacts', group: 'admin', scopes: ['roster'] },
  {
    to: '/admin/whiteboard-read',
    label: 'Read the whiteboard',
    group: 'admin',
    scopes: ['horse_care', 'roster'],
  },
  { to: '/admin/audit', label: 'Audit log', group: 'admin', scopes: ['roster'] },
  { to: '/admin/settings', label: 'Settings', group: 'admin', scopes: ['grants'] },
]

export const DESTINATION_ORDER: readonly string[] = [
  '/',
  '/shifts',
  '/horses',
  '/board',
  '/supplies',
  '/contacts',
  '/attendance',
  '/escalations',
  '/history',
  '/setup',
  '/admin/volunteers',
  '/admin/horses',
  '/admin/spaces',
  '/admin/products',
  '/admin/shift-patterns',
  '/admin/shift-types',
  '/admin/tasks',
  '/admin/thresholds',
  '/admin/attendance',
  '/admin/release-versions',
  '/admin/contacts',
  '/admin/whiteboard-read',
  '/admin/audit',
  '/admin/settings',
]

export interface CoreMobileTab {
  readonly to: string
  readonly label: string
}

export const CORE_MOBILE_TABS: readonly CoreMobileTab[] = [
  { to: '/', label: 'Home' },
  { to: '/shifts', label: 'Shifts' },
  { to: '/contacts', label: 'Contacts' },
]

export const MOBILE_TAB_ORDER: readonly string[] = [
  '/',
  '/shifts',
  '/horses',
  '/supplies',
  '/contacts',
]
