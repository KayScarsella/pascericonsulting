export type RoutePerfMetrics = {
  tab: string
  queryCount: number
  durationMs: number
  authMs?: number
  dbMs?: number
  storageMs?: number
  phasesMs?: Record<string, number>
}

export function isPerfDebugEnabled(): boolean {
  return (
    process.env.PERF_DEBUG === "1" ||
    process.env.VERCEL_ENV === "preview" ||
    process.env.NODE_ENV === "development"
  )
}

/** Logs structured perf metrics to Vercel function logs when PERF_DEBUG=1 or on preview. */
export function logRoutePerf(route: string, metrics: RoutePerfMetrics) {
  if (!isPerfDebugEnabled()) return

  const extras = [
    metrics.authMs != null ? `authMs=${metrics.authMs}` : null,
    metrics.dbMs != null ? `dbMs=${metrics.dbMs}` : null,
    metrics.storageMs != null ? `storageMs=${metrics.storageMs}` : null,
    ...Object.entries(metrics.phasesMs ?? {}).map(([phase, ms]) => `${phase}Ms=${ms}`),
  ]
    .filter(Boolean)
    .join(" ")

  console.info(
    `[perf] ${route} tab=${metrics.tab} queries=${metrics.queryCount} durationMs=${metrics.durationMs}${extras ? ` ${extras}` : ""}`
  )
}

/** Collects phase durations for one server action. Phase names must be static. */
export function createPhaseTimer(route: string, tab: string) {
  const started = Date.now()
  const phasesMs: Record<string, number> = {}
  let finished = false
  return {
    async measure<T>(phase: string, fn: () => PromiseLike<T>): Promise<T> {
      const start = Date.now()
      try {
        return await fn()
      } finally {
        phasesMs[phase] = (phasesMs[phase] ?? 0) + (Date.now() - start)
      }
    },
    finish() {
      if (finished) return
      finished = true
      if (!isPerfDebugEnabled()) return
      console.info(
        `[perf] ${route} tab=${tab} durationMs=${Date.now() - started}` +
          Object.entries(phasesMs).map(([phase, ms]) => ` ${phase}Ms=${ms}`).join("")
      )
    },
  }
}
