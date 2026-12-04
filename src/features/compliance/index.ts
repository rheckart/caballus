/**
 * Compliance Feature module (ADR 0031, ADR 0033):
 * Orientation, signed Release Versions, and minor Parental Consent.
 */
import { html } from '../../core/html/escape'
import type { FeatureModule } from '../../core/modules/types'
import type { VolunteerGates } from '../../shared/rostering'

function hasCurrentRelease(gates: VolunteerGates, isMinor: boolean): boolean {
  return gates.signatures.some((signature) => {
    if (signature.revoked) return false
    if (isMinor !== signature.byParent) return false
    return !gates.obsoletingVersionsFrom.some((validFrom) => signature.versionValidFrom < validFrom)
  })
}

export const complianceFeature: FeatureModule = {
  id: 'compliance',
  settings: ['orientation_required', 'release_required', 'consent_required'],
  needs: [],
  capabilities: [
    { id: 'orientation_required', enabledWhen: (s) => s.orientation_required },
    { id: 'release_required', enabledWhen: (s) => s.release_required },
    { id: 'consent_required', enabledWhen: (s) => s.consent_required },
  ],
  nav: [
    {
      to: '/admin/release-versions',
      label: 'Release versions',
      group: 'admin',
      scopes: ['roster'],
      enabledWhen: (s) => s.release_required,
    },
  ],
  volunteerTabs: [{ id: 'paperwork' }],
  volunteerKpis: [{ id: 'awaiting_orientation', enabledWhen: (s) => s.orientation_required }],
  volunteerBulkActions: [
    { id: 'orientation', enabledWhen: (s) => s.orientation_required },
    { id: 'release', enabledWhen: (s) => s.release_required },
  ],
  rosterGates: [
    {
      gap: 'no_orientation',
      isOpen: ({ gates, orgSettings }) =>
        orgSettings.orientation_required && gates.orientedOn === null,
    },
    {
      gap: 'no_current_release',
      isOpen: ({ gates, isMinor, orgSettings }) =>
        orgSettings.release_required && !hasCurrentRelease(gates, isMinor),
    },
    {
      gap: 'no_date_of_birth',
      isOpen: ({ gates, orgSettings }) =>
        orgSettings.consent_required &&
        !orgSettings.orientation_required &&
        gates.dateOfBirth === null,
    },
    {
      gap: 'no_consent',
      isOpen: ({ gates, isMinor, orgSettings }) =>
        orgSettings.consent_required && isMinor && gates.consentedOn === null,
    },
  ],
  coverGate: {
    enabledWhen: (s) => s.orientation_required,
    check: (person) =>
      person.gaps.includes('no_orientation')
        ? { ok: false, because: 'no_orientation' }
        : { ok: true },
  },
  slots: [
    {
      slot: 'volunteer_table_columns',
      order: 10,
      render: ({ settings }) =>
        html`<span class="text-sm text-muted-foreground" data-feature="compliance">
          Compliance gates active${settings.orientation_required ? ' · Orientation' : ''}
          ${settings.release_required ? ' · Release' : ''}
          ${settings.consent_required ? ' · Minor consent' : ''}
        </span>`,
    },
    {
      slot: 'volunteer_detail_sections',
      order: 10,
      render: ({ settings }) => html`
        <section class="mt-4 rounded-md border border-border p-3" data-feature="compliance">
          <h3 class="m-0 text-sm font-semibold">Paperwork</h3>
          <p class="m-0 mt-1 text-sm text-muted-foreground">
            Required:${settings.orientation_required ? ' Orientation' : ''}
            ${settings.release_required ? ' Release' : ''}
            ${settings.consent_required ? ' Minor consent' : ''}
          </p>
        </section>
      `,
    },
  ],
  setupSteps: [
    {
      id: 'release_version',
      stage: 'basics',
      title: 'Publish first Release Version',
      description: 'Publish the current Release text Workers sign before being rostered.',
      owner: 'compliance',
      requiredScopes: ['roster'],
      dependsOn: [],
      skippable: false,
      requiredForReadiness: false,
      mode: 'deep_link',
      to: '/admin/release-versions',
      order: 150,
      enabledWhen: (s) => s.release_required,
      evaluate: (snapshot) => ({
        completed: snapshot.releaseVersionCount >= 1,
        summary:
          snapshot.releaseVersionCount >= 1
            ? `${snapshot.releaseVersionCount} Release Version${snapshot.releaseVersionCount === 1 ? '' : 's'} published`
            : 'No Release Version published yet',
      }),
    },
  ],
}
