import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ANALYSIS_SLOT_BUDGET,
  MAP_RESERVE,
  PROJECT_CONCURRENT_LIMIT,
  REDUCE_PIECE_SLOT_COST,
  SAFETY_MARGIN,
  createProcessSlotLedger,
  resetProcessSlotLedger,
  setProcessSlotLedger,
  withEarthEngineSlot,
} from './slotLedger'

test('il budget analisi parte da 24 slot', () => {
  assert.equal(PROJECT_CONCURRENT_LIMIT, 40)
  assert.equal(MAP_RESERVE, 8)
  assert.equal(SAFETY_MARGIN, 4)
  assert.equal(ANALYSIS_SLOT_BUDGET, 24)
  const ledger = createProcessSlotLedger()
  assert.equal(ledger.estimateFree(), 24)
})

test('con 24 slot analisi il settimo pezzo reduce aspetta; al rilascio di 4 slot parte', async () => {
  const ledger = createProcessSlotLedger()
  for (let piece = 0; piece < 6; piece++) {
    assert.equal(ledger.tryAcquire(REDUCE_PIECE_SLOT_COST, 'analysis'), true)
  }
  assert.equal(ledger.estimateFree(), 0)
  assert.equal(ledger.tryAcquire(REDUCE_PIECE_SLOT_COST, 'analysis'), false)

  let acquired = false
  const waiting = ledger.acquire(REDUCE_PIECE_SLOT_COST, 'analysis').then(() => {
    acquired = true
  })
  await Promise.resolve()
  assert.equal(acquired, false)

  ledger.release(REDUCE_PIECE_SLOT_COST, 'analysis')
  await waiting
  assert.equal(acquired, true)
  assert.equal(ledger.estimateFree(), 0)
})

test('la mappa può usare la riserva mentre l’analisi è al budget', () => {
  const ledger = createProcessSlotLedger()
  assert.equal(ledger.tryAcquire(ANALYSIS_SLOT_BUDGET, 'analysis'), true)
  assert.equal(ledger.tryAcquire(1, 'analysis'), false)
  assert.equal(ledger.tryAcquire(MAP_RESERVE, 'map'), true)
})

test('withEarthEngineSlot rilascia lo slot anche in errore', async () => {
  const ledger = createProcessSlotLedger()
  setProcessSlotLedger(ledger)
  try {
    await assert.rejects(
      () =>
        withEarthEngineSlot('analysis', async () => {
          throw new Error('boom')
        }),
      /boom/
    )
    assert.equal(ledger.estimateFree(), ANALYSIS_SLOT_BUDGET)
  } finally {
    resetProcessSlotLedger()
  }
})
