/**
 * JRC Global Forest Cover 2020 + Forest Type assets used by AOI screening.
 * Versioned on every run via RunMetadata so historical runs stay interpretable.
 *
 * Soft-flag planted share: when ≥70% of refined loss (Hansen ∩ JRC forest) falls on
 * GFT planted (Map=20) and non-planted refined loss stays below the 0.5 ha MMU,
 * treat as advisory (probable harvest on planted/plantation) rather than hard
 * non-accettabile. Rationale: below 70% a material share remains on non-planted
 * forest; at/above 70% harvest/rotation is the more plausible screening reading
 * without claiming land-use conversion.
 */

/** Default Earth Engine GFC2020 cover asset (binary Map=1 forest). */
export const JRC_GFC2020_ASSET = 'JRC/GFC2020/V4'
/** Default Earth Engine GFT subtypes (1 / 10 / 20), based on GFC V4. */
export const JRC_GFC2020_SUBTYPES_ASSET = 'JRC/GFC2020_subtypes/V2'

export const JRC_GFC2020_VERSION_LABEL = 'V4'
export const JRC_GFT_VERSION_LABEL = 'V2'

/** Dataset citation for reports / RunMetadata (not a certified accuracy claim). */
export const JRC_GFC2020_CITATION =
  'JRC GFC2020 V4 (doi:10.2905/JRC.3KATEH8); GFT subtypes V2 — foresta al 31/12/2020, screening non vincolante.'

/**
 * Share of refined loss on GFT planted (20) at/above which the gate soft-flags
 * instead of hard non-accettabile (when non-planted refined loss < 0.5 ha).
 */
export const PLANTED_LOSS_SOFT_FLAG_SHARE = 0.7

/** Copy esiti + nota legale: fonte unica in geospatial-outcomes. */
export {
  EUDR_AOI_LEGAL_NOTICE,
  BASE_MODE_INSUFFICIENT_EVIDENCE_IT,
  PLANTED_HARVEST_SOFT_FLAG_IT,
  MAP_TILES_MISSING_IT,
  GEOSPATIAL_OUTCOME_MESSAGES,
} from './geospatial-outcomes'
