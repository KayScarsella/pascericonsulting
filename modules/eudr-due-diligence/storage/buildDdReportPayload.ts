/**
 * Single JSON for storage + PDF without any GEE call later.
 * Includes histogram/colors + every text block shown on the site (EmbeddedDueDiligenceBlock).
 */

import type { RunMetadata } from '../types/due-diligence-run'
import type { DdLastRunSnapshot } from '../aoiRiskGate'
import { EUDR_AOI_LEGAL_NOTICE } from '../constants/geospatial-outcomes'
import { outcomeHeading, resolveGeospatialOutcome } from '../geospatialOutcome'
import { buildDdReplicatePayload } from './ddReplicatePayload'

export const DD_REPORT_VERSION = 2

/** Why the AOI map PNG is missing or present — drives PDF copy (no EE wait on export). */
export type SnapshotSkipReason =
  | 's2_bbox_skipped'
  | 'render_failed'
  | 'persist_failed'
  | 'ok'

export type DdReportPayload = Omit<ReturnType<typeof buildDdReplicatePayload>, 'v'> & {
  v: typeof DD_REPORT_VERSION
  /** Path in bucket for map PNG after client upload (same folder) */
  snapshot_storage_filename: string
  has_snapshot: boolean
  /** Distinguishes intentional S2 skip vs render/persist failure vs success */
  snapshot_skip_reason?: SnapshotSkipReason
  /** Ordered blocks to print in PDF — same info as website */
  ui_blocks: { heading?: string; body: string }[]
  methodology_bullets: string[]
  gate_triggers_non_accettabile: boolean
  gate_reasons: string[]
  advisory_notes: string[]
  /** ISO timestamp of completed AOI run (recovery if metadata.dd_last_run is missing) */
  completed_at?: string
  /** Full gate snapshot for recovery from storage */
  dd_last_run?: DdLastRunSnapshot
}

const METHODOLOGY_BULLETS = [
  'Hansen GFC (UMD/GLAD, Landsat ~30 m) mappa stand-replacement loss con un anno per pixel; ultimo anno disponibile nel catalogo EE attuale è il 2024 (v1.12).',
  'Il fornitore indica che il dataset non è provato per analisi areali rigorose EUDR; va usato come screening insieme ad altre evidenze.',
  'Rigorosità EUDR: nessun automatismo è al 100%; JRC GFC2020 è fonte non obbligatoria ma allineata al cut-off; logica raffinata (foresta 2020 + loss successiva + soglia ha) riduce falsi positivi.',
  'Data di taglio vs anno Hansen: se il taglio è a fine anno e la loss cade nello stesso anno, Hansen non distingue mese — usare compositi Sentinel-2 per anno o verifica manuale. Rosso = dall’anno di taglio in poi (≥); blu = solo anni precedenti.',
  'JRC GFC2020 V4 (10 m) + GFT subtypes V2 per foresta al 31/12/2020 e gate raffinato con soglia 0,5 ha; sotto soglia nessun hard gate su Hansen dell’intera AOI.',
  EUDR_AOI_LEGAL_NOTICE,
  'Per frequenza maggiore (es. Sentinel-2 ogni ~5 giorni) servono time-series dedicate oltre questo screening.',
]

export function buildDdReportPayload(
  meta: RunMetadata,
  ddSnapshot: DdLastRunSnapshot,
  dualClassMode: boolean,
  snapshot?: { hasSnapshot: boolean; snapshotSkipReason?: SnapshotSkipReason }
): DdReportPayload {
  const base = buildDdReplicatePayload({
    runId: meta.run_id,
    sessionId: meta.session_id,
    userId: meta.user_id,
    cuttingDateIso: meta.cutting_date_iso || '',
    dualClassMode,
    histogram: meta.lossyear_histogram || {},
    aoiAreaHa: meta.aoi_area_ha,
    lossPixelCount: meta.loss_pixel_count,
    datasetId: meta.dataset_id,
  })

  const outcome = resolveGeospatialOutcome(meta, ddSnapshot)
  const ui_blocks: { heading?: string; body: string }[] = [
    {
      heading: outcomeHeading(outcome.code),
      body: outcome.primary,
    },
  ]

  if (outcome.secondary) {
    ui_blocks.push({
      heading: 'Dettaglio',
      body: outcome.secondary,
    })
  }

  // Nota legale una sola volta (non ripetere in advisory duplicati)
  ui_blocks.push({
    heading: 'Nota legale',
    body: EUDR_AOI_LEGAL_NOTICE,
  })

  const ft = meta.forest_types_2020
  if (ft?.ok && ft.ha_forest_typed_total != null && ft.ha_forest_typed_total > 0) {
    ui_blocks.push({
      heading: 'Contesto tipi foresta (31/12/2020)',
      body: `JRC tipi foresta nell'Area Di Interesse: primaria ≈ ${ft.ha_primary?.toFixed(2) ?? '—'} ha, naturalmente rigenerante ≈ ${ft.ha_naturally_regenerating?.toFixed(2) ?? '—'} ha, piantata ≈ ${ft.ha_planted?.toFixed(2) ?? '—'} ha. Solo fotografia al cut-off, non evoluzione temporale.`,
    })
  } else if (ft && !ft.ok) {
    ui_blocks.push({
      body: `Tipi foresta JRC non disponibili: ${ft.error ?? '—'}`,
    })
  }

  // Dedup advisory: legal notice once; drop near-duplicates of primary
  const advisoryRaw = ddSnapshot.advisory_notes || []
  const advisory_notes = advisoryRaw.filter((note, idx) => {
    const n = note.trim()
    if (!n) return false
    if (n === EUDR_AOI_LEGAL_NOTICE || n === outcome.primary) {
      return idx === advisoryRaw.findIndex((x) => x.trim() === n)
    }
    if (n === EUDR_AOI_LEGAL_NOTICE) return false
    return true
  })
  // Ensure legal notice appears exactly once at start of advisory list for consumers
  const advisoryDeduped = [
    EUDR_AOI_LEGAL_NOTICE,
    ...advisory_notes.filter((n) => n.trim() !== EUDR_AOI_LEGAL_NOTICE),
  ]

  const { v: _omitV, ...baseRest } = base
  void _omitV
  return {
    ...baseRest,
    v: DD_REPORT_VERSION,
    snapshot_storage_filename: 'aoi_map_render.png',
    has_snapshot: snapshot?.hasSnapshot ?? false,
    ...(snapshot?.snapshotSkipReason
      ? { snapshot_skip_reason: snapshot.snapshotSkipReason }
      : {}),
    ui_blocks,
    methodology_bullets: METHODOLOGY_BULLETS,
    gate_triggers_non_accettabile: ddSnapshot.triggers_non_accettabile,
    gate_reasons: ddSnapshot.reasons || [],
    advisory_notes: advisoryDeduped,
    completed_at: meta.completed_at || meta.created_at,
    dd_last_run: ddSnapshot,
  }
}
