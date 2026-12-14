/**
 * Rileva sovrapposizione ad area tra poligoni AOI distinti.
 * Parti di un MultiPolygon o poligoni adiacenti che condividono solo il bordo
 * non contano (area intersezione ≈ 0).
 */

import { area } from '@turf/area'
import { booleanIntersects } from '@turf/boolean-intersects'
import { featureCollection, polygon as turfPolygon } from '@turf/helpers'
import { intersect } from '@turf/intersect'
import type { Feature, Polygon } from 'geojson'
import type { AoiGeometry } from './prepareAoiGeometry'

/**
 * Messaggio riconoscibile PAS-18 (soft-warn): l'analisi prosegue con dissolve automatico.
 * Non è più un hard-block lato UI/server.
 */
export const POLYGON_OVERLAP_ERROR =
  'ATTENZIONE SOVRAPPOSIZIONE POLIGONI: unione automatica in analisi'

/** Nota UX: dissolve prima di EE evita doppio conteggio area/perdita. */
export const POLYGON_OVERLAP_AUTO_UNION_NOTE =
  'I poligoni con area in comune verranno uniti prima di Earth Engine (niente doppio conteggio di area e perdita). Opzionale: aggiorna il file se preferisci geometrie già separate.'

/** Sotto questa soglia (m²) l'intersezione è rumore numerico o solo bordo. */
const OVERLAP_AREA_EPS_M2 = 1e-3

function collectPolygonFeatures(geometries: AoiGeometry[]): Feature<Polygon>[] {
  const features: Feature<Polygon>[] = []
  for (const geometry of geometries) {
    if (geometry.type === 'Polygon') {
      features.push(turfPolygon(geometry.coordinates))
      continue
    }
    if (geometry.type === 'MultiPolygon') {
      for (const part of geometry.coordinates) {
        features.push(turfPolygon(part))
      }
    }
  }
  return features
}

function polygonsHaveAreaOverlap(a: Feature<Polygon>, b: Feature<Polygon>): boolean {
  if (!booleanIntersects(a, b)) return false
  try {
    const overlap = intersect(featureCollection([a, b]))
    if (!overlap) return false
    return area(overlap) > OVERLAP_AREA_EPS_M2
  } catch {
    // Intersect può fallire su geometrie degenerate: senza area misurabile non blocchiamo.
    return false
  }
}

/** True se almeno due poligoni (anche parti di MultiPolygon) si sovrappongono con area > 0. */
export function aoiHasOverlappingPolygons(geometries: AoiGeometry[]): boolean {
  const polygons = collectPolygonFeatures(geometries)
  if (polygons.length < 2) return false
  for (let i = 0; i < polygons.length; i++) {
    for (let j = i + 1; j < polygons.length; j++) {
      if (polygonsHaveAreaOverlap(polygons[i], polygons[j])) return true
    }
  }
  return false
}

/** Lancia con il messaggio PAS-18 se ci sono sovrapposizioni ad area. */
export function assertNoOverlappingPolygons(geometries: AoiGeometry[]): void {
  if (aoiHasOverlappingPolygons(geometries)) {
    throw new Error(POLYGON_OVERLAP_ERROR)
  }
}
