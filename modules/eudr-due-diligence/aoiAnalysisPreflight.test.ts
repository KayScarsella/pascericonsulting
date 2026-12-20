import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AOI_PREFLIGHT_MAX_BBOX_KM2,
  AOI_PREFLIGHT_MAX_DISSOLVE_PARTS,
  AOI_PREFLIGHT_MAX_FEATURES,
  AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE,
  aoiPreflightRejectMessage,
  aoiScalePreflightWarning,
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
  assert.equal(aoiScalePreflightWarning(geometries), null)
})

test('preflight multi-paese: messaggio un paese alla volta', () => {
  // Cile + Argentina (oltre le Ande)
  const geometries = [square(-71.5, -35.5), square(-64.0, -34.5)]
  const message = aoiPreflightRejectMessage(geometries)
  assert.equal(message, AOI_PREFLIGHT_MULTI_COUNTRY_MESSAGE)
  assert.match(message!, /un paese alla volta/)
  assert.match(message!, /stesso paese\/stato/)
})

test('preflight scala: troppe particelle → avviso, non rifiuto', () => {
  const geometries = Array.from({ length: AOI_PREFLIGHT_MAX_FEATURES + 1 }, (_, i) =>
    square(-71.5 + (i % 20) * 0.001, -35.5 + Math.floor(i / 20) * 0.001)
  )
  assert.equal(aoiPreflightRejectMessage(geometries), null)
  const warning = aoiScalePreflightWarning(geometries)
  assert.ok(warning)
  assert.match(warning!, new RegExp(`${AOI_PREFLIGHT_MAX_FEATURES + 1} particelle`))
  assert.match(warning!, new RegExp(`soglia ${AOI_PREFLIGHT_MAX_FEATURES}`))
  assert.match(warning!, /5 minuti/)
  assert.match(warning!, /possa fallire/)
  assert.match(warning!, /Conferma per avviare comunque l'analisi/)
})

test('preflight scala: troppe parti MultiPolygon → avviso, non rifiuto', () => {
  const geometry: AoiGeometry = {
    type: 'MultiPolygon',
    coordinates: Array.from({ length: AOI_PREFLIGHT_MAX_DISSOLVE_PARTS + 1 }, (_, i) =>
      square(-71.5 + (i % 20) * 0.001, -35.5 + Math.floor(i / 20) * 0.001).coordinates
    ),
  }
  assert.equal(aoiPreflightRejectMessage([geometry]), null)
  const warning = aoiScalePreflightWarning([geometry])
  assert.ok(warning)
  assert.match(warning!, new RegExp(`${AOI_PREFLIGHT_MAX_DISSOLVE_PARTS + 1} parti poligonali`))
  assert.match(warning!, new RegExp(`soglia ${AOI_PREFLIGHT_MAX_DISSOLVE_PARTS}`))
  assert.match(warning!, /5 minuti/)
})

test('preflight scala: bbox sparsa sopra soglia → avviso, non rifiuto', () => {
  // Due punti lontani ma entrambi in Cile (nord/sud) → un paese, bbox grande
  const geometries = [square(-70.0, -23.0), square(-72.0, -40.0)]
  assert.equal(aoiPreflightRejectMessage(geometries), null)
  const warning = aoiScalePreflightWarning(geometries)
  assert.ok(warning)
  assert.match(warning!, /bbox ~\d+ km²/)
  assert.match(warning!, new RegExp(`soglia ${AOI_PREFLIGHT_MAX_BBOX_KM2} km²`))
  assert.match(warning!, /5 minuti/)
  assert.ok(AOI_PREFLIGHT_MAX_BBOX_KM2 > 0)
})
