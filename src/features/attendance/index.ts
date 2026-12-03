/**
 * Attendance Feature module (ADR 0031, ADR 0033):
 * Sign-in/sign-out ledger, hours report, open-attendance close blocker,
 * and attendance-anchored Observations.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'

export const attendanceFeature: FeatureModule = {
  id: 'attendance',
  settings: ['attendance'],
  needs: [],
  capabilities: [{ id: 'attendance' }],
  nav: [
    { to: '/attendance', label: 'Attendance', group: 'general', scopes: ['roster'] },
    { to: '/admin/attendance', label: 'Hours', group: 'admin', scopes: ['roster'] },
  ],
  closeBlockerContributors: [
    {
      kind: 'open_attendance',
      evaluate: (counts) => counts.openAttendanceCount,
    },
  ],
  observationAttachmentPolicy: {
    mode: 'attendance',
  },
  slots: [
    {
      slot: 'shift_close_blockers',
      order: 10,
      render: ({ data }) => {
        const count = typeof data.openAttendanceCount === 'number' ? data.openAttendanceCount : 0
        if (count <= 0) return html``
        return html`<div class="text-sm text-destructive" data-feature="attendance">
          Open attendance entries remaining: ${count}
        </div>`
      },
    },
  ],
}
