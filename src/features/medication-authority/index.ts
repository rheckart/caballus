/**
 * Medication Authority Feature module (ADR 0031, ADR 0033):
 * Requires horse_records and gates medication ticks, staffing gaps,
 * Acting Lead tie-breaking, and bulk medication authority actions.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'

export const medicationAuthorityFeature: FeatureModule = {
  id: 'medication_authority',
  settings: ['medication_authority'],
  needs: ['horse_records'],
  capabilities: [{ id: 'medication_authority' }],
  volunteerBulkActions: [{ id: 'medication_on' }, { id: 'medication_off' }],
  staffingGapContributors: [
    {
      gap: 'no_medication_authority',
      evaluate: (shift, present) =>
        shift.needsMedication && !present.some((member) => member.medicationAuthority),
    },
  ],
  actingLeadPolicy: {
    rank: (left, right) => {
      if (left.medicationAuthority === right.medicationAuthority) return 0
      return left.medicationAuthority ? -1 : 1
    },
  },
  tickGuards: [
    {
      id: 'medication_authority',
      check: ({ requiresMedicationAuthority, actorHasMedicationAuthority }) =>
        requiresMedicationAuthority && !actorHasMedicationAuthority
          ? 'medication_authority_required'
          : null,
    },
  ],
  slots: [
    {
      slot: 'volunteer_table_columns',
      order: 20,
      render: () =>
        html`<span class="text-sm text-muted-foreground" data-feature="medication_authority">
          Medication Authority column
        </span>`,
    },
    {
      slot: 'shift_checklist_badges',
      order: 10,
      render: () =>
        html`<span class="text-xs text-muted-foreground" data-feature="medication_authority">
          Medication items require Medication Authority
        </span>`,
    },
  ],
}
