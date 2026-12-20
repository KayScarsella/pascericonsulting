/**
 * Preflight prima di Earth Engine: un paese alla volta; scala/compattezza come avviso.
 * Messaggi italiani chiari (niente timeout / «risposta inaspettata»).
 */

import { aoiSpansMultipleCountries } from './aoiCountryCoverage'
import {
  AOI_S2_MAX_BBOX_KM2,
  aoiBoundingBoxAreaKm2,
  type AoiGeometry,
} from './prepareAoiGeometry'

/** Sopra questa soglia dissolve/batch EE possono uscire dal budget route. */
export const AOI_PREFLIGHT_MAX_FEATURES = 400

/** Stessa soglia della mediana S2: bbox più ampio = AOI sparsa rispetto al guardrail app. */
export const AOI_PREFLIGHT_MAX_BBOX_KM2 = AOI_S2_MAX_BBOX_KM2

/**
 * Costo dissolve: parti poligonali (Polygon + parti MultiPolygon).
 * Allineato al tetto feature: ~400 componenti prima dell’indice spaziale.
 */
export const AOI_PREFLIGHT_MAX_DISSOLVE_PARTS = 400

/** Multi-paese (Admin-0): analisi geolocalizzazione solo un paese alla volta. */
export const AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE =
  "Le analisi di geolocalizzazione si possono eseguire solo su un paese alla volta. " +
  "L'AOI interseca più paesi: modifica il GeoJSON in modo che tutte le geometrie restino " +
  "entro lo stesso paese/stato, poi ricarica."

export type AoiScaleMeasures = {
  featureCount: number
  parts: number
  bboxKm2: number
}

function countPolygonalParts(geometries: AoiGeometry[]): number {
  let n = 0
  for (const geometry of geometries) {
    if (geometry.type === 'Polygon') n += 1
    else if (geometry.type === 'MultiPolygon') n += geometry.coordinates.length
  }
  return n
}

export function measureAoiScale(
  geometries: Array<{ type: string; coordinates: unknown }>
): AoiScaleMeasures {
  return {
    featureCount: geometries.length,
    parts: countPolygonalParts(geometries as AoiGeometry[]),
    bboxKm2: aoiBoundingBoxAreaKm2(geometries),
  }
}

export function aoiScaleExceedsGuardrails(measures: AoiScaleMeasures): boolean {
  return (
    measures.featureCount > AOI_PREFLIGHT_MAX_FEATURES ||
    measures.parts > AOI_PREFLIGHT_MAX_DISSOLVE_PARTS ||
    measures.bboxKm2 > AOI_PREFLIGHT_MAX_BBOX_KM2
  )
}

function formatExceededScaleProblems(measures: AoiScaleMeasures): string[] {
  const problems: string[] = []
  if (measures.featureCount > AOI_PREFLIGHT_MAX_FEATURES) {
    problems.push(
      `${measures.featureCount} particelle (soglia ${AOI_PREFLIGHT_MAX_FEATURES})`
    )
  }
  if (measures.parts > AOI_PREFLIGHT_MAX_DISSOLVE_PARTS) {
    problems.push(
      `${measures.parts} parti poligonali (soglia ${AOI_PREFLIGHT_MAX_DISSOLVE_PARTS})`
    )
  }
  if (measures.bboxKm2 > AOI_PREFLIGHT_MAX_BBOX_KM2) {
    problems.push(
      `bbox ~${Math.round(measures.bboxKm2)} km² (soglia ${AOI_PREFLIGHT_MAX_BBOX_KM2} km²)`
    )
  }
  return problems
}

/** Avviso scala: l’analisi può partire solo dopo conferma esplicita. */
export function aoiScalePreflightWarning(
  geometries: Array<{ type: string; coordinates: unknown }>
): string | null {
  if (geometries.length === 0) return null
  const measures = measureAoiScale(geometries)
  if (!aoiScaleExceedsGuardrails(measures)) return null

  const bboxRounded = Math.round(measures.bboxKm2)
  const problems = formatExceededScaleProblems(measures)
  return (
    `Attenzione: questa AOI supera i limiti di scala dell'app — ${problems.join('; ')}. ` +
    `Misure: ${measures.featureCount} particelle, ${measures.parts} parti poligonali, bbox ~${bboxRounded} km² ` +
    `(soglie ${AOI_PREFLIGHT_MAX_FEATURES} particelle, ${AOI_PREFLIGHT_MAX_DISSOLVE_PARTS} parti, ${AOI_PREFLIGHT_MAX_BBOX_KM2} km²). ` +
    `C'è il rischio che l'analisi superi i 5 minuti e possa fallire. ` +
    `Conferma per avviare comunque l'analisi.`
  )
}

/** Messaggio rifiuto preflight (blocchi reali), o null se l’AOI può proseguire. */
export function aoiPreflightRejectMessage(
  geometries: Array<{ type: string; coordinates: unknown }>
): string | null {
  if (geometries.length === 0) return null

  if (aoiSpansMultipleCountries(geometries)) {
    return AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE
  }

  return null
}

export function assertAoiAnalysisPreflight(
  geometries: Array<{ type: string; coordinates: unknown }>
): void {
  const message = aoiPreflightRejectMessage(geometries)
  if (message) throw new Error(message)
}
