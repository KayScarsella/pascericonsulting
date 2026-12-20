'use server'

import { createClient } from '@infra/supabase/server'
import { createServiceRoleClient } from '@infra/supabase/admin'
import type { Json } from '@core/types/supabase'
import { validateSessionAccess } from '@/actions/questions'
import { EUDR_TOOL_ID } from '@core/constants'
import { randomUUID } from 'crypto'
import {
  aoiGeoJsonSessionPath,
  ddReportJsonSessionPath,
  aoiMapRenderSessionPath,
  AOI_MAP_RENDER_FILENAME,
} from '@/features/eudr-due-diligence/storage/paths'
import {
  buildDdReportPayload,
  type SnapshotSkipReason,
} from '@/features/eudr-due-diligence/storage/buildDdReportPayload'
import { runEudrAoiAssessment } from '@/features/eudr-due-diligence/server/earthengine/runEudrAoiAssessment'
import { getHansenLossTilesForAoi } from '@/features/eudr-due-diligence/server/earthengine/getHansenLossTiles'
import { getJrcForest2020TilesForAoi } from '@/features/eudr-due-diligence/server/earthengine/getJrcForest2020Tiles'
import { getSentinel2YearCompositeTilesForAoi } from '@/features/eudr-due-diligence/server/earthengine/getSentinel2YearCompositeTiles'
import { ensureEarthEngineInitialized, isEarthEngineConfigured } from '@/features/eudr-due-diligence/server/earthengine/initialize'
import { withEarthEngineSlot } from '@/features/eudr-due-diligence/server/earthengine/slotLedger'
import type { RunMetadata } from '@/features/eudr-due-diligence/types/due-diligence-run'
import { normalizeAoiInput } from '@/features/eudr-due-diligence/server/earthengine/normalizeAoi'
import { parseGeoJsonText } from '@/features/eudr-due-diligence/parseGeoJsonText'
import { buildDdLastRunSnapshot } from '@/features/eudr-due-diligence/aoiRiskGate'
import {
  AOI_S2_MAX_BBOX_KM2,
  aoiBoundingBoxAreaKm2,
  featureCollectionFromGeometries,
  geometriesToMapGeometry,
  simplifiedFeatureCollection,
  simplifyAoiGeometries,
  type AoiGeometry,
} from '@/features/eudr-due-diligence/prepareAoiGeometry'
import { aoiHasOverlappingPolygons } from '@/features/eudr-due-diligence/polygonOverlap'
import { dissolveOverlappingAoiPolygons } from '@/features/eudr-due-diligence/dissolveAoiPolygons'
import {
  aoiPreflightRejectMessage,
  aoiScalePreflightWarning,
} from '@/features/eudr-due-diligence/aoiAnalysisPreflight'
import {
  AOI_UPLOAD_MAX_BYTES,
  AOI_UPLOAD_MAX_MB,
} from '@/features/eudr-due-diligence/constants/aoi-upload'
import { removePreviousDueDiligenceRuns } from '@/features/eudr-due-diligence/storage/cleanupSessionRuns'
import { composeAoiPosterEeImage } from '@/features/eudr-due-diligence/server/earthengine/aoiMapLayerSpecs'
import { buffer as turfBuffer } from '@turf/buffer'
import { point, multiPoint } from '@turf/helpers'
import type { SupabaseClient } from '@supabase/supabase-js'

const EUDR_CUTOFF = '2020-12-31'
const MAX_POINT_BUFFER_HA = 4
const DD_ANALYSIS_COOLDOWN_SEC = 90
/** After this, an orphaned in-progress flag is ignored (crash / timeout). */
const DD_ANALYSIS_LOCK_STALE_MS = 20 * 60 * 1000
/** EE getThumbURL max dimension — lower = faster PNG + PDF embed; still fine for A4. */
const AOI_MAP_THUMB_PX = 1920
/** Guardrail for inline AOI payloads (textarea / direct invocation). */
const AOI_INLINE_MAX_BYTES = 1_500_000
type NormalizedAoi = NonNullable<ReturnType<typeof normalizeAoiInput>>

type EeImage = {
  getThumbURL: (params: Record<string, unknown>, cb: (url: string | null, error?: Error) => void) => void
  buffer: (meters: number) => EeImage
  bounds?: (maxError: number) => unknown
}

type EeModule = {
  Image: (image?: unknown) => EeImage
  Geometry: (geom: unknown) => EeImage
  Feature: (geom: unknown) => unknown
  FeatureCollection: (features: unknown[]) => { geometry: (maxError: number) => EeImage }
}

function getEe(): EeModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('@google/earthengine') as unknown as EeModule
}

function getThumbUrlPromise(image: unknown, params: Record<string, unknown>): Promise<string> {
  return withEarthEngineSlot(
    'map',
    () =>
      new Promise((resolve, reject) => {
        try {
          getEe().Image(image).getThumbURL(params, (url: string | null, error?: Error) => {
            if (error) reject(error)
            else if (!url) reject(new Error('Earth Engine getThumbURL returned empty url'))
            else resolve(url)
          })
        } catch (e) {
          reject(e)
        }
      })
  )
}

function isAnalysisLockStale(startedAt: unknown): boolean {
  if (typeof startedAt !== 'string') return true
  const t = Date.parse(startedAt)
  if (!Number.isFinite(t)) return true
  return Date.now() - t > DD_ANALYSIS_LOCK_STALE_MS
}

async function clearDdAnalysisLock(supabase: SupabaseClient, sessionId: string): Promise<void> {
  const { data } = await supabase
    .from('assessment_sessions')
    .select('metadata')
    .eq('id', sessionId)
    .single()
  const m = { ...((data?.metadata as Record<string, unknown>) || {}) }
  delete m.dd_analysis_in_progress
  delete m.dd_analysis_started_at
  delete m.dd_analysis_run_id
  await supabase.from('assessment_sessions').update({ metadata: m as Json }).eq('id', sessionId)
}

function hasPointGeometries(geometries: Array<{ type: string }>): boolean {
  return geometries.some((g) => g.type === 'Point' || g.type === 'MultiPoint')
}

function bufferedAnalysisGeometries(
  geometries: Array<{
    type: 'Polygon' | 'MultiPolygon' | 'Point' | 'MultiPoint'
    coordinates: unknown
  }>,
  pointBufferAreaHa: number | null
): AoiGeometry[] {
  let polygonal: AoiGeometry[]
  if (!hasPointGeometries(geometries)) {
    polygonal = geometries as AoiGeometry[]
  } else {
    const radiusKm = Math.sqrt((pointBufferAreaHa! * 10000) / Math.PI) / 1000
    polygonal = geometries.map((g) => {
      if (g.type === 'Point') {
        const buffered = turfBuffer(point(g.coordinates as number[]), radiusKm, { units: 'kilometers' })
        if (!buffered?.geometry) throw new Error('Buffer del punto non riuscito')
        return buffered.geometry as AoiGeometry
      }
      if (g.type === 'MultiPoint') {
        const buffered = turfBuffer(multiPoint(g.coordinates as number[][]), radiusKm, {
          units: 'kilometers',
        })
        if (!buffered?.geometry) throw new Error('Buffer del punto non riuscito')
        return buffered.geometry as AoiGeometry
      }
      return g as AoiGeometry
    })
  }
  // Sempre dissolve (anche solo-poligoni): overlap soft-warn UI; EE non deve doppio-contare.
  return dissolveOverlappingAoiPolygons(simplifyAoiGeometries(polygonal))
}

async function removeStagingAoi(
  storage: SupabaseClient,
  stagingPath: string | null | undefined
): Promise<void> {
  if (!stagingPath) return
  try {
    await storage.storage.from('user-uploads').remove([stagingPath])
  } catch {
    /* già rimosso insieme agli artifact della sessione */
  }
}

async function renderAoiMapPng(
  aoiEe: unknown,
  cuttingDateIso: string,
  sentinel2Year: number
): Promise<Buffer | null> {
  try {
    await ensureEarthEngineInitialized()
    const ee = getEe()
    const geometry = ee.Geometry(aoiEe)
    const buffered = geometry.buffer(800)
    const bounds = buffered.bounds?.(1)
    if (!bounds) return null

    const poster = composeAoiPosterEeImage({
      aoiGeometry: aoiEe,
      exportBounds: bounds,
      cuttingDateIso,
      sentinel2Year,
    })

    const thumbUrl = await getThumbUrlPromise(poster, {
      region: bounds,
      dimensions: AOI_MAP_THUMB_PX,
      format: 'png',
    })

    const res = await fetch(thumbUrl)
    if (!res.ok) return null
    const ab = await res.arrayBuffer()
    const buf = Buffer.from(ab)
    if (buf.length < 2000) return null
    return buf
  } catch {
    return null
  }
}

/**
 * Same EE recipe as the interactive tiles, persisted for PDF.
 * Awaits so dd_report.json has has_snapshot=true before the client navigates to risultato.
 * On success also sets snapshot_skip_reason=ok so PDF copy does not suggest re-running AOI.
 */
async function persistAoiMapPng(
  supabase: SupabaseClient,
  params: {
    reportPath: string
    pngPath: string
    runId: string
    renderBuf: Buffer | null
  }
): Promise<boolean> {
  const { reportPath, pngPath, runId, renderBuf } = params
  if (!renderBuf) return false
  try {
    const { error: renderUpErr } = await supabase.storage.from('user-uploads').upload(pngPath, renderBuf, {
      contentType: 'image/png',
      upsert: true,
    })
    if (renderUpErr) return false

    const { data: fileData, error: dlErr } = await supabase.storage.from('user-uploads').download(reportPath)
    if (dlErr || !fileData) return false
    const report = JSON.parse(await fileData.text()) as {
      run_id?: string
      has_snapshot?: boolean
      snapshot_storage_filename?: string
      snapshot_skip_reason?: SnapshotSkipReason
    }
    if (report.run_id !== runId) return false

    report.has_snapshot = true
    report.snapshot_storage_filename = AOI_MAP_RENDER_FILENAME
    report.snapshot_skip_reason = 'ok'
    await supabase.storage.from('user-uploads').upload(reportPath, JSON.stringify(report), {
      contentType: 'application/json',
      upsert: true,
    })
    return true
  } catch {
    return false
  }
}

/** Patch dd_report.json skip reason when PNG was rendered but storage/report update failed. */
async function patchDdReportSnapshotSkipReason(
  supabase: SupabaseClient,
  params: { reportPath: string; runId: string; reason: SnapshotSkipReason }
): Promise<void> {
  const { reportPath, runId, reason } = params
  try {
    const { data: fileData, error: dlErr } = await supabase.storage.from('user-uploads').download(reportPath)
    if (dlErr || !fileData) return
    const report = JSON.parse(await fileData.text()) as {
      run_id?: string
      snapshot_skip_reason?: SnapshotSkipReason
    }
    if (report.run_id !== runId) return
    report.snapshot_skip_reason = reason
    await supabase.storage.from('user-uploads').upload(reportPath, JSON.stringify(report), {
      contentType: 'application/json',
      upsert: true,
    })
  } catch {
    /* best-effort; PDF falls back to generic missing-snapshot copy */
  }
}

/**
 * Run Hansen forest loss histogram for AOI; saves AOI GeoJSON + dd_report + PNG to user-uploads (flat per session).
 */
async function runDueDiligenceWithNormalized(
  sessionId: string,
  normalized: NormalizedAoi,
  cuttingDateIso?: string | null,
  pointBufferAreaHa?: number | null,
  stagingStoragePath?: string | null
): Promise<{
  runId?: string
  error?: string
  metadata?: RunMetadata
  lossTiles?: {
    tilesUrlTemplate: string
    attribution: string
    dualClassMode?: boolean
    tendenzaDualMode?: boolean
  }
  forest2020Tiles?: { tilesUrlTemplate: string; attribution: string }
  sentinel2YearTiles?: { years: Array<{ year: number; tilesUrlTemplate: string }>; attribution: string }
}> {
  const cuttingDateRaw = cuttingDateIso?.trim() ?? ''
  let cuttingDate: string
  if (/^\d{4}$/.test(cuttingDateRaw)) {
    const y = Number.parseInt(cuttingDateRaw, 10)
    const maxYear = new Date().getFullYear()
    if (!Number.isFinite(y) || y < 2000 || y > maxYear) {
      return {
        error:
          "Anno di taglio obbligatorio: inserire un anno valido (YYYY) prima di eseguire l'analisi.",
      }
    }
    cuttingDate = `${cuttingDateRaw}-01-01`
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(cuttingDateRaw)) {
    cuttingDate = cuttingDateRaw
  } else {
    return {
      error:
        "Anno di taglio obbligatorio: inserire un anno valido (YYYY) prima di eseguire l'analisi.",
    }
  }
  // Preflight: blocchi reali (es. multi-paese). La scala è avviso lato UI, non rifiuto.
  const preflightError = aoiPreflightRejectMessage(normalized.geometries)
  if (preflightError) {
    return { error: preflightError }
  }
  const scaleWarning = aoiScalePreflightWarning(normalized.geometries)
  if (scaleWarning) {
    console.warn('[DD_AOI_SCALE]', scaleWarning)
  }

  // Soft-warn: overlap non blocca; bufferedAnalysisGeometries dissolve prima di EE.
  if (aoiHasOverlappingPolygons(normalized.geometries as AoiGeometry[])) {
    console.warn('[DD_AOI_OVERLAP] dissolving overlapping polygons before EE assessment')
  }

  const hasPoints = hasPointGeometries(normalized.geometries)
  let validPointBufferAreaHa: number | null = null
  if (hasPoints) {
    if (pointBufferAreaHa == null || !Number.isFinite(pointBufferAreaHa)) {
      return {
        error: `Per geometrie Point/MultiPoint indicare la superficie di analisi in ettari (max ${MAX_POINT_BUFFER_HA} ha).`,
      }
    }
    if (pointBufferAreaHa <= 0 || pointBufferAreaHa > MAX_POINT_BUFFER_HA) {
      return {
        error: `Superficie non valida: inserire un valore tra 0 e ${MAX_POINT_BUFFER_HA} ha.`,
      }
    }
    validPointBufferAreaHa = pointBufferAreaHa
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: 'Non autenticato' }

  try {
    await validateSessionAccess(supabase, EUDR_TOOL_ID, sessionId)
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Accesso negato' }
  }

  const { data: sessionRow0 } = await supabase
    .from('assessment_sessions')
    .select('metadata, user_id')
    .eq('id', sessionId)
    .single()

  if (!sessionRow0?.user_id) {
    return { error: 'Sessione non trovata' }
  }

  // Artifacts always live under the session owner folder (PDF/risultato look there).
  // Service role is required so an admin can write into the owner's prefix.
  const sessionOwnerId = sessionRow0.user_id
  let storage: SupabaseClient
  try {
    storage = createServiceRoleClient()
  } catch {
    return { error: 'Configurazione storage mancante (SUPABASE_SERVICE_ROLE_KEY).' }
  }

  const meta0 = (sessionRow0?.metadata as Record<string, unknown>) || {}
  const inProgress = meta0.dd_analysis_in_progress === true
  const startedAt = meta0.dd_analysis_started_at
  if (inProgress && !isAnalysisLockStale(startedAt)) {
    return {
      error:
        "Un'analisi AOI è già in corso per questa sessione. Attendere il completamento o riprovare tra qualche minuto.",
    }
  }

  const ddLastRunCooldown = meta0.dd_last_run as { completed_at?: string } | undefined
  if (ddLastRunCooldown?.completed_at) {
    const lastCompleted = Date.parse(ddLastRunCooldown.completed_at)
    if (Number.isFinite(lastCompleted)) {
      const elapsedSec = (Date.now() - lastCompleted) / 1000
      if (elapsedSec < DD_ANALYSIS_COOLDOWN_SEC) {
        const waitSec = Math.ceil(DD_ANALYSIS_COOLDOWN_SEC - elapsedSec)
        return {
          error: `Analisi eseguita di recente. Attendere circa ${waitSec}s prima di rilanciare (limite anti-spam).`,
        }
      }
    }
  }

  const lockStarted = new Date().toISOString()
  const lockRunId = randomUUID()
  await supabase
    .from('assessment_sessions')
    .update({
      metadata: {
        ...meta0,
        dd_analysis_in_progress: true,
        dd_analysis_started_at: lockStarted,
        dd_analysis_run_id: lockRunId,
      } as Json,
    })
    .eq('id', sessionId)

  let runId: string | undefined

  try {
    await removePreviousDueDiligenceRuns(storage, sessionOwnerId, sessionId)
    // Also clear staging leftovers under the runner (old aoi-uploaded-* / staging).
    if (user.id !== sessionOwnerId) {
      await removePreviousDueDiligenceRuns(storage, user.id, sessionId)
    }

    runId = randomUUID()
    const userId = sessionOwnerId
    const aoiPath = aoiGeoJsonSessionPath(userId, sessionId)
    const reportPath = ddReportJsonSessionPath(userId, sessionId)
    const pngPath = aoiMapRenderSessionPath(userId, sessionId)

    const simplified = bufferedAnalysisGeometries(normalized.geometries, validPointBufferAreaHa)
    const allowSentinel2 = aoiBoundingBoxAreaKm2(simplified) <= AOI_S2_MAX_BBOX_KM2

    let assessment
    try {
      assessment = await runEudrAoiAssessment(simplified)
    } catch (assessmentError) {
      await clearDdAnalysisLock(supabase, sessionId)
      return {
        error:
          assessmentError instanceof Error
            ? assessmentError.message
            : 'JRC GFC2020 non disponibile: analisi non completata.',
      }
    }
    if (!assessment.jrc_assessment_ok) {
      await clearDdAnalysisLock(supabase, sessionId)
      return {
        error:
          assessment.jrc_assessment_error ??
          'JRC GFC2020 non disponibile: analisi non completata. Nessun esito solo Hansen.',
      }
    }

    const { error: uploadAoiError } = await storage.storage
      .from('user-uploads')
      .upload(aoiPath, JSON.stringify(featureCollectionFromGeometries(simplified)), {
        contentType: 'application/geo+json',
        upsert: true,
      })
    if (uploadAoiError) {
      await clearDdAnalysisLock(supabase, sessionId)
      return { error: uploadAoiError.message }
    }

    const ee = getEe()
    await ensureEarthEngineInitialized()
    const aoiEe = ee.Geometry(geometriesToMapGeometry(simplified))

    const cuttingYear = parseInt(cuttingDate.slice(0, 4), 10)
    const minS2Year = Number.isFinite(cuttingYear) ? cuttingYear : 2020
    const s2Years = [2020, 2021, 2022, 2023, 2024].filter((y) => y >= minS2Year)
    const requestedS2Years = s2Years.length > 0 ? s2Years : [2024]
    const newestRequestedYear = requestedS2Years[requestedS2Years.length - 1]

    const [lossTiles, forest2020TilesResolved, sentinel2YearTilesResolved] = await Promise.all([
      getHansenLossTilesForAoi(aoiEe, cuttingDate).catch((err) => {
        console.error('[DD_LOSS_TILES_FAILED]', err instanceof Error ? err.message : err)
        return null
      }),
      getJrcForest2020TilesForAoi(aoiEe).catch((err) => {
        console.error('[DD_FOREST_TILES_FAILED]', err instanceof Error ? err.message : err)
        return null
      }),
      allowSentinel2
        ? getSentinel2YearCompositeTilesForAoi(aoiEe, requestedS2Years)
            .then((res) => (res.years.length > 0 ? res : null))
            .catch((err) => {
              console.error('[DD_S2_TILES_FAILED]', err instanceof Error ? err.message : err)
              return null
            })
        : Promise.resolve(null),
    ])

    const lastSuccessfulS2Year =
      sentinel2YearTilesResolved?.years?.length &&
      sentinel2YearTilesResolved.years[sentinel2YearTilesResolved.years.length - 1]?.year != null
        ? sentinel2YearTilesResolved.years[sentinel2YearTilesResolved.years.length - 1].year
        : null

    const completedMeta: RunMetadata = {
      run_id: runId,
      session_id: sessionId,
      user_id: userId,
      status: 'completed',
      created_at: lockStarted,
      completed_at: new Date().toISOString(),
      aoi_area_ha: assessment.aoi_area_ha,
      loss_pixel_count: assessment.loss_pixel_count_all,
      lossyear_histogram: assessment.lossyear_histogram_all,
      dataset_id: assessment.hansen_dataset_id,
      eudr_cutoff_date: EUDR_CUTOFF,
      pixel_area_m2: 900,
      artifact_paths: {
        aoi_geojson: aoiPath,
        metadata_json: reportPath,
      },
      cutting_date_iso: cuttingDate,
      eudr_refined: {
        jrc_gfc2020_dataset_id: assessment.jrc_gfc2020_dataset_id,
        jrc_gfc2020_version: assessment.jrc_gfc2020_version,
        jrc_gft_version: assessment.jrc_gft_version,
        jrc_dataset_citation: assessment.jrc_dataset_citation,
        forest_2020_ha_in_aoi: assessment.forest_2020_ha_in_aoi,
        forest_2020_pct_aoi: assessment.forest_2020_pct_aoi,
        loss_on_forest_2020_post_eudr_ha: assessment.loss_on_forest_2020_post_eudr_ha,
        loss_pixel_count_on_forest_2020_post_eudr: assessment.loss_pixel_count_on_forest_2020_post_eudr,
        loss_on_planted_2020_post_eudr_ha: assessment.loss_on_planted_2020_post_eudr_ha,
        planted_share_of_refined_loss: assessment.planted_share_of_refined_loss,
        jrc_assessment_ok: assessment.jrc_assessment_ok,
        ...(assessment.lossyear_histogram_on_forest_2020
          ? { lossyear_histogram_on_forest_2020: assessment.lossyear_histogram_on_forest_2020 }
          : {}),
        ...(assessment.jrc_assessment_error ? { jrc_assessment_error: assessment.jrc_assessment_error } : {}),
      },
      ...(assessment.forest_types_2020
        ? {
            forest_types_2020: {
              dataset_id: assessment.forest_types_2020.dataset_id,
              ha_naturally_regenerating: assessment.forest_types_2020.ha_naturally_regenerating,
              ha_primary: assessment.forest_types_2020.ha_primary,
              ha_planted: assessment.forest_types_2020.ha_planted,
              ha_forest_typed_total: assessment.forest_types_2020.ha_forest_typed_total,
              ok: assessment.forest_types_2020.ok,
              ...(assessment.forest_types_2020.error ? { error: assessment.forest_types_2020.error } : {}),
            },
          }
        : {}),
    }

    const ddSnapshot = buildDdLastRunSnapshot(completedMeta)
    // Provisional skip reason: S2 intentionally skipped, or assume render_failed until poster persists.
    const provisionalSkipReason: SnapshotSkipReason = allowSentinel2
      ? 'render_failed'
      : 's2_bbox_skipped'
    const reportPayload = buildDdReportPayload(completedMeta, ddSnapshot, Boolean(lossTiles?.dualClassMode), {
      hasSnapshot: false,
      snapshotSkipReason: provisionalSkipReason,
    })

    await storage.storage.from('user-uploads').upload(reportPath, JSON.stringify(reportPayload), {
      contentType: 'application/json',
      upsert: true,
    })

    let posterBuf: Buffer | null = null
    if (allowSentinel2) {
      posterBuf = await renderAoiMapPng(aoiEe, cuttingDate, newestRequestedYear)
      if (!posterBuf && lastSuccessfulS2Year != null && lastSuccessfulS2Year !== newestRequestedYear) {
        posterBuf = await renderAoiMapPng(aoiEe, cuttingDate, lastSuccessfulS2Year)
      }
    }

    const persisted = await persistAoiMapPng(storage, {
      reportPath,
      pngPath,
      runId,
      renderBuf: posterBuf,
    })
    // render_failed already on report when !posterBuf; distinguish persist failure when PNG existed.
    if (allowSentinel2 && posterBuf && !persisted) {
      await patchDdReportSnapshotSkipReason(storage, {
        reportPath,
        runId,
        reason: 'persist_failed',
      })
    }

    const { data: sessionRow } = await supabase
      .from('assessment_sessions')
      .select('metadata')
      .eq('id', sessionId)
      .single()
    const prevMeta = (sessionRow?.metadata as Record<string, unknown>) || {}
    const prevWithoutLock = { ...prevMeta }
    delete prevWithoutLock.dd_analysis_in_progress
    delete prevWithoutLock.dd_analysis_started_at
    delete prevWithoutLock.dd_analysis_run_id

    const { error: metaUpdateError } = await supabase
      .from('assessment_sessions')
      .update({
        metadata: {
          ...prevWithoutLock,
          dd_last_run: ddSnapshot,
          ...(ddSnapshot.triggers_non_accettabile
            ? { aoi_gate_triggered: true, aoi_gate_reasons: ddSnapshot.reasons }
            : { aoi_gate_triggered: false, aoi_gate_reasons: [] }),
        } as Json,
      })
      .eq('id', sessionId)

    if (metaUpdateError) {
      console.error('[DD_LAST_RUN_SAVE_FAILED]', {
        sessionId,
        runId,
        message: metaUpdateError.message,
      })
      return {
        runId,
        metadata: completedMeta,
        error:
          "Analisi completata e salvata su storage, ma non è stato possibile registrare l'esito sulla sessione. Ricaricare la pagina risultato o ripetere l'analisi.",
      }
    }

    return {
      runId,
      metadata: completedMeta,
      ...(lossTiles ? { lossTiles } : {}),
      ...(forest2020TilesResolved ? { forest2020Tiles: forest2020TilesResolved } : {}),
      ...(sentinel2YearTilesResolved ? { sentinel2YearTiles: sentinel2YearTilesResolved } : {}),
    }
  } catch (err) {
    await clearDdAnalysisLock(supabase, sessionId)
    return { runId, error: err instanceof Error ? err.message : String(err) }
  } finally {
    await removeStagingAoi(storage, stagingStoragePath)
  }
}

export async function runDueDiligenceAoiAnalysis(
  sessionId: string,
  aoi: unknown,
  cuttingDateIso?: string | null,
  pointBufferAreaHa?: number | null
): Promise<{
  runId?: string
  error?: string
  metadata?: RunMetadata
  lossTiles?: {
    tilesUrlTemplate: string
    attribution: string
    dualClassMode?: boolean
    tendenzaDualMode?: boolean
  }
  forest2020Tiles?: { tilesUrlTemplate: string; attribution: string }
  sentinel2YearTiles?: { years: Array<{ year: number; tilesUrlTemplate: string }>; attribution: string }
}> {
  if (!isEarthEngineConfigured()) {
    return {
      error:
        'Earth Engine non configurato. Impostare EARTH_ENGINE_PRIVATE_KEY_JSON (o _B64) con il JSON del service account.',
    }
  }
  try {
    const inlineBytes = Buffer.byteLength(JSON.stringify(aoi ?? null), 'utf8')
    if (inlineBytes > AOI_INLINE_MAX_BYTES) {
      return {
        error:
          'AOI troppo grande per essere inviata in richiesta. Carica il file GeoJSON con il pulsante di upload invece di incollare il JSON.',
      }
    }
  } catch {
    /* ignore */
  }
  const normalized = normalizeAoiInput(aoi)
  if (!normalized) {
    return {
      error:
        'AOI non valida: incolla GeoJSON Point/MultiPoint/Polygon/MultiPolygon, oppure Feature/FeatureCollection (WGS84).',
    }
  }
  return await runDueDiligenceWithNormalized(sessionId, normalized, cuttingDateIso, pointBufferAreaHa)
}

export async function runDueDiligenceAoiAnalysisFromStorage(
  sessionId: string,
  aoiStoragePath: string,
  cuttingDateIso?: string | null,
  pointBufferAreaHa?: number | null
): Promise<{
  runId?: string
  error?: string
  metadata?: RunMetadata
  lossTiles?: {
    tilesUrlTemplate: string
    attribution: string
    dualClassMode?: boolean
    tendenzaDualMode?: boolean
  }
  forest2020Tiles?: { tilesUrlTemplate: string; attribution: string }
  sentinel2YearTiles?: { years: Array<{ year: number; tilesUrlTemplate: string }>; attribution: string }
}> {
  if (!isEarthEngineConfigured()) {
    return {
      error:
        'Earth Engine non configurato. Impostare EARTH_ENGINE_PRIVATE_KEY_JSON (o _B64) con il JSON del service account.',
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: 'Non autenticato' }

  try {
    const { sessionOwnerId } = await validateSessionAccess(supabase, EUDR_TOOL_ID, sessionId)

    // Accept staging under session owner (canonical) or under the runner (legacy client upload).
    const ownerPrefix = `${sessionOwnerId}/eudr-due-diligence/${sessionId}/`
    const runnerPrefix = `${user.id}/eudr-due-diligence/${sessionId}/`
    const pathOk =
      Boolean(aoiStoragePath) &&
      (aoiStoragePath.startsWith(ownerPrefix) || aoiStoragePath.startsWith(runnerPrefix))
    if (!pathOk) {
      return { error: 'Percorso AOI non valido' }
    }

    let storage: SupabaseClient = supabase
    try {
      storage = createServiceRoleClient()
    } catch {
      /* user client — works for own staging prefix */
    }

    const { data: fileData, error: dlErr } = await storage.storage.from('user-uploads').download(aoiStoragePath)
    if (dlErr || !fileData) return { error: dlErr?.message ?? 'Download AOI fallito' }

    const text = await fileData.text()
    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes > AOI_UPLOAD_MAX_BYTES) {
      return { error: `AOI troppo grande: massimo ${AOI_UPLOAD_MAX_MB}MB` }
    }

    let parsed: unknown
    try {
      parsed = parseGeoJsonText(text)
    } catch {
      return { error: 'AOI non valida: JSON non parsabile' }
    }

    const normalized = normalizeAoiInput(parsed)
    if (!normalized) {
      return {
        error:
          'AOI non valida: caricare GeoJSON Point/MultiPoint/Polygon/MultiPolygon, oppure Feature/FeatureCollection (WGS84).',
      }
    }

    return await runDueDiligenceWithNormalized(
      sessionId,
      normalized,
      cuttingDateIso,
      pointBufferAreaHa,
      aoiStoragePath
    )
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Accesso negato' }
  }
}

/** Upload AOI staging GeoJSON under the session owner folder (service role). */
export async function stageDueDiligenceAoiForSession(
  sessionId: string,
  geoJsonText: string
): Promise<{ storagePath?: string; error?: string }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: 'Non autenticato' }

  try {
    const { sessionOwnerId } = await validateSessionAccess(supabase, EUDR_TOOL_ID, sessionId)
    const bytes = Buffer.byteLength(geoJsonText, 'utf8')
    if (bytes <= 0) return { error: 'File AOI vuoto' }
    if (bytes > AOI_UPLOAD_MAX_BYTES) {
      return { error: `AOI troppo grande: massimo ${AOI_UPLOAD_MAX_MB}MB` }
    }

    let parsed: unknown
    try {
      parsed = parseGeoJsonText(geoJsonText)
    } catch {
      return { error: 'AOI non valida: JSON non parsabile' }
    }
    const normalized = normalizeAoiInput(parsed)
    if (!normalized) {
      return {
        error:
          'AOI non valida: caricare GeoJSON Point/MultiPoint/Polygon/MultiPolygon, oppure Feature/FeatureCollection (WGS84).',
      }
    }

    if (aoiHasOverlappingPolygons(normalized.geometries as AoiGeometry[])) {
      console.warn('[DD_AOI_OVERLAP] staging AOI with overlapping polygons (dissolve on run)')
    }

    let storage: SupabaseClient
    try {
      storage = createServiceRoleClient()
    } catch {
      return { error: 'Configurazione storage mancante (SUPABASE_SERVICE_ROLE_KEY).' }
    }

    const storagePath = `${sessionOwnerId}/eudr-due-diligence/${sessionId}/aoi-upload-staging.geojson`
    const staged = JSON.stringify(simplifiedFeatureCollection(normalized.geometries))
    const { error: upErr } = await storage.storage.from('user-uploads').upload(storagePath, staged, {
      contentType: 'application/geo+json',
      upsert: true,
    })
    if (upErr) return { error: upErr.message }
    return { storagePath }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Accesso negato' }
  }
}

export async function getDueDiligenceArtifactUrl(
  sessionId: string,
  storagePath: string
): Promise<{ signedUrl?: string; error?: string }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: 'Non autenticato' }

  try {
    const { sessionOwnerId } = await validateSessionAccess(supabase, EUDR_TOOL_ID, sessionId)

    const ownerPrefix = `${sessionOwnerId}/eudr-due-diligence/${sessionId}/`
    const runnerPrefix = `${user.id}/eudr-due-diligence/${sessionId}/`
    const pathOk =
      storagePath.startsWith(ownerPrefix) ||
      storagePath.startsWith(runnerPrefix) ||
      // legacy flat path check: must include session id segment
      (storagePath.includes('/eudr-due-diligence/') && storagePath.includes(`/${sessionId}/`))
    if (!pathOk) {
      return { error: 'Percorso non valido' }
    }

    let storage: SupabaseClient
    try {
      storage = createServiceRoleClient()
    } catch {
      return { error: 'Configurazione storage mancante' }
    }

    const { data, error } = await storage.storage
      .from('user-uploads')
      .createSignedUrl(storagePath, 3600, { download: false })

    if (error) return { error: error.message }
    return { signedUrl: data.signedUrl }
  } catch {
    return { error: 'Accesso negato' }
  }
}
