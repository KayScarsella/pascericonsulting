/**
 * Unisce solo i poligoni AOI che si sovrappongono ad area, così reduceRegions
 * non doppio-conta i pixel (tipico: buffer di punti vicini).
 * Particelle disgiunte restano separate → ogni reduce resta sul bbox stretto.
 */

import { area } from '@turf/area'
import { booleanIntersects } from '@turf/boolean-intersects'
import { featureCollection, multiPolygon, polygon as turfPolygon } from '@turf/helpers'
import { intersect } from '@turf/intersect'
import { union } from '@turf/union'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import type { AoiGeometry } from './prepareAoiGeometry'

/** Sotto questa soglia (m²) l'intersezione è rumore o solo bordo — come polygonOverlap. */
const OVERLAP_AREA_EPS_M2 = 1e-3

type PolyFeature = Feature<Polygon | MultiPolygon>

function toPolyFeature(geometry: Extract<AoiGeometry, { type: 'Polygon' | 'MultiPolygon' }>): PolyFeature {
  return geometry.type === 'Polygon'
    ? turfPolygon(geometry.coordinates)
    : multiPolygon(geometry.coordinates)
}

function fromPolyFeature(feature: PolyFeature): Extract<AoiGeometry, { type: 'Polygon' | 'MultiPolygon' }> {
  const g = feature.geometry
  if (g.type === 'Polygon') return { type: 'Polygon', coordinates: g.coordinates }
  return { type: 'MultiPolygon', coordinates: g.coordinates }
}

function polygonsOverlapArea(a: PolyFeature, b: PolyFeature): boolean {
  if (!booleanIntersects(a, b)) return false
  try {
    const overlap = intersect(featureCollection([a, b]))
    if (!overlap) return false
    return area(overlap) > OVERLAP_AREA_EPS_M2
  } catch {
    return false
  }
}

function tryUnion(a: PolyFeature, b: PolyFeature): PolyFeature | null {
  try {
    const united = union(featureCollection([a, b]))
    if (!united || (united.geometry.type !== 'Polygon' && united.geometry.type !== 'MultiPolygon')) {
      return null
    }
    return united as PolyFeature
  } catch {
    return null
  }
}

/**
 * Dissolve pairwise overlapping AOI polygons. Points/MultiPoints pass through unchanged.
 * Idempotent when nothing overlaps (poligoni upload già bloccati da assertNoOverlappingPolygons).
 */
export function dissolveOverlappingAoiPolygons(geometries: AoiGeometry[]): AoiGeometry[] {
  const points: AoiGeometry[] = []
  const working: PolyFeature[] = []

  for (const geometry of geometries) {
    if (geometry.type === 'Point' || geometry.type === 'MultiPoint') {
      points.push(geometry)
      continue
    }
    working.push(toPolyFeature(geometry))
  }

  let merged = true
  while (merged) {
    merged = false
    outer: for (let i = 0; i < working.length; i++) {
      for (let j = i + 1; j < working.length; j++) {
        if (!polygonsOverlapArea(working[i], working[j])) continue
        const united = tryUnion(working[i], working[j])
        if (!united) continue
        working.splice(j, 1)
        working.splice(i, 1, united)
        merged = true
        break outer
      }
    }
  }

  return [...working.map(fromPolyFeature), ...points]
}
