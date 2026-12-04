/**
 * Horse Records Feature module (ADR 0031, ADR 0033):
 * Horses directory & profiles, Feed Schedules, Measurements, Alerts,
 * `/admin/horses`, `/admin/products`, per-horse Thresholds, `horse` Tasks,
 * and the Whiteboard Read `grid` panel.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'

export const horseRecordsFeature: FeatureModule = {
  id: 'horse_records',
  settings: ['horse_records'],
  needs: [],
  capabilities: [{ id: 'horse_records' }, { id: 'per_horse_thresholds' }],
  nav: [
    { to: '/horses', label: 'Horses', group: 'general', scopes: [] },
    { to: '/admin/horses', label: 'Horses', group: 'admin', scopes: ['horse_care'] },
    {
      to: '/admin/products',
      label: 'Products',
      group: 'admin',
      scopes: ['horse_care', 'supplies'],
    },
  ],
  mobileTabs: [{ to: '/horses', label: 'Horses' }],
  taskSubjects: ['horse'],
  whiteboardPanels: ['grid'],
  materializationContributors: [
    {
      id: 'horse_records',
      includesHorses: true,
      includesFeedSchedules: true,
    },
  ],
  slots: [
    {
      slot: 'threshold_sections',
      order: 10,
      render: () => html`
        <section class="mb-4 rounded-lg border border-border p-4" data-feature="horse_records">
          <h2 class="mt-0 text-base font-semibold">Per-horse thresholds and decisions owed</h2>
        </section>
      `,
    },
    {
      slot: 'task_subject_options',
      order: 10,
      render: () =>
        html`<span class="text-xs text-muted-foreground" data-feature="horse_records">
          Includes per-horse tasks
        </span>`,
    },
    {
      slot: 'whiteboard_panel_options',
      order: 10,
      render: () =>
        html`<span class="text-xs text-muted-foreground" data-feature="horse_records">
          Includes horse grid panel
        </span>`,
    },
    {
      slot: 'setup_wizard_steps',
      order: 10,
      render: () =>
        html`<div class="text-sm text-muted-foreground" data-feature="horse_records">
          Whiteboard Read includes the horse feed grid panel alongside hay, contacts, and standing
          rules.
        </div>`,
    },
  ],
  setupSteps: [
    {
      id: 'products',
      stage: 'basics',
      title: 'Catalogue Products',
      description: 'Add the feeds, supplements, medications, and topicals your Organisation uses.',
      owner: 'horse_records',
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
      id: 'horses_and_feed',
      stage: 'basics',
      title: 'Add Horses & Feed Schedules',
      description: 'Create horse profiles, assign Spaces, and publish initial Feed Schedules.',
      owner: 'horse_records',
      requiredScopes: ['horse_care'],
      dependsOn: [
        { stepId: 'spaces', reason: 'Add at least one Space first' },
        { stepId: 'products', reason: 'Catalogue a Product first' },
      ],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/horses',
      order: 170,
      evaluate: (snapshot) => {
        const completed =
          snapshot.activeHorseCount >= 1 && snapshot.horsesWithFeedScheduleCount >= 1
        let summary: string
        if (snapshot.activeHorseCount === 0) {
          summary = 'No horses added yet'
        } else if (snapshot.horsesWithFeedScheduleCount === 0) {
          summary = `${snapshot.activeHorseCount} horse${snapshot.activeHorseCount === 1 ? '' : 's'}, no Feed Schedules yet`
        } else {
          summary = `${snapshot.activeHorseCount} horse${snapshot.activeHorseCount === 1 ? '' : 's'} · ${snapshot.horsesWithFeedScheduleCount} with Feed Schedules`
        }
        return { completed, summary }
      },
    },
  ],
}
