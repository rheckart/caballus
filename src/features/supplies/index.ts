/**
 * Supplies Feature module (ADR 0031, ADR 0033):
 * Days-of-Supply forecasting, Reorders, and shared `/admin/products` catalogue access.
 */
import type { FeatureModule } from '../../core/modules/types'

export const suppliesFeature: FeatureModule = {
  id: 'supplies',
  settings: ['supplies'],
  needs: [],
  capabilities: [{ id: 'supplies' }],
  nav: [
    { to: '/supplies', label: 'Supplies', group: 'general', scopes: [] },
    {
      to: '/admin/products',
      label: 'Products',
      group: 'admin',
      scopes: ['horse_care', 'supplies'],
    },
  ],
  mobileTabs: [{ to: '/supplies', label: 'Supplies' }],
  setupSteps: [
    {
      id: 'supplies',
      title: 'Add products for supplies tracking',
      description: 'Set reorder thresholds and days-of-supply items.',
      to: '/admin/products',
      order: 50,
    },
  ],
}
