/**
 * Preflight prima di Earth Engine: blocca AOI troppo frammentate/sparse
 * con un messaggio italiano chiaro (niente timeout / «risposta inaspettata»).
 */

import {
  AOI_S2_MAX_BBOX_KM2,
  aoiBoundingBoxAreaKm2,
  type AoiGeometry,
} from './prepareAoiGeometry'

/** Sopra questa soglia dissolve/batch EE non sono più affidabili nel budget route. */
export const AOI_PREFLIGHT_MAX_FEATURES = 400

/** Stessa soglia della mediana S2: bbox più ampio = AOI troppo sparsa per EE. */
export const AOI_PREFLIGHT_MAX_BBOX_KM2 = AOI_S2_MAX_BBOX_KM2

/**
 * Costo dissolve: parti poligonali (Polygon + parti MultiPolygon).
 * Allineato al tetto feature: ~400 componenti prima dell’indice spaziale.
 */
export const AOI_PREFLIGHT_MAX_DISSOLVE_PARTS = 400

function countPolygonalParts(geometries: AoiGeometry[]): number {
  let n = 0
  for (const geometry of geometries) {
    if (geometry.type === 'Polygon') n += 1
    else if (geometry.type === 'MultiPolygon') n += geometry.coordinates.length
  }
  return n
}

/** Messaggio rifiuto preflight, o null se l’AOI è nei limiti. */
export function aoiPreflightRejectMessage(
  geometries: Array<{ type: string; coordinates: unknown }>
): string | null {
  const featureCount = geometries.length
  const parts = countPolygonalParts(geometries as AoiGeometry[])
  const bboxKm2 = aoiBoundingBoxAreaKm2(geometries)
  const tooFragmented =
    featureCount > AOI_PREFLIGHT_MAX_FEATURES || parts > AOI_PREFLIGHT_MAX_DISSOLVE_PARTS
  const tooSparse = bboxKm2 > AOI_PREFLIGHT_MAX_BBOX_KM2

  if (!tooFragmented && !tooSparse) return null

  const bboxRounded = Math.round(bboxKm2)
  return (
    `AOI troppo estesa o troppo frammentata per l'analisi Earth Engine ` +
    `(${featureCount} particelle, bbox ~${bboxRounded} km²). ` +
    `Carica un sottoinsieme geografico più compatto, oppure unisci/deduplica i GeoJSON prima dell'upload.`
  )
}

export function assertAoiAnalysisPreflight(
  geometries: Array<{ type: string; coordinates: unknown }>
): void {
  const message = aoiPreflightRejectMessage(geometries)
  if (message) throw new Error(message)
}
