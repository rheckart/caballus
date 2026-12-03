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
  ],
  setupSteps: [
    {
      id: 'horses',
      title: 'Add horses',
      description: 'Create horse profiles and initial space assignments.',
      to: '/admin/horses',
      order: 20,
    },
  ],
}
