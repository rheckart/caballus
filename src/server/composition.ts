/**
 * Composition root (ADR 0033): the ONE module where `CoreModuleHost` meets the
 * nine additive Feature vertical slices.
 *
 * Neither `src/core/*` nor any Feature module imports the others directly; this
 * file registers every Feature module once at module load and exposes
 * `pipelineFor` / `pipelineHere` for server handlers, domain engines, and SSR.
 */
import type { OrgScopedDatabase } from '../db/for-org'
import { CoreModuleHost, type ActiveModulePipeline } from '../core/modules/host'
import { attendanceFeature } from '../features/attendance'
import { boardFeature } from '../features/board'
import { complianceFeature } from '../features/compliance'
import { horseRecordsFeature } from '../features/horse-records'
import { leadsFeature } from '../features/leads'
import { medicationAuthorityFeature } from '../features/medication-authority'
import { suppliesFeature } from '../features/supplies'
import { urgentSmsFeature } from '../features/urgent-sms'
import { weatherFeature } from '../features/weather'
import type { Settings } from '../shared/settings'
import { settingsHere } from './organisation/settings'

export const moduleHost = new CoreModuleHost()
  .register(complianceFeature)
  .register(medicationAuthorityFeature)
  .register(leadsFeature)
  .register(weatherFeature)
  .register(suppliesFeature)
  .register(boardFeature)
  .register(attendanceFeature)
  .register(horseRecordsFeature)
  .register(urgentSmsFeature)

export function pipelineFor(settings: Settings): ActiveModulePipeline {
  return moduleHost.forSettings(settings)
}

export async function pipelineHere(db: OrgScopedDatabase): Promise<ActiveModulePipeline> {
  return pipelineFor(await settingsHere(db))
}
