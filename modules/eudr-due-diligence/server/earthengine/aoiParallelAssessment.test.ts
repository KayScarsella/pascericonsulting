import test from 'node:test'
import assert from 'node:assert/strict'
import type { AoiGeometry } from '../../prepareAoiGeometry'
import {
  collectPlantedInBatchOrder,
  collectSubtypesInBatchOrder,
  emptyBatchSums,
  foldBatchSumsInOrder,
  isEarthEngineSlotExhaustion,
  mergeSums,
  type BatchSums,
} from './runEudrAoiAssessment'

function sums(areaM2: number, band: string, count: number): BatchSums {
  return {
    areaM2,
    histAll: { [band]: count },
    forestM2: areaM2 / 2,
    histRefined: { [band]: count - 1 },
  }
}

function square(x: number): AoiGeometry {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [x, -33],
        [x + 0.01, -33],
        [x + 0.01, -32.99],
        [x, -32.99],
        [x, -33],
      ],
    ],
  }
}

test('un solo batch: la somma ordinata coincide con il percorso sequenziale', () => {
  const only = sums(12.5, '21', 4)
  const sequential = mergeSums(emptyBatchSums(), only)
  assert.deepEqual(foldBatchSumsInOrder([only]), sequential)
})

test('più batch: mergeSums segue l’ordine dei batch anche se le risposte arrivano dopo', () => {
  const parts = [sums(1, '21', 2), sums(1, '22', 3), sums(1e16, '23', 4)]
  let sequential = emptyBatchSums()
  for (const part of parts) sequential = mergeSums(sequential, part)

  const arrived: BatchSums[] = []
  arrived[2] = parts[2]
  arrived[0] = parts[0]
  arrived[1] = parts[1]

  const ordered = foldBatchSumsInOrder(arrived)
  assert.equal(ordered.areaM2, sequential.areaM2)
  assert.deepEqual(ordered.histAll, sequential.histAll)
  assert.deepEqual(ordered.histRefined, sequential.histRefined)

  const arrivalOrder = mergeSums(mergeSums(parts[2], parts[0]), parts[1])
  assert.notEqual(arrivalOrder.areaM2, sequential.areaM2)
})

test('subtypes: al fallimento del batch k restano solo i batch precedenti', async () => {
  const batches = [[square(-56)], [square(-55.9)], [square(-55.8)]]
  const seen: number[] = []
  const result = await collectSubtypesInBatchOrder(batches, async (batch) => {
    const index = batches.indexOf(batch)
    seen.push(index)
    if (index === 1) throw new Error('subtypes batch 1')
    return { '1': index + 1 }
  })
  // The concurrent worker may start the next batch before observing the failure.
  assert.deepEqual(seen.slice(0, 2), [0, 1])
  assert.equal(result.ok, false)
  assert.equal(result.error, 'subtypes batch 1')
  assert.deepEqual(result.counts, { '1': 1 })
})

test('planted: al primo fallimento il conteggio torna a 0', async () => {
  const batches = [[square(-56)], [square(-55.9)], [square(-55.8)]]
  const seen: number[] = []
  const result = await collectPlantedInBatchOrder(batches, async (batch) => {
    const index = batches.indexOf(batch)
    seen.push(index)
    if (index === 1) throw new Error('planted fail')
    return 7
  })
  // The concurrent worker may start the next batch before observing the failure.
  assert.deepEqual(seen.slice(0, 2), [0, 1])
  assert.equal(result.ok, false)
  assert.equal(result.pixels, 0)
})

test('429 e aggregazioni concorrenti sono esaurimento slot', () => {
  assert.equal(isEarthEngineSlotExhaustion(new Error('Too many concurrent aggregations')), true)
  assert.equal(isEarthEngineSlotExhaustion(new Error('HTTP 429')), true)
  assert.equal(isEarthEngineSlotExhaustion(new Error('User memory limit exceeded')), false)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

test('planted: due batch alla volta e somma nell’ordine originale', async () => {
  const batches = [0, 1, 2, 3].map((i) => [square(-56 + i * 0.1)])
  const gates = batches.map(() => deferred<number>())
  const seen: number[] = []
  const running = collectPlantedInBatchOrder(batches, (batch) => {
    const index = batches.indexOf(batch)
    seen.push(index)
    return gates[index].promise
  })

  await flush()
  assert.deepEqual(seen, [0, 1])
  gates[1].resolve(1e16)
  await flush()
  assert.deepEqual(seen, [0, 1, 2])
  gates[2].resolve(-1e16)
  await flush()
  assert.deepEqual(seen, [0, 1, 2, 3])
  gates[3].resolve(0)
  gates[0].resolve(1)

  // Sequential order: (1 + 1e16) - 1e16 = 0.
  assert.deepEqual(await running, { pixels: 0, ok: true })
})

test('subtypes: errore del primo batch in ordine e attesa delle richieste avviate', async () => {
  const batches = [0, 1, 2, 3].map((i) => [square(-56 + i * 0.1)])
  const gates = batches.map(() => deferred<Record<string, number>>())
  const seen: number[] = []
  let finished = false
  const running = collectSubtypesInBatchOrder(batches, (batch) => {
    const index = batches.indexOf(batch)
    seen.push(index)
    return gates[index].promise
  }).then((result) => {
    finished = true
    return result
  })

  await flush()
  gates[0].resolve({ '1': 5 })
  await flush()
  assert.deepEqual(seen, [0, 1, 2])

  gates[2].reject(new Error('later batch'))
  await flush()
  assert.equal(finished, false)
  assert.deepEqual(seen, [0, 1, 2])

  gates[1].reject(new Error('earlier batch'))
  assert.deepEqual(await running, {
    counts: { '1': 5 },
    ok: false,
    error: 'earlier batch',
  })
  assert.deepEqual(seen, [0, 1, 2])
})

test('planted: un errore attende il batch concorrente e azzera il conteggio', async () => {
  const batches = [0, 1, 2].map((i) => [square(-56 + i * 0.1)])
  const gates = batches.map(() => deferred<number>())
  const seen: number[] = []
  let finished = false
  const running = collectPlantedInBatchOrder(batches, (batch) => {
    const index = batches.indexOf(batch)
    seen.push(index)
    return gates[index].promise
  }).then((result) => {
    finished = true
    return result
  })

  gates[0].reject(new Error('planted fail'))
  await flush()
  assert.equal(finished, false)
  gates[1].resolve(9)
  assert.deepEqual(await running, { pixels: 0, ok: false })
  assert.deepEqual(seen, [0, 1])
})
