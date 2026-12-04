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
  setupSteps: [
    {
      id: 'board_tablet',
      stage: 'basics',
      title: 'Enrol barn Board tablet',
      description:
        'Confirm your RESCUES boardToken configuration and open the read-only feed Board on the barn tablet.',
      owner: 'board',
      requiredScopes: ['roster'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/board',
      order: 200,
      enabledWhen: (s) => s.board && s.horse_records,
      evaluate: (snapshot) => ({
        completed: snapshot.boardTokenConfigured,
        blockedReason: snapshot.boardTokenConfigured
          ? null
          : 'Configure boardToken in RESCUES for this Organisation before enrolling a barn tablet',
        summary: snapshot.boardTokenConfigured
          ? 'Board token configured in RESCUES'
          : 'Waiting for boardToken in RESCUES',
      }),
    },
  ],
}
