import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AOI_PREFLIGHT_MAX_BBOX_KM2,
  AOI_PREFLIGHT_MAX_FEATURES,
  AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE,
  aoiPreflightRejectMessage,
  aoiScalePreflightMessage,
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

test('preflight ok per AOI compatta sotto soglia (un paese)', () => {
  // Centro Cile: un solo paese, bbox piccola
  const geometries = Array.from({ length: 10 }, (_, i) => square(-71.5 + i * 0.01, -35.5))
  assert.equal(aoiPreflightRejectMessage(geometries), null)
})

test('preflight multi-paese: messaggio un paese alla volta', () => {
  // Cile + Argentina (oltre le Ande)
  const geometries = [square(-71.5, -35.5), square(-64.0, -34.5)]
  const message = aoiPreflightRejectMessage(geometries)
  assert.equal(message, AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE)
  assert.match(message!, /un paese alla volta/)
  assert.match(message!, /stesso paese\/stato/)
})

test('preflight scala: troppe particelle con messaggio paese/area compatta', () => {
  const geometries = Array.from({ length: AOI_PREFLIGHT_MAX_FEATURES + 1 }, (_, i) =>
    square(-71.5 + (i % 20) * 0.001, -35.5 + Math.floor(i / 20) * 0.001)
  )
  const message = aoiPreflightRejectMessage(geometries)
  assert.ok(message)
  assert.notEqual(message, AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE)
  assert.match(message!, /un paese alla volta e su un'area compatta/)
  assert.match(message!, /stesso paese\/stato/)
  assert.match(message!, new RegExp(`${AOI_PREFLIGHT_MAX_FEATURES + 1} particelle`))
  assert.ok(message!.startsWith(aoiScalePreflightMessage(1, 1).slice(0, 60)))
})

test('preflight scala: bbox sparsa sopra soglia', () => {
  // Due punti lontani ma entrambi in Cile (nord/sud) → un paese, bbox grande
  const geometries = [square(-70.0, -23.0), square(-72.0, -40.0)]
  const message = aoiPreflightRejectMessage(geometries)
  assert.ok(message)
  assert.notEqual(message, AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE)
  assert.match(message!, /bbox ~\d+ km²/)
  assert.match(message!, /area compatta/)
  assert.ok(AOI_PREFLIGHT_MAX_BBOX_KM2 > 0)
})
