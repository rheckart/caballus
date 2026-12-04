/**
 * Urgent SMS Feature module (ADR 0028, ADR 0033):
 * Short-shift and Urgent-announcement texts via Twilio, SMS consent/STOP
 * management controls, and bulk `sms_off` withdrawals.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'

export const urgentSmsFeature: FeatureModule = {
  id: 'urgent_sms',
  settings: ['urgent_sms'],
  needs: [],
  capabilities: [{ id: 'urgent_sms' }],
  volunteerBulkActions: [{ id: 'sms_off' }],
  slots: [
    {
      slot: 'volunteer_detail_sections',
      order: 20,
      render: () => html`
        <section class="mt-4 rounded-md border border-border p-3" data-feature="urgent_sms">
          <h3 class="m-0 text-sm font-semibold">Texting consent</h3>
          <p class="m-0 mt-1 text-sm text-muted-foreground">
            Urgent SMS consent and STOP clearance are active for this organisation.
          </p>
        </section>
      `,
    },
  ],
  setupSteps: [
    {
      id: 'urgent_sms_readiness',
      stage: 'basics',
      title: 'Check Urgent SMS sender & consent readiness',
      description:
        'Check whether your per-Organisation Twilio sender is live in RESCUES and Workers hold SMS Consent.',
      owner: 'urgent_sms',
      requiredScopes: ['grants'],
      dependsOn: [],
      skippable: true,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/settings',
      order: 210,
      evaluate: (snapshot) => {
        const completed = snapshot.smsSenderConfigured && snapshot.reachableWorkerCount >= 1
        let summary: string
        if (!snapshot.smsSenderConfigured) {
          summary =
            'Per-Organisation Twilio sender pending 10DLC approval or not configured in RESCUES'
        } else if (snapshot.reachableWorkerCount === 0) {
          summary = 'Twilio sender live in RESCUES · 0 reachable Workers with SMS Consent yet'
        } else {
          summary = `Twilio sender live in RESCUES · ${snapshot.reachableWorkerCount} of ${snapshot.activeWorkerCount} Workers reachable`
        }
        return { completed, summary }
      },
    },
  ],
}
