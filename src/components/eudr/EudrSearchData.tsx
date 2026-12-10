import { unstable_cache } from "next/cache"
import type { SupabaseClient } from "@supabase/supabase-js"
import { EUDR_TOOL_ID } from "@core/constants"
import { createServiceRoleClient } from "@infra/supabase/admin"
import { EUDR_SEARCH_ALL_TAG, eudrSearchTag } from "@/lib/eudr-cache"
import { EudrSearchView, type EudrVerificationRow } from "@/components/EudrSearchView"
import type { EudrAssessmentSessionRow } from "@/components/EudrAnalisiTable"
import {
  parsePageParam,
  parseSearchParam,
  parseSortDirParam,
} from "@core/table-query"
import {
  ANALISI_FINALE_GOOD_OUTCOMES,
  ANALISI_FINALE_NEGATIVE_OUTCOMES,
} from "@core/final-outcome"
import { resolveEudrWorkflowStatesBatch } from "@/lib/eudr-workflow-state"
import { normalizeEudrSearchTab } from "@/lib/eudr-search-routing"
import { logRoutePerf } from "@core/perf-debug"
import {
  buildAnalisiSearchOrClause,
  buildVerificaSearchOrClause,
  resolveOwnerUserIdsForSearch,
} from "@core/session-search"
import type { Database } from "@core/types/supabase"

type SearchParams = { [key: string]: string | string[] | undefined }

type SearchCacheKey = {
  userId: string
  isAdmin: boolean
  tab: string
  page: number
  vpage: number
  q: string
  vq: string
  sort: string
  dir: string
  vsort: string
  vdir: string
  esito: string
  stato: string
}

type AnalisiListRow = {
  id: string
  created_at: string | null
  status: string | null
  parent_session_id: string | null
  final_outcome: string | null
  metadata: EudrAssessmentSessionRow["metadata"]
  evaluation_code: number | null
  profiles: { full_name?: string | null } | null
  parentEvaluationCode: number | null
}

type SearchPayload = {
  formattedAnalisi: EudrAssessmentSessionRow[]
  totalPages: number
  verificationRows: EudrVerificationRow[]
  totalPagesV: number
  queryCount: number
}

const PAGE_SIZE = 25

/**
 * Lean list projection: avoid shipping full session metadata
 * (dd_last_run / prefill blobs) on every search row.
 */
const ANALISI_LEAN_FIELDS =
  "id, created_at, status, parent_session_id, final_outcome, evaluation_code, nome_operazione:metadata->>nome_operazione, operation_name:metadata->>operation_name, expiry_date:metadata->>expiry_date, risk_score:metadata->risk_score" as const

const ANALISI_SELECT_USER = ANALISI_LEAN_FIELDS

const ANALISI_SELECT_ADMIN = `${ANALISI_LEAN_FIELDS}, profiles ( full_name )` as const

const VERIFICA_LEAN_FIELDS =
  "id, created_at, status, final_outcome, nome_commerciale:metadata->>nome_commerciale, is_blocked:metadata->is_blocked, block_reason:metadata->>block_reason, block_variant:metadata->>block_variant, resume_step:metadata->>resume_step, step1_completed_at:metadata->>step1_completed_at, step2_saved_at:metadata->>step2_saved_at" as const

const VERIFICA_SELECT_USER = VERIFICA_LEAN_FIELDS

const VERIFICA_SELECT_ADMIN = `${VERIFICA_LEAN_FIELDS}, profiles ( full_name )` as const

type LeanAnalisiRow = {
  id: string
  created_at: string | null
  status: string | null
  parent_session_id: string | null
  final_outcome: string | null
  evaluation_code: number | null
  nome_operazione?: string | null
  operation_name?: string | null
  expiry_date?: string | null
  risk_score?: number | string | null
  profiles?: { full_name?: string | null } | { full_name?: string | null }[] | null
}

type LeanVerificaRow = {
  id: string
  created_at: string | null
  status: string | null
  final_outcome: string | null
  nome_commerciale?: string | null
  is_blocked?: boolean | null
  block_reason?: string | null
  block_variant?: "success" | "warning" | "error" | string | null
  resume_step?: string | null
  step1_completed_at?: string | null
  step2_saved_at?: string | null
  profiles?: { full_name?: string | null } | { full_name?: string | null }[] | null
}

export async function EudrSearchData({
  searchParams,
  isAdmin,
  userId,
}: {
  searchParams: SearchParams
  isAdmin: boolean
  userId: string
}) {
  const perfStart = Date.now()
  const tab = normalizeEudrSearchTab(searchParams.tab as string | undefined)
  const key: SearchCacheKey = {
    userId,
    isAdmin,
    tab,
    page: parsePageParam(searchParams.page, 1),
    vpage: parsePageParam(searchParams.vpage, 1),
    q: parseSearchParam(searchParams.q),
    vq: parseSearchParam(searchParams.vq),
    sort: (searchParams.sort as string) || "created_at",
    dir: parseSortDirParam(searchParams.dir),
    vsort: (searchParams.vsort as string) || "created_at",
    vdir: parseSortDirParam(searchParams.vdir),
    esito: (searchParams.esito as string) || "all",
    stato: (searchParams.stato as string) || "all",
  }

  const payload = await loadCachedEudrSearch(key)

  logRoutePerf("/EUDR/search", {
    tab,
    queryCount: payload.queryCount,
    durationMs: Date.now() - perfStart,
    dbMs: Date.now() - perfStart,
  })

  return (
    <EudrSearchView
      tab={tab}
      analyses={payload.formattedAnalisi}
      page={key.page}
      totalPages={payload.totalPages}
      verifications={payload.verificationRows}
      vpage={key.vpage}
      totalPagesV={payload.totalPagesV}
      isAdmin={isAdmin}
    />
  )
}

function loadCachedEudrSearch(key: SearchCacheKey) {
  const tags = key.isAdmin
    ? [eudrSearchTag(key.userId), EUDR_SEARCH_ALL_TAG]
    : [eudrSearchTag(key.userId)]
  return unstable_cache(async () => queryEudrSearch(key), ["eudr-search-list", JSON.stringify(key)], {
    tags,
    revalidate: 3600,
  })()
}

async function queryEudrSearch(key: SearchCacheKey): Promise<SearchPayload> {
  const supabase = createServiceRoleClient()
  const isVerificheTab = key.tab === "verifiche"
  let queryCount = 0
  let formattedAnalisi: EudrAssessmentSessionRow[] = []
  let totalPages = 1
  let verificationRows: EudrVerificationRow[] = []
  let totalPagesV = 1

  if (!isVerificheTab) {
    const loaded = await loadAnalisiPage(supabase, key)
    queryCount += loaded.queryCount
    totalPages = loaded.totalPages
    formattedAnalisi = loaded.rows
  } else {
    const loaded = await loadVerifichePage(supabase, key)
    queryCount += loaded.queryCount
    totalPagesV = loaded.totalPagesV
    verificationRows = loaded.rows
  }

  return { formattedAnalisi, totalPages, verificationRows, totalPagesV, queryCount }
}

type AnalisiFilterBuilder = {
  eq: (column: string, value: string) => AnalisiFilterBuilder
  neq: (column: string, value: string) => AnalisiFilterBuilder
  in: (column: string, value: readonly string[]) => AnalisiFilterBuilder
  or: (filters: string) => AnalisiFilterBuilder
}

function applyAnalisiFilters<T extends AnalisiFilterBuilder>(
  query: T,
  key: SearchCacheKey,
  ownerUserIds: readonly string[]
): T {
  query.eq("tool_id", EUDR_TOOL_ID).eq("session_type", "analisi_finale")
  if (!key.isAdmin) query.eq("user_id", key.userId)
  if (key.esito === "in_corso") {
    query.neq("status", "completed")
  } else if (key.esito === "accettabile") {
    query.eq("status", "completed").in("final_outcome", [...ANALISI_FINALE_GOOD_OUTCOMES])
  } else if (key.esito === "non_accettabile") {
    query.eq("status", "completed").in("final_outcome", [...ANALISI_FINALE_NEGATIVE_OUTCOMES])
  }
  if (key.q) {
    query.or(buildAnalisiSearchOrClause({ q: key.q, ownerUserIds: [...ownerUserIds] }))
  }
  return query
}

function toAnalisiMetadata(row: LeanAnalisiRow): EudrAssessmentSessionRow["metadata"] {
  const riskScore =
    row.risk_score == null || row.risk_score === ""
      ? undefined
      : typeof row.risk_score === "number"
        ? row.risk_score
        : Number(row.risk_score)
  return {
    ...(row.nome_operazione ? { nome_operazione: row.nome_operazione } : {}),
    ...(row.operation_name ? { operation_name: row.operation_name } : {}),
    ...(row.expiry_date ? { expiry_date: row.expiry_date } : {}),
    ...(riskScore != null && !Number.isNaN(riskScore) ? { risk_score: riskScore } : {}),
  }
}

function toVerificaMetadata(row: LeanVerificaRow): EudrVerificationRow["metadata"] {
  const variant =
    row.block_variant === "success" ||
    row.block_variant === "warning" ||
    row.block_variant === "error"
      ? row.block_variant
      : undefined
  return {
    ...(row.nome_commerciale ? { nome_commerciale: row.nome_commerciale } : {}),
    ...(row.is_blocked != null ? { is_blocked: Boolean(row.is_blocked) } : {}),
    ...(row.block_reason ? { block_reason: row.block_reason } : {}),
    ...(variant ? { block_variant: variant } : {}),
  }
}

function workflowMetadataFromLean(row: LeanVerificaRow) {
  return {
    ...(row.is_blocked != null ? { is_blocked: Boolean(row.is_blocked) } : {}),
    ...(row.block_variant ? { block_variant: row.block_variant } : {}),
    ...(row.step1_completed_at ? { step1_completed_at: row.step1_completed_at } : {}),
    ...(row.step2_saved_at ? { step2_saved_at: row.step2_saved_at } : {}),
    ...(row.resume_step ? { resume_step: row.resume_step } : {}),
  }
}

async function loadAnalisiPage(supabase: SupabaseClient<Database>, key: SearchCacheKey) {
  const start = (key.page - 1) * PAGE_SIZE
  const end = start + PAGE_SIZE - 1
  const select = key.isAdmin ? ANALISI_SELECT_ADMIN : ANALISI_SELECT_USER
  const ownerUserIds =
    key.q && key.isAdmin ? await resolveOwnerUserIdsForSearch(supabase, key.q) : []

  // One round-trip for page + total (avoids parallel count/list fan-out).
  const listQuery = applyAnalisiFilters(
    supabase.from("assessment_sessions").select(select, { count: "exact" }),
    key,
    ownerUserIds
  )
  const listResult = await listQuery.order(key.sort, { ascending: key.dir === "asc" }).range(start, end)

  let queryCount = 1
  if (listResult.error) {
    console.error("Errore durante il fetch delle analisi EUDR:", listResult.error)
  }

  const plainRows = (listResult.data ?? []) as unknown as LeanAnalisiRow[]
  const parentCodeById = new Map<string, number>()
  const parentIds = Array.from(
    new Set(
      plainRows.map((row) => row.parent_session_id).filter((id): id is string => Boolean(id))
    )
  )
  if (parentIds.length > 0) {
    queryCount += 1
    const { data: parents, error: parentsError } = await supabase
      .from("assessment_sessions")
      .select("id, evaluation_code")
      .in("id", parentIds)
    if (parentsError) {
      console.error("Errore durante il fetch delle verifiche base EUDR:", parentsError)
    } else {
      for (const parent of parents ?? []) parentCodeById.set(parent.id, parent.evaluation_code)
    }
  }

  const rows: AnalisiListRow[] = plainRows.map((row) => ({
    id: row.id,
    created_at: row.created_at,
    status: row.status,
    parent_session_id: row.parent_session_id,
    final_outcome: row.final_outcome,
    metadata: toAnalisiMetadata(row),
    evaluation_code: row.evaluation_code,
    profiles: profileRecord(row.profiles ?? null),
    parentEvaluationCode:
      row.parent_session_id && parentCodeById.has(row.parent_session_id)
        ? (parentCodeById.get(row.parent_session_id) ?? null)
        : null,
  }))

  return {
    queryCount,
    totalPages: Math.ceil((listResult.count || 0) / PAGE_SIZE) || 1,
    rows: rows.map((row) => toAnalisiRow(row)),
  }
}

function toAnalisiRow(row: AnalisiListRow): EudrAssessmentSessionRow {
  const baseId = row.parent_session_id || row.id
  const baseCode = row.parent_session_id
    ? (row.parentEvaluationCode ?? row.evaluation_code ?? 0)
    : (row.evaluation_code ?? 0)

  return {
    id: row.id,
    created_at: row.created_at || new Date().toISOString(),
    status: row.status || "in_progress",
    parent_session_id: row.parent_session_id,
    final_outcome: row.final_outcome,
    metadata: row.metadata || null,
    evaluation_code: row.evaluation_code || 0,
    base_session_id: baseId,
    base_evaluation_code: baseCode,
    owner_name: row.profiles?.full_name ?? null,
  }
}

function profileRecord(
  profiles: { full_name?: string | null } | { full_name?: string | null }[] | null
): { full_name?: string | null } | null {
  if (!profiles) return null
  if (Array.isArray(profiles)) return profiles[0] ?? null
  return profiles
}

function resumeUrlFromStoredStep(sessionId: string, resumeStep: string | null | undefined): string | null {
  if (resumeStep === "risk-analysis") return `/EUDR/risk-analysis?session_id=${sessionId}`
  if (resumeStep === "evaluation") return `/EUDR/evaluation?session_id=${sessionId}`
  return null
}

function applyVerificaFilters<T extends AnalisiFilterBuilder>(
  query: T,
  key: SearchCacheKey,
  ownerUserIds: readonly string[]
): T {
  query.eq("tool_id", EUDR_TOOL_ID).eq("session_type", "verifica")
  if (!key.isAdmin) query.eq("user_id", key.userId)
  if (key.stato === "in_corso") query.neq("status", "completed")
  else if (key.stato === "conclusa") query.eq("status", "completed")
  if (key.vq) query.or(buildVerificaSearchOrClause({ q: key.vq, ownerUserIds: [...ownerUserIds] }))
  return query
}

async function loadVerifichePage(supabase: SupabaseClient<Database>, key: SearchCacheKey) {
  const start = (key.vpage - 1) * PAGE_SIZE
  const end = start + PAGE_SIZE - 1
  const select = key.isAdmin ? VERIFICA_SELECT_ADMIN : VERIFICA_SELECT_USER
  const ownerUserIds =
    key.vq && key.isAdmin ? await resolveOwnerUserIdsForSearch(supabase, key.vq) : []

  const listQuery = applyVerificaFilters(
    supabase.from("assessment_sessions").select(select, { count: "exact" }),
    key,
    ownerUserIds
  )
  const listResult = await listQuery
    .order(key.vsort, { ascending: key.vdir === "asc" })
    .range(start, end)

  if (listResult.error) {
    console.error("Errore durante il fetch delle verifiche EUDR:", listResult.error)
  }

  const rows = (listResult.data ?? []) as unknown as LeanVerificaRow[]
  const workflowInputs = rows.flatMap((row) => {
    if (resumeUrlFromStoredStep(row.id, row.resume_step)) return []
    return [
      {
        id: row.id,
        status: row.status,
        final_outcome: row.final_outcome,
        metadata: workflowMetadataFromLean(row),
        fallbackStep1Completed:
          row.status === "completed" && row.final_outcome !== "Esente / Non Soggetto",
      },
    ]
  })
  const workflowById =
    workflowInputs.length > 0
      ? await resolveEudrWorkflowStatesBatch(supabase, workflowInputs)
      : new Map()

  return {
    queryCount: 1 + (workflowInputs.length > 0 ? 1 : 0),
    totalPagesV: Math.ceil((listResult.count || 0) / PAGE_SIZE) || 1,
    rows: rows.map((row) => {
      const workflowState = workflowById.get(row.id)
      return {
        id: row.id,
        created_at: row.created_at || new Date().toISOString(),
        status: row.status || "in_progress",
        final_outcome: row.final_outcome,
        metadata: toVerificaMetadata(row),
        resume_url:
          resumeUrlFromStoredStep(row.id, row.resume_step) ??
          workflowState?.resumeUrl ??
          `/EUDR/evaluation?session_id=${row.id}`,
        owner_name: profileRecord(row.profiles ?? null)?.full_name ?? null,
      }
    }),
  }
}
