import test from 'node:test'
import assert from 'node:assert/strict'
import { area } from '@turf/area'
import { multiPolygon, polygon } from '@turf/helpers'
import { dissolveOverlappingAoiPolygons } from './dissolveAoiPolygons'
import type { AoiGeometry } from './prepareAoiGeometry'

function square(x: number, y: number, size = 1): AoiGeometry {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [x, y],
        [x + size, y],
        [x + size, y + size],
        [x, y + size],
        [x, y],
      ],
    ],
  }
}

function geomArea(geometry: AoiGeometry): number {
  if (geometry.type === 'Polygon') return area(polygon(geometry.coordinates))
  if (geometry.type === 'MultiPolygon') return area(multiPolygon(geometry.coordinates))
  return 0
}

test('poligoni disgiunti restano separati (niente unione forzata)', () => {
  const out = dissolveOverlappingAoiPolygons([square(0, 0), square(3, 0)])
  assert.equal(out.length, 2)
})

test('buffer sovrapposti si dissolvono: area unita < somma delle due', () => {
  const a = square(0, 0, 1)
  const b = square(0.5, 0, 1)
  const sumSeparate = geomArea(a) + geomArea(b)
  const out = dissolveOverlappingAoiPolygons([a, b])
  assert.equal(out.length, 1)
  assert.ok(geomArea(out[0]) < sumSeparate - 1e-6)
  assert.ok(geomArea(out[0]) > geomArea(a))
})

test('Point/MultiPoint passano invariati', () => {
  const points: AoiGeometry[] = [
    { type: 'Point', coordinates: [10, 20] },
    { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] },
  ]
  assert.deepEqual(dissolveOverlappingAoiPolygons(points), points)
})

test('solo-poligoni overlap: unione evita doppio conteggio area (path EE)', () => {
  const a = square(0, 0, 1)
  const b = square(0.25, 0.25, 1)
  const rawSum = geomArea(a) + geomArea(b)
  const dissolved = dissolveOverlappingAoiPolygons([a, b])
  assert.equal(dissolved.length, 1)
  const unionArea = geomArea(dissolved[0])
  assert.ok(unionArea < rawSum - 1e-6, 'area unione deve essere < somma grezza')
  assert.ok(unionArea > geomArea(a), 'unione deve includere entrambi i poligoni')
  // Idempotente: secondo dissolve non cambia l'area (niente double-count a valle).
  const again = dissolveOverlappingAoiPolygons(dissolved)
  assert.equal(again.length, 1)
  assert.ok(Math.abs(geomArea(again[0]) - unionArea) < 1e-6)
})

test('dedupe geometrie byte-identiche prima del dissolve', () => {
  const a = square(0, 0, 1)
  const clone = structuredClone(a)
  const out = dissolveOverlappingAoiPolygons([a, clone, square(5, 5, 1)])
  assert.equal(out.length, 2)
})

test('catena di overlap: componenti connesse → una sola geometria', () => {
  const a = square(0, 0, 1)
  const b = square(0.5, 0, 1)
  const c = square(1.0, 0, 1)
  const out = dissolveOverlappingAoiPolygons([a, b, c])
  assert.equal(out.length, 1)
  assert.ok(geomArea(out[0]) > geomArea(a) + geomArea(c) - 1e-3)
})

test('molti poligoni disgiunti restano separati e finiscono in tempo utile', () => {
  const many = Array.from({ length: 200 }, (_, i) => square(i * 3, 0, 1))
  const started = Date.now()
  const out = dissolveOverlappingAoiPolygons(many)
  const elapsed = Date.now() - started
  assert.equal(out.length, 200)
  assert.ok(elapsed < 5_000, `dissolve disgiunti troppo lento: ${elapsed}ms`)
})
