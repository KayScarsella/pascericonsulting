import test from 'node:test'
import assert from 'node:assert/strict'
import { runFifoReduceQueue } from './aoiReduceQueue'
import { REDUCE_PIECE_SLOT_COST, createProcessSlotLedger } from './slotLedger'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function occupyPiece(ledger: ReturnType<typeof createProcessSlotLedger>): void {
  for (let i = 0; i < REDUCE_PIECE_SLOT_COST; i++) {
    const ok = ledger.tryAcquire(1, 'analysis')
    assert.equal(ok, true)
  }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
}

function releasePiece(ledger: ReturnType<typeof createProcessSlotLedger>): void {
  for (let i = 0; i < REDUCE_PIECE_SLOT_COST; i++) {
    ledger.release(1, 'analysis')
  }
}

test('se gli slot coprono tutti i pendenti, partono tutti insieme', async () => {
  const ledger = createProcessSlotLedger()
  const started: number[] = []
  const gates = [deferred(), deferred(), deferred()]

  const run = runFifoReduceQueue(
    3,
    async (index) => {
      occupyPiece(ledger)
      started.push(index)
      await gates[index].promise
      releasePiece(ledger)
      return index * 10
    },
    { ledger }
  )

  await flush()
  assert.deepEqual(started, [0, 1, 2])
  gates[2].resolve()
  gates[0].resolve()
  gates[1].resolve()
  assert.deepEqual(await run, [0, 10, 20])
})

test('con 24 slot analisi il settimo pezzo aspetta e parte al rilascio di 4 slot', async () => {
  const ledger = createProcessSlotLedger()
  const started: number[] = []
  const gates = Array.from({ length: 7 }, () => deferred())

  const run = runFifoReduceQueue(
    7,
    async (index) => {
      occupyPiece(ledger)
      started.push(index)
      await gates[index].promise
      releasePiece(ledger)
      return index
    },
    { ledger }
  )

  await flush()
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5])
  assert.equal(started.includes(6), false)
  assert.equal(ledger.estimateFree(), 0)

  gates[0].resolve()
  await flush()
  assert.equal(started.includes(6), true)
  assert.deepEqual(started.slice(0, 6), [0, 1, 2, 3, 4, 5])

  for (const gate of gates) gate.resolve()
  assert.deepEqual(await run, [0, 1, 2, 3, 4, 5, 6])
})

test('un reduce fallito attende i pezzi in volo e non avvia quelli in coda', async () => {
  const ledger = createProcessSlotLedger()
  const started: number[] = []
  const gates = Array.from({ length: 7 }, () => deferred())

  const run = runFifoReduceQueue(
    7,
    async (index) => {
      occupyPiece(ledger)
      started.push(index)
      if (index === 1) {
        releasePiece(ledger)
        throw new Error('JRC GFC2020 non disponibile: batch fallito')
      }
      await gates[index].promise
      releasePiece(ledger)
      return index
    },
    { ledger }
  )

  await flush()
  assert.equal(started.includes(1), true)
  assert.equal(started.includes(6), false)

  gates[0].resolve()
  for (let i = 2; i < 6; i++) gates[i].resolve()

  await assert.rejects(run, /JRC GFC2020 non disponibile: batch fallito/)
  assert.equal(started.includes(6), false)
})

test('più errori restituiscono quello del primo batch in ordine', async () => {
  const ledger = createProcessSlotLedger()
  const gates = [deferred(), deferred(), deferred()]
  const run = runFifoReduceQueue(
    3,
    async (index) => {
      await gates[index].promise
      if (index === 0) throw new Error('batch 0')
      if (index === 2) throw new Error('batch 2')
      return index
    },
    { ledger }
  )
  const rejected = assert.rejects(run, /batch 0/)
  gates[2].resolve()
  await flush()
  gates[0].resolve()
  gates[1].resolve()
  await rejected
})
