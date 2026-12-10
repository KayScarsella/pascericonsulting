/**
 * Soglia minima area (ha) di loss Hansen post-2020 su pixel JRC foresta 2020
 * per considerare l'evidenza "significativa" e attivare il gate raffinato.
 * 0,5 ha è coerente con la definizione EUDR di foresta (>0,5 ha).
 * Sotto soglia (modalità base): nessun hard gate su Hansen dell'intera AOI.
 */
export const DEFAULT_MIN_LOSS_ON_FOREST_HA = 0.5

export {
  PLANTED_LOSS_SOFT_FLAG_SHARE,
  EUDR_AOI_LEGAL_NOTICE,
  BASE_MODE_INSUFFICIENT_EVIDENCE_IT,
  PLANTED_HARVEST_SOFT_FLAG_IT,
} from './jrc-gfc2020'
