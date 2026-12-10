import test from 'node:test'
import assert from 'node:assert/strict'
import { HANSEN_LAST_LOSS_CALENDAR_YEAR } from '../constants/hansen-version'
import {
  isHansenLossYearRed,
  resolveHansenMapClassification,
} from './hansenMapClassification'

test('taglio entro catalogo Hansen → dual class (rosso ≥ anno taglio)', () => {
  const c = resolveHansenMapClassification('2024-01-01')
  assert.equal(c.mode, 'dual')
  if (c.mode !== 'dual') return
  assert.equal(c.cutBand, 24)
  assert.equal(isHansenLossYearRed(2023, c), false)
  assert.equal(isHansenLossYearRed(2024, c), true)
})

test('taglio 2026 (oltre Hansen) → tendenza-dual con rosso = ultimo anno Hansen', () => {
  const c = resolveHansenMapClassification('2026')
  assert.equal(c.mode, 'tendenza-dual')
  if (c.mode !== 'tendenza-dual') return
  assert.equal(c.lastBand, HANSEN_LAST_LOSS_CALENDAR_YEAR - 2000)
  assert.equal(isHansenLossYearRed(2023, c), false)
  assert.equal(isHansenLossYearRed(HANSEN_LAST_LOSS_CALENDAR_YEAR, c), true)
  assert.equal(isHansenLossYearRed(2026, c), false)
})

test('taglio 2025 → tendenza-dual (non year-gradient senza rosso)', () => {
  const c = resolveHansenMapClassification('2025-06-15')
  assert.equal(c.mode, 'tendenza-dual')
})

test('senza data taglio → year-gradient', () => {
  assert.equal(resolveHansenMapClassification(null).mode, 'year-gradient')
  assert.equal(resolveHansenMapClassification('').mode, 'year-gradient')
})
