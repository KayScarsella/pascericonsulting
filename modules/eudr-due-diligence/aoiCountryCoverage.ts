/**
 * Copertura Admin-0 (paese) per AOI: sample sui centroidi + PIP su Natural Earth 110m compresso.
 * Serve al preflight «un paese alla volta» lato client e server (senza EE).
 */

import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import { multiPolygon, point, polygon } from '@turf/helpers'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import admin0 from './data/admin0Countries.compact.json'

type Admin0Country = {
  iso: string
  name: string
  bbox: [number, number, number, number]
  type: 'Polygon' | 'MultiPolygon'
  coordinates: number[][][] | number[][][][]
}

const COUNTRIES = admin0 as Admin0Country[]

/** Massimo di punti campionati (centroidi feature) per il check multi-paese. */
const MAX_SAMPLE_POINTS = 250

function walkPositions(coordinates: unknown, visit: (x: number, y: number) => void): void {
  if (!Array.isArray(coordinates)) return
  if (typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
    visit(coordinates[0], coordinates[1])
    return
  }
  for (const child of coordinates) walkPositions(child, visit)
}

function geometryCentroid(coordinates: unknown): [number, number] | null {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  walkPositions(coordinates, (x, y) => {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  })
  if (!Number.isFinite(minX)) return null
  return [(minX + maxX) / 2, (minY + maxY) / 2]
}

function countryFeature(country: Admin0Country): Feature<Polygon | MultiPolygon> {
  return country.type === 'Polygon'
    ? polygon(country.coordinates as number[][][])
    : multiPolygon(country.coordinates as number[][][][])
}

function countryContainsLonLat(country: Admin0Country, lon: number, lat: number): boolean {
  const [minX, minY, maxX, maxY] = country.bbox
  if (lon < minX || lon > maxX || lat < minY || lat > maxY) return false
  try {
    return booleanPointInPolygon(point([lon, lat]), countryFeature(country))
  } catch {
    return false
  }
}

function sampleCentroids(
  geometries: Array<{ coordinates: unknown }>
): Array<[number, number]> {
  const points: Array<[number, number]> = []
  const step = Math.max(1, Math.ceil(geometries.length / MAX_SAMPLE_POINTS))
  for (let i = 0; i < geometries.length; i += step) {
    const c = geometryCentroid(geometries[i].coordinates)
    if (c) points.push(c)
  }
  return points
}

/**
 * ISO A3 dei paesi che contengono almeno un centroide campionato.
 * Vuoto se nessun punto cade a terra (es. solo oceano / geometrie degenerate).
 */
export function aoiCountryIsos(
  geometries: Array<{ coordinates: unknown }>
): string[] {
  const samples = sampleCentroids(geometries)
  if (samples.length === 0) return []

  const found = new Set<string>()
  let primary: Admin0Country | null = null
  for (const [lon, lat] of samples) {
    if (primary && countryContainsLonLat(primary, lon, lat)) continue
    let hit: Admin0Country | null = null
    for (const country of COUNTRIES) {
      if (primary && country.iso === primary.iso) continue
      if (countryContainsLonLat(country, lon, lat)) {
        hit = country
        break
      }
    }
    if (!hit) continue
    found.add(hit.iso)
    if (!primary) primary = hit
    if (found.size > 1) break
  }
  return [...found].sort()
}

export function aoiSpansMultipleCountries(
  geometries: Array<{ coordinates: unknown }>
): boolean {
  return aoiCountryIsos(geometries).length > 1
}
