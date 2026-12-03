/**
 * Weather Feature module (ADR 0031, ADR 0033):
 * Daily forecasts, condition evaluation during materialization, and `/admin/thresholds`.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'

export const weatherFeature: FeatureModule = {
  id: 'weather',
  settings: ['weather'],
  needs: [],
  capabilities: [{ id: 'weather_conditions' }],
  nav: [{ to: '/admin/thresholds', label: 'Thresholds', group: 'admin', scopes: ['horse_care'] }],
  conditionEvaluator: {
    id: 'weather',
    evaluateWeatherConditions: true,
  },
  slots: [
    {
      slot: 'home_warnings',
      order: 20,
      render: () =>
        html`<div class="text-sm text-muted-foreground" data-feature="weather">
          Weather conditions are evaluated against daily readings.
        </div>`,
    },
  ],
  setupSteps: [
    {
      id: 'weather',
      title: 'Set weather thresholds',
      description: 'Configure temperature thresholds for weather-gated tasks.',
      to: '/admin/thresholds',
      order: 40,
    },
  ],
}
