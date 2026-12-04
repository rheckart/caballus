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
      id: 'weather_thresholds',
      stage: 'basics',
      title: 'Place barn & set Condition Thresholds',
      description:
        'Confirm your barn coordinates and configure temperature Thresholds for weather-gated Conditions.',
      owner: 'weather',
      requiredScopes: ['horse_care'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/thresholds',
      order: 180,
      evaluate: (snapshot) => {
        const completed = snapshot.hasBarnCoordinates && snapshot.defaultThresholdCount >= 1
        let summary: string
        if (!snapshot.hasBarnCoordinates && snapshot.defaultThresholdCount === 0) {
          summary = 'Barn coordinates not placed yet and no Thresholds set'
        } else if (!snapshot.hasBarnCoordinates) {
          summary = `${snapshot.defaultThresholdCount} default Threshold${snapshot.defaultThresholdCount === 1 ? '' : 's'} set; barn coordinates still needed via bootstrap`
        } else if (snapshot.defaultThresholdCount === 0) {
          summary = 'Barn coordinates placed; set Condition Thresholds'
        } else {
          summary = `Barn placed · ${snapshot.defaultThresholdCount} default Threshold${snapshot.defaultThresholdCount === 1 ? '' : 's'} set`
        }
        return { completed, summary }
      },
    },
  ],
}
