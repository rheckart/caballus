// Fixture: src/core/ is strictly feature-blind (ADR 0033).
// Three shapes of feature leakage: static feature import, dynamic feature import,
// and direct branching on settings.<feature>.
import { weatherModule } from '../../features/weather'

export const leakedFeature = weatherModule
export const lazyFeature = () => import('../../features/weather')
export const hasHorseRecords = (settings: { horse_records: boolean }) => settings.horse_records
