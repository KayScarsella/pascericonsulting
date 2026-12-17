/**
 * Preflight prima di Earth Engine: un paese alla volta + area compatta.
 * Messaggi italiani chiari (niente timeout / «risposta inaspettata»).
 */

import { aoiSpansMultipleCountries } from './aoiCountryCoverage'
import {
  AOI_S2_MAX_BBOX_KM2,
  aoiBoundingBoxAreaKm2,
  type AoiGeometry,
} from './prepareAoiGeometry'

/** Sopra questa soglia dissolve/batch EE non sono più affidabili nel budget route. */
export const AOI_PREFLIGHT_MAX_FEATURES = 400

/** Stessa soglia della mediana S2: bbox più ampio = AOI troppo sparsa per un’analisi compatta. */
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

function countPolygonalParts(geometries: AoiGeometry[]): number {
  let n = 0
  for (const geometry of geometries) {
    if (geometry.type === 'Polygon') n += 1
    else if (geometry.type === 'MultiPolygon') n += geometry.coordinates.length
  }
  return n
}

/** Messaggio scala/compattezza (stesso paese, area troppo estesa o frammentata). */
export function aoiScalePreflightMessage(
  featureCount: number,
  bboxKm2: number
): string {
  const bboxRounded = Math.round(bboxKm2)
  return (
    `Le analisi di geolocalizzazione si possono eseguire solo su un paese alla volta e su un'area compatta. ` +
    `Questa AOI è troppo estesa o frammentata (${featureCount} particelle, bbox ~${bboxRounded} km²): ` +
    `modifica il file così che tutte le particelle restino entro lo stesso paese/stato in un sottoinsieme geografico più compatto, poi ricarica.`
  )
}

/** Messaggio rifiuto preflight, o null se l’AOI è nei limiti. */
export function aoiPreflightRejectMessage(
  geometries: Array<{ type: string; coordinates: unknown }>
): string | null {
  if (geometries.length === 0) return null

  if (aoiSpansMultipleCountries(geometries)) {
    return AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE
  }

  const featureCount = geometries.length
  const parts = countPolygonalParts(geometries as AoiGeometry[])
  const bboxKm2 = aoiBoundingBoxAreaKm2(geometries)
  const tooFragmented =
    featureCount > AOI_PREFLIGHT_MAX_FEATURES || parts > AOI_PREFLIGHT_MAX_DISSOLVE_PARTS
  const tooSparse = bboxKm2 > AOI_PREFLIGHT_MAX_BBOX_KM2

  if (!tooFragmented && !tooSparse) return null
  return aoiScalePreflightMessage(featureCount, bboxKm2)
}

export function assertAoiAnalysisPreflight(
  geometries: Array<{ type: string; coordinates: unknown }>
): void {
  const message = aoiPreflightRejectMessage(geometries)
  if (message) throw new Error(message)
}
