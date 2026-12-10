import { Suspense } from "react"
import { getToolAccess } from "@core/rbac/tool-auth"
import {
  getEffectiveToolUserId,
  getToolImpersonation,
} from "@core/rbac/tool-impersonation"
import { EUDR_TOOL_ID } from "@core/constants"
import { Lock } from "lucide-react"
import { EudrSearchData } from "@/components/eudr/EudrSearchData"
import { SearchTabSkeleton } from "@/components/search/SearchTabSkeleton"

type SearchParams = { [key: string]: string | string[] | undefined }

export default function EudrSearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Storico EUDR</h1>
        <p className="mt-1 text-sm text-slate-500">
          Analisi finali e verifiche preliminari.
        </p>
      </div>

      <Suspense fallback={<SearchTabSkeleton />}>
        <EudrSearchGate searchParams={searchParams} />
      </Suspense>
    </div>
  )
}

async function EudrSearchGate({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const params = await searchParams
  const [{ role, userId }, impersonation] = await Promise.all([
    getToolAccess(EUDR_TOOL_ID),
    getToolImpersonation(EUDR_TOOL_ID),
  ])
  const hasAccess = role === "admin" || role === "premium" || role === "tool"
  const isAdmin = role === "admin" && !impersonation
  const effectiveUserId = impersonation
    ? await getEffectiveToolUserId(EUDR_TOOL_ID)
    : userId

  if (!hasAccess) {
    return <LockedSearchView />
  }

  return (
    <EudrSearchData
      searchParams={params}
      isAdmin={isAdmin}
      userId={effectiveUserId}
    />
  )
}

function LockedSearchView() {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center space-y-3">
      <div className="p-3 bg-slate-100 rounded-full">
        <Lock className="w-6 h-6 text-slate-400" />
      </div>
      <h2 className="text-lg font-semibold text-slate-700">Archivio analisi bloccato</h2>
      <p className="text-slate-500 text-sm max-w-sm">
        Passa a Premium per cercare e gestire lo storico EUDR.
      </p>
    </div>
  )
}
