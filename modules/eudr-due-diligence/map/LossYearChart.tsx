'use client'

import type { LossYearHistogram } from '../types/due-diligence-run'
import { COLOR_POST_CUT, COLOR_POST_EU_ONLY } from '../constants/hansen-visual'
import { HANSEN_LAST_LOSS_CALENDAR_YEAR } from '../constants/hansen-version'
import {
  isHansenLossYearRed,
  parseCuttingCalendarYear,
  resolveHansenMapClassification,
} from './hansenMapClassification'

/** Cut-off EUDR: loss rilevante dal 2021 in poi; rosso = dall'anno di taglio in poi (≥). */
const EUDR_MIN_YEAR = 2021

type Props = {
  histogram: LossYearHistogram
  cuttingDateIso?: string | null
}

function lossyearBandToCalendarYear(bandValue: number): number {
  if (bandValue >= 1 && bandValue <= 99) return 2000 + bandValue
  return bandValue
}

/**
 * Solo grafico + legenda colori (incl. tendenza-dual da #15).
 * L’esito operatore è un unico banner in EmbeddedDueDiligenceBlock
 * (resolveGeospatialOutcome) — niente messaggio duplicato qui.
 */
export function LossYearChart({ histogram, cuttingDateIso }: Props) {
  const cuttingYear = parseCuttingCalendarYear(cuttingDateIso ?? undefined)
  const classification = resolveHansenMapClassification(cuttingDateIso)

  const allFromEudr = Object.entries(histogram)
    .map(([key, count]) => {
      const bandVal = Number(key)
      const calendarYear = lossyearBandToCalendarYear(bandVal)
      return { bandVal, calendarYear, count: Number(count) || 0 }
    })
    .filter((e) => e.bandVal > 0 && e.count > 0 && e.calendarYear >= EUDR_MIN_YEAR)
    .sort((a, b) => a.calendarYear - b.calendarYear)

  const entries = allFromEudr

  if (entries.length === 0) {
    return (
      <div className="rounded-lg border border-emerald-100 bg-emerald-50/50 p-4 text-sm text-emerald-900">
        <p className="font-medium">Nessuna perdita Hansen dal 2021 in poi nell&apos;AOI</p>
        <p className="mt-1 text-emerald-800/90 text-xs">
          Nessun pixel negli anni {EUDR_MIN_YEAR}+
          {cuttingYear != null ? ` (data di taglio ${cuttingYear})` : ''}.
        </p>
      </div>
    )
  }

  const maxCount = Math.max(...entries.map((e) => e.count), 1)
  const blues = ['#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#1e40af', '#172554'] as const

  if (cuttingYear == null || classification.mode === 'year-gradient') {
    return (
      <div className="space-y-3">
        <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
          <p className="text-sm font-semibold text-slate-800">Pixel di forest loss (Hansen)</p>
          <p className="text-xs text-slate-600 mt-1">
            Anni {EUDR_MIN_YEAR}–{HANSEN_LAST_LOSS_CALENDAR_YEAR} (run senza data taglio).
          </p>
        </div>
        <div className="flex flex-wrap gap-2 items-end">
          {entries.map(({ bandVal, calendarYear, count }, idx) => {
            const h = Math.max(6, (count / maxCount) * 100)
            return (
              <div key={bandVal} className="flex flex-col items-center gap-1">
                <div
                  className="w-7 rounded-t border border-black/10 shadow-sm"
                  style={{
                    height: h,
                    backgroundColor: blues[Math.min(idx, blues.length - 1)],
                  }}
                  title={`${calendarYear}: ${count} px`}
                />
                <span className="text-[10px] tabular-nums text-slate-700">{calendarYear}</span>
                <span className="text-[9px] text-slate-500 tabular-nums">{count}</span>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const tendenzaDual = classification.mode === 'tendenza-dual'
  const redLegendYear = tendenzaDual ? HANSEN_LAST_LOSS_CALENDAR_YEAR : cuttingYear

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <p className="text-sm font-semibold text-slate-800">
          Pixel Hansen —{' '}
          {tendenzaDual ? (
            <strong>rosso = ultimo anno Hansen ({HANSEN_LAST_LOSS_CALENDAR_YEAR})</strong>
          ) : (
            <strong>rosso dall&apos;anno {cuttingYear} in poi</strong>
          )}
        </p>
        <p className="text-xs text-slate-600 mt-1">
          {tendenzaDual ? (
            <>
              Taglio {cuttingYear} successivo al catalogo Hansen (fino al {HANSEN_LAST_LOSS_CALENDAR_YEAR}).{' '}
              <strong>Rosso</strong> = loss nell&apos;ultimo anno disponibile.{' '}
              <strong>Blu</strong> = {EUDR_MIN_YEAR}…{HANSEN_LAST_LOSS_CALENDAR_YEAR - 1}. Il significato
              EUDR è nel messaggio di esito a fianco.
            </>
          ) : (
            <>
              <strong>Blu</strong> = anni {EUDR_MIN_YEAR}…{cuttingYear - 1}. <strong>Rosso</strong> = ≥{' '}
              {cuttingYear}. Il significato EUDR è nel messaggio di esito a fianco (soglia 0,5 ha su
              foresta 2020).
            </>
          )}
        </p>
        <div className="mt-2 flex flex-wrap gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm" style={{ backgroundColor: COLOR_POST_EU_ONLY }} />
            Blu:{' '}
            {tendenzaDual
              ? `${EUDR_MIN_YEAR}…${HANSEN_LAST_LOSS_CALENDAR_YEAR - 1}`
              : `${EUDR_MIN_YEAR}…${cuttingYear > EUDR_MIN_YEAR ? cuttingYear - 1 : '—'}`}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm" style={{ backgroundColor: COLOR_POST_CUT }} />
            Rosso:{' '}
            {tendenzaDual ? `= ${redLegendYear} (tendenza)` : `≥ ${redLegendYear}`}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 items-end">
        {entries.map(({ bandVal, calendarYear, count }) => {
          const h = Math.max(6, (count / maxCount) * 100)
          const isRed = isHansenLossYearRed(calendarYear, classification)
          const barColor = isRed ? COLOR_POST_CUT : COLOR_POST_EU_ONLY
          const labelColor = isRed ? 'text-red-900' : 'text-blue-900'
          return (
            <div key={bandVal} className="flex flex-col items-center gap-1">
              <div
                className="w-7 rounded-t border border-black/10 shadow-sm"
                style={{ height: h, backgroundColor: barColor }}
                title={`${calendarYear}: ${count} px (~${((count * 900) / 10000).toFixed(2)} ha)`}
              />
              <span className={`text-[10px] tabular-nums font-bold ${labelColor}`}>{calendarYear}</span>
              <span className="text-[9px] text-slate-500 tabular-nums">{count}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
