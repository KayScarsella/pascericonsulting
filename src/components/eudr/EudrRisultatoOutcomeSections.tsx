import type { ReactNode } from "react"
import Link from "next/link"
import { AlertTriangle, CheckCircle, Shield } from "lucide-react"
import { RiskBarChart } from "@/components/RiskBarChart"
import { getEudrDdsDisplayLabel } from "@/lib/eudr-dds-determination"
import { RISK_THRESHOLD, type RiskCalculationResult } from "@/lib/eudr-risk-calculator"
import type { DdLastRunSnapshot } from "@/features/eudr-due-diligence/aoiRiskGate"
import { resolveGeospatialOutcomeFromSnapshot } from "@/features/eudr-due-diligence/geospatialOutcome"
import { GeospatialOutcomeBanner } from "@/features/eudr-due-diligence/GeospatialOutcomeBanner"
import type { EudrDdsType } from "@core/types/session"

export type EudrRisultatoOutcomeView = {
  isAccettabile: boolean
  displayOutcomeDescription: string
  ddsType: EudrDdsType
  result: RiskCalculationResult
  ddLastRunNormalized?: DdLastRunSnapshot
  aoiCriterionMitigated: boolean
  failingQuestions: RiskCalculationResult["details"]
  nomeOperazione: string
  sessionId: string
}

export function toEudrRisultatoOutcomeView(args: {
  result: RiskCalculationResult
  displayOutcomeDescription: string
  ddsType: EudrDdsType
  ddLastRunNormalized?: DdLastRunSnapshot
  aoiMitigated: boolean
  nomeOperazione: string
  sessionId: string
}): EudrRisultatoOutcomeView {
  const aoiEvidence = Boolean(args.ddLastRunNormalized?.triggers_non_accettabile)
  return {
    isAccettabile: args.result.outcome === "accettabile",
    displayOutcomeDescription: args.displayOutcomeDescription,
    ddsType: args.ddsType,
    result: args.result,
    ddLastRunNormalized: args.ddLastRunNormalized,
    aoiCriterionMitigated: aoiEvidence && args.aoiMitigated,
    failingQuestions: args.result.details.filter((d) => d.riskIndex > RISK_THRESHOLD),
    nomeOperazione: args.nomeOperazione,
    sessionId: args.sessionId,
  }
}

export function EudrRisultatoOutcomeSections({
  view,
  pdf,
}: {
  view: EudrRisultatoOutcomeView
  pdf: ReactNode
}) {
  const {
    isAccettabile,
    displayOutcomeDescription,
    ddsType,
    result,
    ddLastRunNormalized,
    aoiCriterionMitigated,
    failingQuestions,
    nomeOperazione,
    sessionId,
  } = view

  return (
    <>
      <div
        className={`relative overflow-hidden rounded-2xl border-2 p-8 mb-10 shadow-md ${
          isAccettabile
            ? "border-[#4a7c2e]/30 bg-gradient-to-br from-[#e8f5e2] via-white to-[#f0f8ec]"
            : "border-red-300/50 bg-gradient-to-br from-red-50 via-white to-orange-50/30"
        }`}
      >
        <div
          className={`absolute top-0 right-0 w-56 h-56 rounded-bl-full ${
            isAccettabile ? "bg-[#4a7c2e]/5" : "bg-red-500/5"
          }`}
        />
        <div className="relative flex items-start gap-5">
          <div
            className={`flex-shrink-0 p-4 rounded-2xl shadow-lg ${
              isAccettabile
                ? "bg-gradient-to-br from-[#4a7c2e] to-[#2d5016]"
                : "bg-gradient-to-br from-red-500 to-red-700"
            }`}
          >
            {isAccettabile ? (
              <CheckCircle className="w-8 h-8 text-white" />
            ) : (
              <AlertTriangle className="w-8 h-8 text-white" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p
              className={`text-xs font-bold uppercase tracking-wider mb-1 ${
                isAccettabile ? "text-[#4a7c2e]" : "text-red-600"
              }`}
            >
              Esito Analisi EUDR
            </p>
            <h1 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight">
              {isAccettabile ? "Rischio Trascurabile" : "Rischio Non Trascurabile"}
            </h1>
            <p className="mt-2 text-slate-600 text-sm leading-relaxed max-w-2xl whitespace-pre-line">
              {displayOutcomeDescription}
            </p>
            <p className="mt-3">
              <span
                className={`inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-semibold ${
                  ddsType === "semplificata"
                    ? "border-[#4a7c2e]/30 bg-[#4a7c2e]/10 text-[#2d5016]"
                    : "border-slate-300 bg-slate-100 text-slate-700"
                }`}
              >
                {getEudrDdsDisplayLabel(ddsType)}
              </span>
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
              <div>
                <span className="text-slate-400 text-xs uppercase tracking-wide">Operazione</span>
                <p className="font-semibold text-[#3d2b1a]">{nomeOperazione}</p>
              </div>
              {result.expiryDate && (
                <div>
                  <span className="text-slate-400 text-xs uppercase tracking-wide">Scadenza</span>
                  <p className="font-semibold text-[#4a7c2e]">
                    {new Date(result.expiryDate).toLocaleDateString("it-IT")}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="absolute top-6 right-6 hidden md:block">
          <div
            className={`text-center rounded-xl px-4 py-2 shadow-sm border ${
              isAccettabile
                ? "bg-[#4a7c2e]/10 border-[#4a7c2e]/20"
                : "bg-red-50 border-red-200"
            }`}
          >
            <p className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
              Rischio Max
            </p>
            <p
              className={`text-2xl font-black ${
                isAccettabile ? "text-[#4a7c2e]" : "text-red-600"
              }`}
            >
              {result.overallRisk.toFixed(2)}
            </p>
          </div>
        </div>
      </div>

      {pdf}

      {ddLastRunNormalized && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 mb-10 shadow-sm">
          <GeospatialOutcomeBanner
            outcome={resolveGeospatialOutcomeFromSnapshot(ddLastRunNormalized)}
            footnote={
              aoiCriterionMitigated
                ? "Criterio mitigato sul questionario (indice 0,30): l’evidenza geospaziale del run resta documentata."
                : undefined
            }
          >
            {ddLastRunNormalized.cutting_date_iso &&
              /^\d{4}/.test(ddLastRunNormalized.cutting_date_iso) && (
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Legenda mappa Hansen: rosso = loss dall&apos;anno di taglio in poi (≥{" "}
                  {ddLastRunNormalized.cutting_date_iso.slice(0, 4)}); blu = 2021…anni precedenti al
                  taglio.
                </p>
              )}
            <p className="text-[11px] text-slate-400 font-mono">
              Run: {ddLastRunNormalized.run_id.slice(0, 8)}… · {ddLastRunNormalized.dataset_id}
            </p>
            {ddLastRunNormalized.triggers_non_accettabile &&
              ddLastRunNormalized.reasons?.length > 0 && (
                <details className="rounded-md border border-slate-200 bg-slate-50/80 p-2.5 text-[11px] text-slate-600">
                  <summary className="cursor-pointer font-medium text-slate-500">
                    Dettaglio evidenze gate
                  </summary>
                  <ul className="mt-2 list-disc list-inside space-y-1">
                    {ddLastRunNormalized.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </details>
              )}
            {!ddLastRunNormalized.triggers_non_accettabile &&
              ddLastRunNormalized.advisory_notes &&
              ddLastRunNormalized.advisory_notes.length > 0 && (
                <details className="rounded-md border border-slate-200 bg-slate-50/80 p-2.5 text-[11px] text-slate-600">
                  <summary className="cursor-pointer font-medium text-slate-500">
                    Note advisory
                  </summary>
                  <ul className="mt-2 list-disc list-inside space-y-1">
                    {ddLastRunNormalized.advisory_notes
                      .filter((n) => n !== ddLastRunNormalized.legal_notice)
                      .map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                  </ul>
                </details>
              )}
          </GeospatialOutcomeBanner>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-6 md:p-8 mb-10">
        <h2 className="text-lg font-bold text-[#3d2b1a] mb-6">Grafico dei Rischi</h2>
        <RiskBarChart details={result.details} overallRisk={result.overallRisk} />
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden mb-10">
        <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between">
          <h2 className="text-lg font-bold text-[#3d2b1a]">Dettaglio Indici di Rischio</h2>
          {failingQuestions.length > 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-50 text-red-700 text-xs font-semibold border border-red-200">
              <AlertTriangle className="w-3.5 h-3.5" />
              {failingQuestions.length}{" "}
              {failingQuestions.length === 1 ? "criterio critico" : "criteri critici"}
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-[#fcfaf7] text-left">
                <th className="px-6 py-3 text-xs font-bold uppercase tracking-wider text-[#967635]/70">
                  #
                </th>
                <th className="px-6 py-3 text-xs font-bold uppercase tracking-wider text-[#967635]/70">
                  Criterio
                </th>
                <th className="px-6 py-3 text-xs font-bold uppercase tracking-wider text-[#967635]/70 text-center">
                  Risposta
                </th>
                <th className="px-6 py-3 text-xs font-bold uppercase tracking-wider text-[#967635]/70 text-right">
                  Indice
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.details.map((d, i) => {
                const isFailing = d.riskIndex > RISK_THRESHOLD
                const riskColor =
                  d.riskIndex <= RISK_THRESHOLD
                    ? "text-[#4a7c2e] bg-[#4a7c2e]/10"
                    : d.riskIndex <= 0.6
                      ? "text-amber-700 bg-amber-50"
                      : "text-red-700 bg-red-50"
                return (
                  <tr
                    key={d.questionId}
                    className={`transition-colors ${
                      isFailing
                        ? "bg-red-50/60 hover:bg-red-50 border-l-4 border-l-red-400"
                        : "hover:bg-slate-50/50"
                    }`}
                  >
                    <td className="px-6 py-4 text-slate-400 font-mono text-xs">{i + 1}</td>
                    <td className="px-6 py-4 text-slate-700 max-w-md">
                      <div className="flex items-center gap-2">
                        {isFailing && (
                          <AlertTriangle className="w-4 h-4 text-red-500 flex-shrink-0" />
                        )}
                        <p
                          className={`font-medium leading-relaxed ${isFailing ? "text-red-900" : ""}`}
                        >
                          {d.label}
                        </p>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-center">
                      <span
                        className={`text-xs font-mono uppercase ${isFailing ? "text-red-600 font-semibold" : "text-slate-500"}`}
                      >
                        {d.answerLabel || "—"}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <span
                        className={`inline-flex px-2.5 py-1 rounded-lg text-xs font-bold ${riskColor}`}
                      >
                        {d.riskIndex.toFixed(2)}
                      </span>
                    </td>
                  </tr>
                )
              })}
              <tr
                className={`font-bold ${isAccettabile ? "bg-[#e8f5e2]/50" : "bg-red-50/50"}`}
              >
                <td className="px-6 py-4" />
                <td className="px-6 py-4 text-[#3d2b1a] text-base" colSpan={2}>
                  Rischio complessivo di fornitura (MAX)
                </td>
                <td className="px-6 py-4 text-right">
                  <span
                    className={`inline-flex px-3 py-1.5 rounded-lg text-sm font-black ${
                      isAccettabile
                        ? "bg-[#4a7c2e] text-white"
                        : "bg-red-600 text-white"
                    }`}
                  >
                    {result.overallRisk.toFixed(2)}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {!isAccettabile && failingQuestions.length > 0 && (
        <div className="rounded-2xl border-2 border-dashed border-red-200 bg-gradient-to-r from-red-50/50 to-orange-50/30 p-6 mb-10">
          <div className="flex items-center gap-4">
            <div className="flex-shrink-0 p-3 bg-gradient-to-br from-red-500 to-red-700 rounded-xl shadow-md">
              <Shield className="w-6 h-6 text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="text-lg font-bold text-red-900">Azioni di mitigazione richieste</h3>
              <p className="text-sm text-red-700/80 mt-1">
                {failingQuestions.length}{" "}
                {failingQuestions.length === 1
                  ? "criterio non supera"
                  : "criteri non superano"}{" "}
                la soglia di rischio. Avvia la mitigazione per aggiornare le risposte.
              </p>
            </div>
            <Link
              href={`/EUDR/mitigazione?session_id=${sessionId}`}
              className="flex-shrink-0 inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white font-semibold rounded-xl shadow-md transition-all text-sm"
            >
              <Shield className="w-4 h-4" />
              Avvia Mitigazione
            </Link>
          </div>
        </div>
      )}
    </>
  )
}
