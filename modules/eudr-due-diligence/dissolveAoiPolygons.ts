/**
 * Unisce solo i poligoni AOI che si sovrappongono ad area, così reduceRegions
 * non doppio-conta i pixel (tipico: buffer di punti vicini).
 * Particelle disgiunte restano separate → ogni reduce resta sul bbox stretto.
 *
 * Algoritmo: dedupe esatta → componenti connesse via sweep su bbox → union per componente
 * (niente restart pairwise O(n²) su 1–2k feature).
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
type BBox = [number, number, number, number] // minX, minY, maxX, maxY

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

function walkPositions(coordinates: unknown, visit: (x: number, y: number) => void): void {
  if (!Array.isArray(coordinates)) return
  if (typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
    visit(coordinates[0], coordinates[1])
    return
  }
  for (const child of coordinates) walkPositions(child, visit)
}

function featureBbox(feature: PolyFeature): BBox {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  walkPositions(feature.geometry.coordinates, (x, y) => {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  })
  if (!Number.isFinite(minX)) return [0, 0, 0, 0]
  return [minX, minY, maxX, maxY]
}

function bboxesOverlap(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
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

function tryUnionMany(features: PolyFeature[]): PolyFeature | null {
  if (features.length === 0) return null
  if (features.length === 1) return features[0]
  try {
    const united = union(featureCollection(features))
    if (!united || (united.geometry.type !== 'Polygon' && united.geometry.type !== 'MultiPolygon')) {
      return null
    }
    return united as PolyFeature
  } catch {
    return null
  }
}

/** Chiave stabile per geometrie byte-identiche (dedupe multi-file). */
export function exactGeometryKey(geometry: { type: string; coordinates: unknown }): string {
  return `${geometry.type}:${JSON.stringify(geometry.coordinates)}`
}

/** Rimuove geometrie poligonali esattamente identiche; Point/MultiPoint restano. */
export function dedupeExactAoiGeometries(geometries: AoiGeometry[]): AoiGeometry[] {
  const seen = new Set<string>()
  const out: AoiGeometry[] = []
  for (const geometry of geometries) {
    if (geometry.type === 'Point' || geometry.type === 'MultiPoint') {
      out.push(geometry)
      continue
    }
    const key = exactGeometryKey(geometry)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(geometry)
  }
  return out
}

function dedupePolyFeatures(features: PolyFeature[]): PolyFeature[] {
  const seen = new Set<string>()
  const out: PolyFeature[] = []
  for (const feature of features) {
    const key = exactGeometryKey(feature.geometry)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(feature)
  }
  return out
}

/** Union-find + sweep su minX: collega solo coppie con overlap ad area. */
function connectedOverlapComponents(features: PolyFeature[]): number[][] {
  const n = features.length
  if (n === 0) return []
  const boxes = features.map(featureBbox)
  const parent = Array.from({ length: n }, (_, i) => i)
  const rank = new Array<number>(n).fill(0)

  function find(i: number): number {
    let root = i
    while (parent[root] !== root) root = parent[root]
    let cur = i
    while (parent[cur] !== root) {
      const next = parent[cur]
      parent[cur] = root
      cur = next
    }
    return root
  }

  function unite(a: number, b: number): void {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    if (rank[ra] < rank[rb]) parent[ra] = rb
    else if (rank[ra] > rank[rb]) parent[rb] = ra
    else {
      parent[rb] = ra
      rank[ra] += 1
    }
  }

  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => boxes[a][0] - boxes[b][0])

  for (let oi = 0; oi < n; oi++) {
    const i = order[oi]
    const bi = boxes[i]
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj]
      const bj = boxes[j]
      if (bj[0] > bi[2]) break
      if (!bboxesOverlap(bi, bj)) continue
      if (find(i) === find(j)) continue
      if (polygonsOverlapArea(features[i], features[j])) unite(i, j)
    }
  }

  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const root = find(i)
    const list = groups.get(root)
    if (list) list.push(i)
    else groups.set(root, [i])
  }
  return [...groups.values()]
}

function unionComponent(features: PolyFeature[]): PolyFeature[] {
  if (features.length <= 1) return features

  const allAtOnce = tryUnionMany(features)
  if (allAtOnce) return [allAtOnce]

  // Fallback: unione binaria progressiva (componente già piccola rispetto a O(n²) globale).
  const remaining = [...features]
  let i = 0
  while (i < remaining.length) {
    let merged = false
    for (let j = i + 1; j < remaining.length; j++) {
      if (!polygonsOverlapArea(remaining[i], remaining[j])) continue
      const united = tryUnion(remaining[i], remaining[j])
      if (!united) continue
      remaining.splice(j, 1)
      remaining[i] = united
      merged = true
      break
    }
    if (!merged) i += 1
  }
  return remaining
}

/**
 * Dissolve overlapping AOI polygons via spatial components.
 * Points/MultiPoints pass through unchanged. Idempotent when nothing overlaps.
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

  const unique = dedupePolyFeatures(working)
  const components = connectedOverlapComponents(unique)
  const dissolved: PolyFeature[] = []
  for (const indices of components) {
    const part = indices.map((idx) => unique[idx])
    dissolved.push(...unionComponent(part))
  }

  return [...dissolved.map(fromPolyFeature), ...points]
}
