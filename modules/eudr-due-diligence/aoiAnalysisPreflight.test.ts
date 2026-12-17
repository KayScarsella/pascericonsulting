import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AOI_PREFLIGHT_MAX_BBOX_KM2,
  AOI_PREFLIGHT_MAX_FEATURES,
  aoiPreflightRejectMessage,
} from './aoiAnalysisPreflight'
import type { AoiGeometry } from './prepareAoiGeometry'

function square(x: number, y: number, size = 0.01): AoiGeometry {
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

test('preflight ok per AOI compatta sotto soglia', () => {
  const geometries = Array.from({ length: 10 }, (_, i) => square(-56 + i * 0.01, -33))
  assert.equal(aoiPreflightRejectMessage(geometries), null)
})

test('preflight rifiuta troppe particelle con messaggio italiano', () => {
  const geometries = Array.from({ length: AOI_PREFLIGHT_MAX_FEATURES + 1 }, (_, i) =>
    square(-56 + (i % 20) * 0.001, -33 + Math.floor(i / 20) * 0.001)
  )
  const message = aoiPreflightRejectMessage(geometries)
  assert.ok(message)
  assert.match(message!, /troppo estesa o troppo frammentata/i)
  assert.match(message!, /Earth Engine/i)
  assert.match(message!, new RegExp(`${AOI_PREFLIGHT_MAX_FEATURES + 1} particelle`))
})

test('preflight rifiuta bbox sparsa sopra soglia S2', () => {
  const geometries = [square(-72, -36), square(-54, -34)]
  const message = aoiPreflightRejectMessage(geometries)
  assert.ok(message)
  assert.match(message!, /bbox ~\d+ km²/)
  assert.ok(AOI_PREFLIGHT_MAX_BBOX_KM2 > 0)
})
