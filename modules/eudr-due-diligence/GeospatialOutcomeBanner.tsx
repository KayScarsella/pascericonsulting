/**
 * Banner dominante per l’esito geospaziale (consiglio operatore).
 * Primario forte; metriche / nota legale / advisory restano sotto e più quieti.
 */

import type { ReactNode } from 'react'
import type { ResolvedGeospatialOutcome } from './geospatialOutcome'
import type { GeospatialOutcomeTone } from './constants/geospatial-outcomes'

function bannerClass(tone: GeospatialOutcomeTone): string {
  switch (tone) {
    case 'danger':
      return 'rounded-xl border-2 border-red-400 bg-red-50 px-4 py-3.5 text-red-950 shadow-sm'
    case 'warning':
      return 'rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3.5 text-amber-950 shadow-sm'
    case 'ok':
      return 'rounded-xl border-2 border-emerald-400 bg-emerald-50 px-4 py-3.5 text-emerald-950 shadow-sm'
    default:
      return 'rounded-xl border-2 border-slate-400 bg-slate-50 px-4 py-3.5 text-slate-900 shadow-sm'
  }
}

type Props = {
  outcome: ResolvedGeospatialOutcome
  /** Es. «criterio mitigato» sul risultato questionario — sotto il primario, non al suo posto. */
  footnote?: string
  /** Dettagli extra (tipi foresta, fonte dati) già quieti. */
  children?: ReactNode
}

export function GeospatialOutcomeBanner({ outcome, footnote, children }: Props) {
  return (
    <div className="space-y-2">
      <div className={bannerClass(outcome.tone)} role="status">
        <p className="text-[11px] font-bold uppercase tracking-wider opacity-90">
          Esito geospaziale · {outcome.label}
        </p>
        <p className="mt-1 text-base md:text-lg font-bold leading-snug">{outcome.primary}</p>
        {footnote ? <p className="mt-2 text-sm font-medium opacity-90">{footnote}</p> : null}
      </div>
      {outcome.secondary ? (
        <p className="text-xs text-slate-500 leading-relaxed">{outcome.secondary}</p>
      ) : null}
      <p className="text-[11px] leading-relaxed text-slate-500">{outcome.legalNotice}</p>
      {children}
    </div>
  )
}
