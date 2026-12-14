import test from 'node:test'
import assert from 'node:assert/strict'
import {
  POLYGON_OVERLAP_AUTO_UNION_NOTE,
  POLYGON_OVERLAP_ERROR,
  aoiHasOverlappingPolygons,
  assertNoOverlappingPolygons,
} from './polygonOverlap'
import type { AoiGeometry } from './prepareAoiGeometry'

/** Quadrato unitario con angolo in (x,y). */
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

test('poligoni disgiunti: nessun overlap', () => {
  assert.equal(aoiHasOverlappingPolygons([square(0, 0), square(2, 0)]), false)
  assert.doesNotThrow(() => assertNoOverlappingPolygons([square(0, 0), square(2, 0)]))
})

test('poligoni adiacenti sul bordo: nessun overlap (no false positive)', () => {
  assert.equal(aoiHasOverlappingPolygons([square(0, 0), square(1, 0)]), false)
})

test('MultiPolygon con parti adiacenti: nessun overlap', () => {
  const multi: AoiGeometry = {
    type: 'MultiPolygon',
    coordinates: [
      square(0, 0).coordinates,
      square(1, 0).coordinates,
    ],
  }
  assert.equal(aoiHasOverlappingPolygons([multi]), false)
})

test('poligoni con area in comune: overlap', () => {
  assert.equal(aoiHasOverlappingPolygons([square(0, 0), square(0.5, 0.5)]), true)
  assert.throws(() => assertNoOverlappingPolygons([square(0, 0), square(0.5, 0)]), {
    message: POLYGON_OVERLAP_ERROR,
  })
})

test('un poligono contenuto in un altro: overlap', () => {
  const outer = square(0, 0, 2)
  const inner = square(0.5, 0.5, 0.5)
  assert.equal(aoiHasOverlappingPolygons([outer, inner]), true)
})

test('MultiPolygon con parti sovrapposte: overlap', () => {
  const multi: AoiGeometry = {
    type: 'MultiPolygon',
    coordinates: [square(0, 0).coordinates, square(0.5, 0).coordinates],
  }
  assert.equal(aoiHasOverlappingPolygons([multi]), true)
})

test('solo Point/MultiPoint: nessun controllo overlap', () => {
  const points: AoiGeometry[] = [
    { type: 'Point', coordinates: [10, 20] },
    { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] },
  ]
  assert.equal(aoiHasOverlappingPolygons(points), false)
})

test('PAS-18 soft-warn copy menziona unione automatica', () => {
  assert.match(POLYGON_OVERLAP_ERROR, /SOVRAPPOSIZIONE POLIGONI/i)
  assert.match(POLYGON_OVERLAP_ERROR, /unione automatica/i)
  assert.match(POLYGON_OVERLAP_AUTO_UNION_NOTE, /doppio conteggio/i)
})
