import { Suspense } from "react"
import type { ComponentProps } from "react"
import { getEudrPageContext } from "@/lib/eudr-page-context"
import { type EudrCachedResponse, type EudrCachedSection } from "@/lib/eudr-cache"
import { getEudrSectionListPayload } from "@/lib/eudr-section-list-payload"
import { EUDR_TOOL_ID } from "@core/constants"
import { EUDR_PREFILL_VERSION } from "@/lib/eudr-question-ids"
import { redirect } from "next/navigation"
import { ShieldAlert, TreePine, FileText, ArrowLeft } from "lucide-react"
import Link from "next/link"
import { EudrRouteSkeleton } from "@/components/eudr/EudrRouteSkeleton"

import { SectionList } from "@/components/questions/SectionList"
import { processEudrValutazione, finalizeEudrAnalisi, saveAndFinalizeEudrAnalisi } from "@/actions/workflows"
import { resolveEudrWorkflowState } from "@/lib/eudr-workflow-state"
import { materializeEudrFinalPrefillForSession } from "@/actions/workflows/eudr-prefill"
import type { SessionMetadata } from "@core/types/session"

export default async function EudrValutazioneFinalePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const params = await searchParams
  const sessionId = params.session_id as string | undefined
  const { role, userId } = await getEudrPageContext()

  if (!role || role === "standard") {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-4">
        <div className="p-4 bg-amber-50 rounded-full">
          <ShieldAlert className="w-12 h-12 text-amber-600" />
        </div>
        <h1 className="text-2xl font-bold text-slate-900">Accesso Limitato</h1>
        <p className="text-slate-600 max-w-md">
          La Valutazione è disponibile solo per gli utenti <strong>Premium</strong> o <strong>Admin</strong>.
        </p>
      </div>
    )
  }

  if (!sessionId) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center space-y-4">
        <div className="p-4 bg-red-50 rounded-full">
          <ShieldAlert className="w-10 h-10 text-red-600" />
        </div>
        <h2 className="text-xl font-bold text-slate-800">Nessuna sessione selezionata</h2>
        <p className="text-slate-500">
          Non puoi accedere direttamente a questa pagina senza aver iniziato una verifica.
        </p>
      </div>
    )
  }

  return (
    <Suspense fallback={<EudrRouteSkeleton />}>
      <ValutazioneFinaleBody sessionId={sessionId} userId={userId} role={role} />
    </Suspense>
  )
}

async function ValutazioneFinaleBody({
  sessionId,
  userId,
  role,
}: {
  sessionId: string
  userId: string
  role: string
}) {
  const { supabase } = await getEudrPageContext()

  const { data: sessionInfo, error: sessionError } = await supabase
    .from("assessment_sessions")
    .select("id, user_id, status, final_outcome, session_type, parent_session_id, metadata")
    .eq("id", sessionId)
    .eq("tool_id", EUDR_TOOL_ID)
    .single()

  if (sessionError || !sessionInfo) {
    return <div className="p-8 text-center text-red-600 font-bold">Sessione non trovata.</div>
  }
  if (sessionInfo.user_id !== userId && role !== "admin") {
    return <div className="p-8 text-center text-red-600 font-bold">Accesso negato.</div>
  }

  const isAnalisiFinale = sessionInfo.session_type === "analisi_finale"

  if (!isAnalisiFinale) {
    const workflowState = await resolveEudrWorkflowState(
      supabase,
      {
        id: sessionInfo.id,
        status: sessionInfo.status,
        final_outcome: sessionInfo.final_outcome,
        metadata: sessionInfo.metadata,
      },
      sessionInfo.status === "completed" && sessionInfo.final_outcome !== "Esente / Non Soggetto"
    )
    redirect(workflowState.resumeUrl)
  }

  const metadata = (sessionInfo.metadata as SessionMetadata | null) ?? null
  const groupNames = isAnalisiFinale
    ? ["Analisi Rischio", "Valutazione", "Valutazione Finale"]
    : ["Analisi Rischio", "Valutazione"]

  let needsFreshResponses = false
  if (isAnalisiFinale && !isPrefillStampCurrent(metadata)) {
    await materializeEudrFinalPrefillForSession(
      supabase,
      sessionInfo.user_id,
      sessionId,
      "final-page-load"
    )
    needsFreshResponses = true
  }

  const {
    sections,
    responses: childResponses,
    resolvedOptionsByQuestionId,
    resolvedSupplierNames,
  } = await getEudrSectionListPayload(groupNames, sessionId, {
    freshResponses: needsFreshResponses,
  })

  const configuredSections = sections.map((section) =>
    configureSection(section, isAnalisiFinale)
  )

  const nomeOperazione = metadata?.nome_operazione || null
  const pageTitle = isAnalisiFinale ? "Analisi Finale" : "Valutazione Finale"
  const pageDescription = isAnalisiFinale
    ? "Compila i dati specifici per questa analisi: fornitore, specie, paese, legislazione e catena di approvvigionamento."
    : "Rivedi i dati dell'Analisi del Rischio e compila la valutazione finale."

  return (
    <div className="max-w-5xl mx-auto px-4 pb-16">
      <div className="relative mt-6 mb-10">
        <Link
          href="/EUDR/search"
          className="inline-flex items-center gap-1.5 text-sm text-[#967635] hover:text-[#7a5f2a] font-medium mb-4 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Torna all&apos;archivio
        </Link>

        <div className="relative overflow-hidden rounded-2xl border border-[#967635]/20 bg-gradient-to-br from-[#967635]/5 via-white to-[#c9a55a]/5 p-8 shadow-sm">
          <div className="absolute top-0 right-0 w-48 h-48 bg-gradient-to-bl from-[#967635]/10 to-transparent rounded-bl-full" />
          <div className="absolute bottom-0 left-0 w-32 h-32 bg-gradient-to-tr from-[#c9a55a]/10 to-transparent rounded-tr-full" />

          <div className="relative flex items-start gap-5">
            <div className="flex-shrink-0 p-3 bg-gradient-to-br from-[#967635] to-[#7a5f2a] rounded-xl shadow-md">
              {isAnalisiFinale ? (
                <FileText className="w-7 h-7 text-white" />
              ) : (
                <TreePine className="w-7 h-7 text-white" />
              )}
            </div>

            <div className="flex-1 min-w-0">
              <h1 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight">
                {pageTitle}
              </h1>
              {nomeOperazione && (
                <p className="mt-1 text-[#967635] font-semibold text-sm md:text-base truncate">
                  {nomeOperazione}
                </p>
              )}
              <p className="mt-2 text-slate-500 text-sm leading-relaxed max-w-2xl">
                {pageDescription}
              </p>
            </div>
          </div>

          {isAnalisiFinale && (
            <div className="relative mt-6 flex items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#967635]/10 text-[#7a5f2a] font-medium border border-[#967635]/20">
                <span className="w-1.5 h-1.5 rounded-full bg-[#967635]" />
                Analisi in corso
              </span>
              <span className="text-slate-300">•</span>
              <span className="text-slate-400">
                Le sezioni A, B e C contengono i dati della verifica preliminare (sola lettura)
              </span>
            </div>
          )}
        </div>
      </div>

      <SectionList
        sections={configuredSections}
        userResponses={asResponses(childResponses)}
        toolId={EUDR_TOOL_ID}
        sessionId={sessionId}
        resolvedOptionsByQuestionId={resolvedOptionsByQuestionId}
        resolvedSupplierNames={resolvedSupplierNames}
        onCompleteAction={isAnalisiFinale ? finalizeEudrAnalisi : processEudrValutazione}
        onSaveAndCompleteAction={isAnalisiFinale ? saveAndFinalizeEudrAnalisi : undefined}
      />
    </div>
  )
}

function isPrefillStampCurrent(metadata: SessionMetadata | null): boolean {
  return (
    metadata?.eudr_prefill_version === EUDR_PREFILL_VERSION &&
    Boolean(metadata?.eudr_prefill_materialized_at)
  )
}

function configureSection(section: EudrCachedSection, isAnalisiFinale: boolean) {
  const withTool = { ...section, tool_id: EUDR_TOOL_ID }
  if (isAnalisiFinale) {
    if (section.group_name === "Analisi Rischio" || section.group_name === "Valutazione") {
      return { ...withTool, default_open: false, default_mode: "view" as const }
    }
    return { ...withTool, default_open: true, default_mode: "edit" as const }
  }
  if (section.group_name === "Analisi Rischio") {
    return { ...withTool, default_open: false, default_mode: "view" as const }
  }
  if (section.group_name === "Valutazione") {
    return { ...withTool, default_open: true, default_mode: "edit" as const }
  }
  return withTool
}

function asResponses(rows: EudrCachedResponse[]): ComponentProps<typeof SectionList>["userResponses"] {
  return rows as unknown as ComponentProps<typeof SectionList>["userResponses"]
}
