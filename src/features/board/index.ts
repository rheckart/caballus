/**
 * Feed Board Feature module (ADR 0031, ADR 0033):
 * Requires horse_records and adds the read-only barn kiosk `/board`.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'

export const boardFeature: FeatureModule = {
  id: 'board',
  settings: ['board'],
  needs: ['horse_records'],
  capabilities: [{ id: 'board' }],
  nav: [{ to: '/board', label: 'Feed board', group: 'general', scopes: [] }],
  slots: [
    {
      slot: 'home_warnings',
      order: 30,
      render: () =>
        html`<div class="text-sm text-muted-foreground" data-feature="board">
          Barn tablet feed board is enabled at <a href="/board">/board</a>.
        </div>`,
    },
  ],
}
