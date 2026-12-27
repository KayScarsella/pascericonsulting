/**
 * Coda FIFO dei pezzi reduce. Si inviano tutti i pendenti solo se gli slot
 * stimati coprono analisi e riserva mappa; altrimenti solo ciò che entra.
 * I pezzi già avviati restano prenotati finché non finiscono, così un rilascio
 * interno non fa partire il pezzo successivo prima di un fallimento.
 */

import {
  ANALYSIS_SLOT_BUDGET,
  REDUCE_PIECE_SLOT_COST,
  getProcessSlotLedger,
  type SlotLedger,
} from './slotLedger'

export type ReduceQueueOptions = {
  ledger?: SlotLedger
  pieceCost?: number
}

export async function runFifoReduceQueue<T>(
  pieceCount: number,
  runPiece: (index: number) => Promise<T>,
  options: ReduceQueueOptions = {}
): Promise<T[]> {
  if (pieceCount <= 0) return []

  const ledger = options.ledger ?? getProcessSlotLedger()
  const pieceCost = options.pieceCost ?? REDUCE_PIECE_SLOT_COST
  const results: T[] = new Array(pieceCount)
  let nextIndex = 0
  let active = 0
  let firstError: unknown = null
  let firstErrorIndex = Infinity
  let settled = false
  let waiting = false

  const dispatchFree = () => {
    const reserved = active * pieceCost
    const byReservation = Math.max(0, ANALYSIS_SLOT_BUDGET - reserved)
    return Math.min(ledger.estimateFree() + reserved, byReservation)
  }

  return await new Promise<T[]>((resolve, reject) => {
    const finishIfIdle = () => {
      if (settled || active > 0) return
      if (firstError) {
        settled = true
        reject(firstError)
        return
      }
      if (nextIndex >= pieceCount) {
        settled = true
        resolve(results)
      }
    }

    const pump = () => {
      if (settled) return
      waiting = false
      if (!firstError) {
        const pending = pieceCount - nextIndex
        const pendingSlots = pending * pieceCost
        const free = dispatchFree()
        let toSend = 0
        if (free >= pieceCost) {
          if (free >= pendingSlots) toSend = pending
          else toSend = Math.min(pending, Math.floor(free / pieceCost))
        }
        while (toSend > 0 && nextIndex < pieceCount) {
          const index = nextIndex
          nextIndex += 1
          active += 1
          toSend -= 1
          void runPiece(index).then(
            (value) => {
              results[index] = value
              active -= 1
              pump()
            },
            (error) => {
              // Preserve the error that sequential processing would have returned.
              if (index < firstErrorIndex) {
                firstErrorIndex = index
                firstError = error
              }
              active -= 1
              pump()
            }
          )
        }
      }

      finishIfIdle()
      if (
        !settled &&
        !firstError &&
        active === 0 &&
        nextIndex < pieceCount &&
        dispatchFree() < pieceCost
      ) {
        if (!waiting) {
          waiting = true
          void ledger.waitForSlot().then(() => {
            pump()
          })
        }
      }
    }

    pump()
  })
}
