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
