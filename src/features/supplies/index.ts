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
      id: 'products',
      stage: 'basics',
      title: 'Catalogue Products',
      description: 'Add the feeds, supplements, medications, and topicals your Organisation uses.',
      owner: 'supplies',
      requiredScopes: ['horse_care', 'supplies'],
      dependsOn: [],
      skippable: false,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/products',
      order: 160,
      evaluate: (snapshot) => ({
        completed: snapshot.activeProductCount >= 1,
        summary:
          snapshot.activeProductCount >= 1
            ? `${snapshot.activeProductCount} active Product${snapshot.activeProductCount === 1 ? '' : 's'}`
            : 'No Products catalogued yet',
      }),
    },
    {
      id: 'starting_supplies',
      stage: 'basics',
      title: 'Record starting Days-of-Supply readings',
      description:
        'Record initial Days of Supply counts so low-stock warnings and Reorders work from day one.',
      owner: 'supplies',
      requiredScopes: ['supplies'],
      dependsOn: [{ stepId: 'products', reason: 'Catalogue a Product first' }],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/supplies',
      order: 190,
      evaluate: (snapshot) => ({
        completed: snapshot.suppliesReadingCount >= 1,
        summary:
          snapshot.suppliesReadingCount >= 1
            ? `${snapshot.suppliesReadingCount} reading${snapshot.suppliesReadingCount === 1 ? '' : 's'} recorded`
            : 'No Days-of-Supply readings yet',
      }),
    },
  ],
}
