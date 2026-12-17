import test from 'node:test'
import assert from 'node:assert/strict'
import { aoiCountryIsos, aoiSpansMultipleCountries } from './aoiCountryCoverage'
import type { AoiGeometry } from './prepareAoiGeometry'

function square(x: number, y: number, size = 0.05): AoiGeometry {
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

test('centroidi in Cile → un solo paese', () => {
  const geometries = [square(-71.5, -35.5), square(-71.2, -35.8)]
  const isos = aoiCountryIsos(geometries)
  assert.deepEqual(isos, ['CHL'])
  assert.equal(aoiSpansMultipleCountries(geometries), false)
})

test('centroidi Cile + Argentina → multi-paese', () => {
  const geometries = [square(-71.5, -35.5), square(-64.0, -34.5)]
  assert.equal(aoiSpansMultipleCountries(geometries), true)
  const isos = aoiCountryIsos(geometries)
  assert.ok(isos.includes('CHL'))
  assert.ok(isos.includes('ARG'))
})
