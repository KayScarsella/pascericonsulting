import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeEudrExpiryDate,
  resolveEudrExpiryDate,
} from '@/lib/eudr-risk-calculator'

test('computeEudrExpiryDate: open + 12 months (not today)', () => {
  assert.equal(computeEudrExpiryDate('2024-03-15T10:00:00.000Z'), '2025-03-15')
})

test('resolveEudrExpiryDate: null when non accettabile', () => {
  assert.equal(
    resolveEudrExpiryDate({
      isAccettabile: false,
      openedAt: '2024-01-01T00:00:00.000Z',
      existingExpiry: '2025-01-01',
    }),
    null
  )
})

test('resolveEudrExpiryDate: preserves existing expiry once set', () => {
  assert.equal(
    resolveEudrExpiryDate({
      isAccettabile: true,
      openedAt: '2024-06-01T00:00:00.000Z',
      existingExpiry: '2025-01-10',
    }),
    '2025-01-10'
  )
})

test('resolveEudrExpiryDate: first set from open date + 12 months', () => {
  assert.equal(
    resolveEudrExpiryDate({
      isAccettabile: true,
      openedAt: '2023-11-20T12:00:00.000Z',
    }),
    '2024-11-20'
  )
})
