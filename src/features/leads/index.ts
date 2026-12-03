/**
 * Leads Feature module (ADR 0031, ADR 0033):
 * When active, only Lead / Co-Lead / Acting Lead rows carry Shift Authority
 * and shifts without one report `no_lead`. When off, any rostered worker
 * holds Shift Authority.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'
import { isLeadPosition } from '../../shared/shifts'

export const leadsFeature: FeatureModule = {
  id: 'leads',
  settings: ['leads'],
  needs: [],
  capabilities: [{ id: 'leads' }],
  shiftAuthorityPolicy: (position) => isLeadPosition(position),
  staffingGapContributors: [
    {
      gap: 'no_lead',
      evaluate: (_shift, present) => !present.some((member) => isLeadPosition(member.position)),
    },
  ],
  slots: [
    {
      slot: 'shift_roster_badges',
      order: 10,
      render: () =>
        html`<span class="text-xs text-muted-foreground" data-feature="leads">
          Lead / Co-Lead roles govern Shift Authority
        </span>`,
    },
  ],
}
