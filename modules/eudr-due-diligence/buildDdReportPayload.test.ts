import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDdReportPayload } from '@/features/eudr-due-diligence/storage/buildDdReportPayload'
import type { RunMetadata } from '@/features/eudr-due-diligence/types/due-diligence-run'
import type { DdLastRunSnapshot } from '@/features/eudr-due-diligence/aoiRiskGate'
import { EUDR_AOI_LEGAL_NOTICE } from '@/features/eudr-due-diligence/constants/jrc-gfc2020'

test('report PDF include nota legale Art. 9–11 e copy V4', () => {
  const meta: RunMetadata = {
    run_id: 'run-1',
    session_id: 's1',
    user_id: 'u1',
    status: 'completed',
    created_at: '2026-12-10T10:00:00.000Z',
    dataset_id: 'UMD/hansen/global_forest_change_2024_v1_12',
    eudr_cutoff_date: '2020-12-31',
    pixel_area_m2: 900,
    loss_pixel_count: 3,
    lossyear_histogram: { '22': 3 },
    cutting_date_iso: '2022-01-01',
    aoi_area_ha: 10,
    artifact_paths: { aoi_geojson: 'a', metadata_json: 'm' },
    eudr_refined: {
      jrc_gfc2020_dataset_id: 'JRC/GFC2020/V4',
      jrc_gfc2020_version: 'V4',
      jrc_gft_version: 'V2',
      forest_2020_ha_in_aoi: 8,
      forest_2020_pct_aoi: 80,
      loss_on_forest_2020_post_eudr_ha: 0.2,
      loss_pixel_count_on_forest_2020_post_eudr: 2,
      jrc_assessment_ok: true,
    },
  }
  const snapshot: DdLastRunSnapshot = {
    run_id: 'run-1',
    completed_at: meta.created_at,
    dataset_id: meta.dataset_id,
    eudr_cutoff_date: '2020-12-31',
    loss_pixel_count: 3,
    has_loss_after_eudr_cutoff: true,
    has_loss_after_cutting_date: true,
    triggers_non_accettabile: false,
    reasons: [],
    logic_mode: 'base',
    legal_notice: EUDR_AOI_LEGAL_NOTICE,
    advisory_notes: [EUDR_AOI_LEGAL_NOTICE],
  }
  const payload = buildDdReportPayload(meta, snapshot, true)
  assert.ok(payload.methodology_bullets.some((b) => b.includes('V4')))
  assert.ok(payload.methodology_bullets.some((b) => b.includes('Art. 9')))
  assert.ok(payload.ui_blocks.some((b) => (b.body || '').includes('Art. 9')))
  assert.ok(
    payload.ui_blocks.some((b) => (b.body || '').toLowerCase().includes('nessun blocco automatico'))
  )
  const legalBlocks = payload.ui_blocks.filter((b) => (b.body || '').includes('Art. 9'))
  assert.equal(legalBlocks.length, 1)
  assert.equal(payload.has_snapshot, false)
  assert.equal(payload.snapshot_skip_reason, undefined)
})

test('report PDF espone snapshot_skip_reason (S2 skip / render)', () => {
  const meta: RunMetadata = {
    run_id: 'run-2',
    session_id: 's2',
    user_id: 'u1',
    status: 'completed',
    created_at: '2026-12-10T10:00:00.000Z',
    dataset_id: 'UMD/hansen/global_forest_change_2024_v1_12',
    eudr_cutoff_date: '2020-12-31',
    pixel_area_m2: 900,
    loss_pixel_count: 0,
    lossyear_histogram: {},
    cutting_date_iso: '2022-01-01',
    aoi_area_ha: 10,
    artifact_paths: { aoi_geojson: 'a', metadata_json: 'm' },
  }
  const snapshot: DdLastRunSnapshot = {
    run_id: 'run-2',
    completed_at: meta.created_at,
    dataset_id: meta.dataset_id,
    eudr_cutoff_date: '2020-12-31',
    loss_pixel_count: 0,
    has_loss_after_eudr_cutoff: false,
    has_loss_after_cutting_date: false,
    triggers_non_accettabile: false,
    reasons: [],
    logic_mode: 'base',
    legal_notice: EUDR_AOI_LEGAL_NOTICE,
    advisory_notes: [EUDR_AOI_LEGAL_NOTICE],
  }
  const skipped = buildDdReportPayload(meta, snapshot, false, {
    hasSnapshot: false,
    snapshotSkipReason: 's2_bbox_skipped',
  })
  assert.equal(skipped.has_snapshot, false)
  assert.equal(skipped.snapshot_skip_reason, 's2_bbox_skipped')

  const failed = buildDdReportPayload(meta, snapshot, false, {
    hasSnapshot: false,
    snapshotSkipReason: 'render_failed',
  })
  assert.equal(failed.snapshot_skip_reason, 'render_failed')
})
