/**
 * Contatore di slot Earth Engine in memoria di processo.
 * Google non espone gli slot liberi: si stima il tetto di progetto e si tiene una
 * riserva per la mappa. Interfaccia sostituibile con un contatore condiviso.
 */

export const PROJECT_CONCURRENT_LIMIT = 40
export const MAP_RESERVE = 8
export const SAFETY_MARGIN = 4
/** Budget analisi del piano locale: 6 pezzi reduce × 4 getInfo. */
export const ANALYSIS_SLOT_BUDGET = 24
export const REDUCE_PIECE_SLOT_COST = 4

export type SlotKind = 'analysis' | 'map'

export interface SlotLedger {
  estimateFree(): number
  tryAcquire(slots: number, kind: SlotKind): boolean
  acquire(slots: number, kind: SlotKind): Promise<void>
  release(slots: number, kind: SlotKind): void
  waitForSlot(): Promise<void>
}

function capFor(kind: SlotKind): number {
  if (kind === 'map') return PROJECT_CONCURRENT_LIMIT - SAFETY_MARGIN
  return ANALYSIS_SLOT_BUDGET
}

export function createProcessSlotLedger(): SlotLedger {
  let inFlight = 0
  const waiters: Array<() => void> = []

  const notify = () => {
    const pending = waiters.splice(0, waiters.length)
    for (const waiter of pending) waiter()
  }

  const ledger: SlotLedger = {
    estimateFree() {
      return Math.max(0, ANALYSIS_SLOT_BUDGET - inFlight)
    },
    tryAcquire(slots: number, kind: SlotKind) {
      if (!Number.isInteger(slots) || slots <= 0) return false
      if (inFlight + slots > capFor(kind)) return false
      inFlight += slots
      return true
    },
    async acquire(slots: number, kind: SlotKind) {
      for (;;) {
        if (ledger.tryAcquire(slots, kind)) return
        await ledger.waitForSlot()
      }
    },
    release(slots: number, _kind: SlotKind) {
      if (!Number.isInteger(slots) || slots <= 0) return
      inFlight = Math.max(0, inFlight - slots)
      notify()
    },
    waitForSlot() {
      return new Promise((resolve) => {
        waiters.push(resolve)
      })
    },
  }

  return ledger
}

let processLedger: SlotLedger = createProcessSlotLedger()

export function getProcessSlotLedger(): SlotLedger {
  return processLedger
}

/** Sostituisce il ledger di processo. Serve ai test e, in seguito, al contatore condiviso. */
export function setProcessSlotLedger(ledger: SlotLedger): void {
  processLedger = ledger
}

export function resetProcessSlotLedger(): void {
  processLedger = createProcessSlotLedger()
}

export async function withEarthEngineSlot<T>(
  kind: SlotKind,
  work: () => Promise<T>
): Promise<T> {
  const ledger = getProcessSlotLedger()
  await ledger.acquire(1, kind)
  try {
    return await work()
  } finally {
    ledger.release(1, kind)
  }
}
