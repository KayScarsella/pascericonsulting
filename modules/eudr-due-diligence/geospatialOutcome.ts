/**
 * Risolve UN esito primario da RunMetadata / snapshot gate.
 * Priorità: JRC incompleto → hard → tendenza → soft planted → sotto soglia → accettabile.
 */

import type { RunMetadata } from './types/due-diligence-run'
import type { DdLastRunSnapshot } from './aoiRiskGate'
import { DEFAULT_MIN_LOSS_ON_FOREST_HA } from './constants/eudr-aoi-gate'
import {
  EUDR_AOI_LEGAL_NOTICE,
  GEOSPATIAL_OUTCOME_MESSAGES,
  plantedSoftFlagPrimary,
  tendenzaOutcomeCopy,
  type GeospatialOutcomeCode,
  type GeospatialOutcomeCopy,
} from './constants/geospatial-outcomes'

export type ResolvedGeospatialOutcome = GeospatialOutcomeCopy & {
  /** Dettaglio numerico breve (opzionale, sotto il messaggio primario). */
  secondary?: string
  legalNotice: string
}

function cuttingYearFromMeta(meta: RunMetadata): number | null {
  const iso = meta.cutting_date_iso
  if (!iso || !/^\d{4}/.test(iso)) return null
  const y = parseInt(iso.slice(0, 4), 10)
  return Number.isFinite(y) ? y : null
}

function formatHa(ha: number | null | undefined): string | null {
  if (ha == null || !Number.isFinite(ha)) return null
  return `${ha.toFixed(2)} ha`
}

/**
 * Costruisce l'esito pubblico unico per UI/PDF.
 * Preferisce lo snapshot gate se passato (allineato a hard/soft/tendenza).
 */
export function resolveGeospatialOutcome(
  meta: RunMetadata,
  snapshot?: DdLastRunSnapshot | null
): ResolvedGeospatialOutcome {
  const refined = meta.eudr_refined
  const jrcOk = refined?.jrc_assessment_ok === true
  const jrcFailed =
    refined != null && refined.jrc_assessment_ok === false
  const lossHa = refined?.loss_on_forest_2020_post_eudr_ha ?? null
  const minHa = DEFAULT_MIN_LOSS_ON_FOREST_HA
  const cuttingYear = cuttingYearFromMeta(meta)

  const secondaryParts: string[] = []
  if (jrcOk && refined?.forest_2020_ha_in_aoi != null) {
    const pct =
      refined.forest_2020_pct_aoi != null
        ? `${refined.forest_2020_pct_aoi.toFixed(1)}% AOI`
        : '—'
    const lossLabel = formatHa(lossHa) ?? '0 ha'
    secondaryParts.push(
      `Foresta 2020 ≈ ${refined.forest_2020_ha_in_aoi.toFixed(2)} ha (${pct}); perdita Hansen su quella foresta ≈ ${lossLabel}.`
    )
  }
  if (meta.loss_pixel_count != null || meta.aoi_area_ha != null) {
    secondaryParts.push(
      `Pixel Hansen (tutti gli anni) ≈ ${meta.loss_pixel_count ?? '—'} · AOI ≈ ${meta.aoi_area_ha?.toFixed(2) ?? '—'} ha`
    )
  }
  const secondary = secondaryParts.length > 0 ? secondaryParts.join(' ') : undefined

  const withMeta = (copy: GeospatialOutcomeCopy): ResolvedGeospatialOutcome => ({
    ...copy,
    ...(secondary ? { secondary } : {}),
    legalNotice: EUDR_AOI_LEGAL_NOTICE,
  })

  if (!jrcOk || jrcFailed || refined == null) {
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.JRC_INCOMPLETE)
  }

  const triggers = snapshot?.triggers_non_accettabile === true
  const isTendenza = snapshot?.tendenza_deforestazione === true

  if (triggers && isTendenza && cuttingYear != null) {
    return withMeta(tendenzaOutcomeCopy(cuttingYear))
  }

  if (triggers) {
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.HARD_NON_ACCETTABILE)
  }

  if (snapshot?.planted_soft_flag === true) {
    const pct =
      snapshot.planted_share_of_refined_loss != null
        ? snapshot.planted_share_of_refined_loss * 100
        : refined.planted_share_of_refined_loss != null
          ? refined.planted_share_of_refined_loss * 100
          : null
    return withMeta({
      ...GEOSPATIAL_OUTCOME_MESSAGES.PLANTED_SOFT_FLAG,
      primary: plantedSoftFlagPrimary(pct),
    })
  }

  // Soft-flag da metadata se snapshot non ancora passato
  if (
    lossHa != null &&
    lossHa >= minHa &&
    refined.planted_share_of_refined_loss != null &&
    refined.planted_share_of_refined_loss >= 0.7
  ) {
    const nonPlanted =
      refined.loss_on_planted_2020_post_eudr_ha != null
        ? Math.max(0, lossHa - refined.loss_on_planted_2020_post_eudr_ha)
        : null
    if (nonPlanted != null && nonPlanted < minHa) {
      return withMeta({
        ...GEOSPATIAL_OUTCOME_MESSAGES.PLANTED_SOFT_FLAG,
        primary: plantedSoftFlagPrimary(refined.planted_share_of_refined_loss * 100),
      })
    }
  }

  if (lossHa != null && lossHa > 0 && lossHa < minHa) {
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.BASE_UNDER_THRESHOLD)
  }

  // JRC ok ma lossHa 0 / assente → accettabile; anche lossHa null con jrc ok
  if (lossHa == null || lossHa < minHa) {
    // Sotto soglia con 0 ha: se c’è comunque loss Hansen AOI (barre rosse possibili), chiarire
    const hasAnyPost2020Hansen =
      meta.lossyear_histogram &&
      Object.entries(meta.lossyear_histogram).some(([key, count]) => {
        const band = Number(key)
        const year = band >= 1 && band <= 99 ? 2000 + band : band
        return year >= 2021 && Number(count) > 0
      })
    if (hasAnyPost2020Hansen && (lossHa == null || lossHa < minHa)) {
      return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.BASE_UNDER_THRESHOLD)
    }
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.ACCETTABILE_NO_RELEVANT_LOSS)
  }

  return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.ACCETTABILE_NO_RELEVANT_LOSS)
}

export function outcomeHeading(code: GeospatialOutcomeCode): string {
  if (code === 'TENDENZA') return 'Tendenza alla deforestazione'
  if (code === 'HARD_NON_ACCETTABILE') return 'Non accettabile'
  if (code === 'PLANTED_SOFT_FLAG') return 'Avviso piantata'
  if (code === 'BASE_UNDER_THRESHOLD') return 'Sotto soglia 0,5 ha'
  if (code === 'JRC_INCOMPLETE') return 'Analisi incompleta'
  if (code === 'MAP_TILES_MISSING') return 'Solo AOI'
  return 'Accettabile'
}

/**
 * Esito primario da snapshot gate (pagina Risultato) — stessa priorità, senza RunMetadata pieno.
 * Non altera la logica del gate: solo copy UI.
 */
export function resolveGeospatialOutcomeFromSnapshot(
  snapshot: DdLastRunSnapshot
): ResolvedGeospatialOutcome {
  const cuttingIso = snapshot.cutting_date_iso
  const cuttingYear =
    cuttingIso && /^\d{4}/.test(cuttingIso) ? parseInt(cuttingIso.slice(0, 4), 10) : null
  const lossHa = snapshot.loss_on_forest_2020_post_eudr_ha
  const secondaryParts: string[] = []
  if (lossHa != null && Number.isFinite(lossHa)) {
    secondaryParts.push(`Perdita Hansen su foresta 2020 ≈ ${lossHa.toFixed(2)} ha.`)
  }
  if (snapshot.loss_pixel_count != null) {
    secondaryParts.push(`Pixel Hansen (tutti gli anni) ≈ ${snapshot.loss_pixel_count}.`)
  }
  if (snapshot.logic_mode) {
    secondaryParts.push(
      snapshot.logic_mode === 'raffinata'
        ? 'Modalità screening: raffinata (JRC ∩ Hansen).'
        : 'Modalità screening: base (sotto soglia 0,5 ha — nessun hard gate).'
    )
  }
  const secondary = secondaryParts.length > 0 ? secondaryParts.join(' ') : undefined
  const withMeta = (copy: GeospatialOutcomeCopy): ResolvedGeospatialOutcome => ({
    ...copy,
    ...(secondary ? { secondary } : {}),
    legalNotice: snapshot.legal_notice || EUDR_AOI_LEGAL_NOTICE,
  })

  if (snapshot.triggers_non_accettabile && snapshot.tendenza_deforestazione && cuttingYear != null) {
    return withMeta(tendenzaOutcomeCopy(cuttingYear))
  }
  if (snapshot.triggers_non_accettabile) {
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.HARD_NON_ACCETTABILE)
  }
  if (snapshot.planted_soft_flag === true) {
    const pct =
      snapshot.planted_share_of_refined_loss != null
        ? snapshot.planted_share_of_refined_loss * 100
        : null
    return withMeta({
      ...GEOSPATIAL_OUTCOME_MESSAGES.PLANTED_SOFT_FLAG,
      primary: plantedSoftFlagPrimary(pct),
    })
  }
  if (snapshot.logic_mode === 'base' || (lossHa != null && lossHa > 0 && lossHa < DEFAULT_MIN_LOSS_ON_FOREST_HA)) {
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.BASE_UNDER_THRESHOLD)
  }
  if (!snapshot.gate_uses_jrc_gfc2020 && snapshot.logic_mode == null) {
    return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.JRC_INCOMPLETE)
  }
  return withMeta(GEOSPATIAL_OUTCOME_MESSAGES.ACCETTABILE_NO_RELEVANT_LOSS)
}

export { EUDR_AOI_LEGAL_NOTICE }
