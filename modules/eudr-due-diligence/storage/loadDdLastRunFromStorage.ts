/**
 * Recover AOI screening snapshot from dd_report.json when metadata.dd_last_run is missing.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Json } from '@core/types/supabase'
import {
  applyTendenzaRuleToSnapshot,
  hasLossAfterCalendarYear,
  hasLossFromCalendarYearInclusive,
  snapshotNeedsTendenzaUpgrade,
  type DdLastRunSnapshot,
} from '../aoiRiskGate'
import type { LossYearHistogram } from '../types/due-diligence-run'
import { ddReportJsonSessionPath, ddRunBasePath } from './paths'

const EUDR_CUTOFF_DATE = '2020-12-31'

/** Fields persisted in dd_report.json (replicate + gate + optional embedded snapshot). */
type StoredDdReport = {
  run_id?: string
  session_id?: string
  user_id?: string
  cutting_date_iso?: string
  loss_pixel_count?: number
  lossyear_histogram?: LossYearHistogram
  dataset_id?: string
  gate_triggers_non_accettabile?: boolean
  gate_reasons?: string[]
  advisory_notes?: string[]
  dd_last_run?: DdLastRunSnapshot
  completed_at?: string
}

function inferLogicMode(reasons: string[]): 'raffinata' | 'base' {
  const joined = reasons.join(' ').toLowerCase()
  if (joined.includes('jrc') || joined.includes('raffinata') || joined.includes('foresta al 2020')) {
    return 'raffinata'
  }
  return 'base'
}

function snapshotFromStoredReport(report: StoredDdReport, artifactSessionId: string): DdLastRunSnapshot | null {
  if (report.dd_last_run?.run_id) {
    return applyTendenzaRuleToSnapshot(
      {
        ...report.dd_last_run,
        dd_artifact_session_id: report.dd_last_run.dd_artifact_session_id ?? artifactSessionId,
        ...(report.dd_last_run.dd_artifact_user_id || report.user_id
          ? { dd_artifact_user_id: report.dd_last_run.dd_artifact_user_id || report.user_id }
          : {}),
      },
      report.lossyear_histogram
    )
  }

  const runId = report.run_id?.trim()
  const cuttingDateIso = report.cutting_date_iso?.trim()
  if (!runId || !cuttingDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(cuttingDateIso)) return null
  if (typeof report.gate_triggers_non_accettabile !== 'boolean') return null

  const histogram = report.lossyear_histogram
  const cuttingYear = parseInt(cuttingDateIso.slice(0, 4), 10)
  const minGateYear = Number.isFinite(cuttingYear)
    ? Math.max(2021, cuttingYear)
    : null

  const has_loss_after_eudr_cutoff = hasLossAfterCalendarYear(histogram, 2020)
  const has_loss_after_cutting_date =
    minGateYear != null
      ? hasLossFromCalendarYearInclusive(histogram, minGateYear)
      : has_loss_after_eudr_cutoff

  const reasons = report.gate_reasons ?? []
  const gateUsesJrc = inferLogicMode(reasons) === 'raffinata' && report.gate_triggers_non_accettabile

  return applyTendenzaRuleToSnapshot(
    {
      run_id: runId,
      dd_artifact_session_id: report.session_id?.trim() || artifactSessionId,
      ...(report.user_id ? { dd_artifact_user_id: report.user_id } : {}),
      completed_at: report.completed_at || new Date().toISOString(),
      dataset_id: report.dataset_id || 'UMD/hansen/global_forest_change_2024_v1_12',
      eudr_cutoff_date: EUDR_CUTOFF_DATE,
      cutting_date_iso: cuttingDateIso,
      loss_pixel_count: report.loss_pixel_count,
      has_loss_after_eudr_cutoff,
      has_loss_after_cutting_date,
      triggers_non_accettabile: report.gate_triggers_non_accettabile,
      reasons,
      ...(gateUsesJrc ? { gate_uses_jrc_gfc2020: true } : {}),
      logic_mode: inferLogicMode(reasons),
      ...(report.advisory_notes?.length ? { advisory_notes: report.advisory_notes } : {}),
    },
    histogram
  )
}

async function downloadDdReport(
  supabase: SupabaseClient,
  userId: string,
  sessionId: string,
  runId?: string
): Promise<StoredDdReport | null> {
  const candidates = [ddReportJsonSessionPath(userId, sessionId)]
  if (runId) {
    candidates.push(`${ddRunBasePath(userId, sessionId, runId)}/dd_report.json`)
  }

  // Prefer service role so tool admins can recover artifacts under the session owner folder
  // (user-uploads RLS only allows own prefix for eudr-due-diligence paths).
  let storage = supabase
  try {
    const { createServiceRoleClient } = await import('@infra/supabase/admin')
    storage = createServiceRoleClient()
  } catch {
    /* keep caller client */
  }

  for (const path of candidates) {
    const { data, error } = await storage.storage.from('user-uploads').download(path)
    if (error || !data) continue
    try {
      return JSON.parse(await data.text()) as StoredDdReport
    } catch {
      continue
    }
  }
  return null
}

/** Load dd_last_run from storage dd_report.json when session metadata has no snapshot. */
export async function loadDdLastRunFromStorage(
  supabase: SupabaseClient,
  userId: string,
  sessionId: string,
  runId?: string
): Promise<DdLastRunSnapshot | null> {
  const report = await downloadDdReport(supabase, userId, sessionId, runId)
  if (!report) return null
  return snapshotFromStoredReport(report, sessionId)
}

const AOI_STAND_REPLACEMENT_REASON =
  'Verifica: Ogni perdita FORESTALE rilevata dopo il 31/12/2020 all’interno della maschera forestale 2020 costituisce una "evidenza" di possibile non conformità.'

/** True when metadata already has the snapshot resolveDdLastRun would return without storage. */
export function isDdLastRunMetadataComplete(
  snapshot?: DdLastRunSnapshot | null
): boolean {
  if (!snapshot?.run_id) return false
  return !snapshotNeedsTendenzaUpgrade(snapshot)
}

/** Same reason text the risultato header applies before the AOI gate. */
export function normalizeDdLastRunForOutcome(
  snapshot?: DdLastRunSnapshot | null
): DdLastRunSnapshot | undefined {
  if (!snapshot) return undefined
  return {
    ...snapshot,
    reasons: (snapshot.reasons ?? []).map((reason) =>
      reason.includes('stand-replacement') && reason.includes('31/12/2020')
        ? AOI_STAND_REPLACEMENT_REASON
        : reason
    ),
  }
}

/** Prefer metadata; fall back to storage artifact. */
export async function resolveDdLastRun(
  supabase: SupabaseClient,
  userId: string,
  sessionId: string,
  metadataDdLastRun?: DdLastRunSnapshot | null
): Promise<DdLastRunSnapshot | undefined> {
  if (metadataDdLastRun?.run_id) {
    if (!snapshotNeedsTendenzaUpgrade(metadataDdLastRun)) return metadataDdLastRun
    const report = await downloadDdReport(
      supabase,
      userId,
      sessionId,
      metadataDdLastRun.run_id
    )
    return applyTendenzaRuleToSnapshot(metadataDdLastRun, report?.lossyear_histogram)
  }
  const fromStorage = await loadDdLastRunFromStorage(supabase, userId, sessionId)
  return fromStorage ?? undefined
}

/** Backfill metadata.dd_last_run after recovery from storage (idempotent). */
export async function persistDdLastRunBackfill(
  supabase: SupabaseClient,
  sessionId: string,
  ddLastRun: DdLastRunSnapshot,
  existingMetadata: Record<string, unknown> | null
): Promise<{ ok: boolean; error?: string }> {
  const nextMeta: Record<string, unknown> = {
    ...(existingMetadata || {}),
    dd_last_run: ddLastRun,
    ...(ddLastRun.triggers_non_accettabile
      ? { aoi_gate_triggered: true, aoi_gate_reasons: ddLastRun.reasons }
      : { aoi_gate_triggered: false, aoi_gate_reasons: [] }),
  }

  const { error } = await supabase
    .from('assessment_sessions')
    .update({ metadata: nextMeta as Json })
    .eq('id', sessionId)

  if (error) {
    console.error('[DD_LAST_RUN_BACKFILL_FAILED]', { sessionId, message: error.message })
    return { ok: false, error: error.message }
  }
  return { ok: true }
}
