import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDdLastRunSnapshot } from './aoiRiskGate'
import { resolveGeospatialOutcome, resolveGeospatialOutcomeFromSnapshot } from './geospatialOutcome'
import { GEOSPATIAL_OUTCOME_MESSAGES } from './constants/geospatial-outcomes'
import { JRC_GFC2020_ASSET } from './constants/jrc-gfc2020'
import type { RunMetadata } from './types/due-diligence-run'

function runMeta(
  histogram: Record<string, number>,
  cutting: string,
  overrides: Partial<RunMetadata> = {}
): RunMetadata {
  return {
    run_id: 'run-1',
    session_id: 's1',
    user_id: 'u1',
    status: 'completed',
    created_at: '2026-12-10T10:00:00.000Z',
    dataset_id: 'UMD/hansen/global_forest_change_2024_v1_12',
    eudr_cutoff_date: '2020-12-31',
    pixel_area_m2: 900,
    loss_pixel_count: Object.values(histogram).reduce((a, b) => a + b, 0),
    lossyear_histogram: histogram,
    cutting_date_iso: cutting,
    aoi_area_ha: 13.7,
    artifact_paths: { aoi_geojson: 'a', metadata_json: 'm' },
    eudr_refined: {
      jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
      jrc_gfc2020_version: 'V4',
      jrc_gft_version: 'V2',
      forest_2020_ha_in_aoi: 13.08,
      forest_2020_pct_aoi: 95.4,
      loss_on_forest_2020_post_eudr_ha: 0.38,
      loss_pixel_count_on_forest_2020_post_eudr: 4,
      jrc_assessment_ok: true,
      lossyear_histogram_on_forest_2020: histogram,
    },
    ...overrides,
  }
}

test('sotto soglia → BASE_UNDER_THRESHOLD e chiarisce barre rosse', () => {
  const meta = runMeta({ '22': 50 }, '2022-01-01')
  const snap = buildDdLastRunSnapshot(meta)
  const o = resolveGeospatialOutcome(meta, snap)
  assert.equal(o.code, 'BASE_UNDER_THRESHOLD')
  assert.match(o.primary, /non equivalgono a deforestazione EUDR/i)
  assert.equal(o.primary, GEOSPATIAL_OUTCOME_MESSAGES.BASE_UNDER_THRESHOLD.primary)
  assert.ok(o.legalNotice.includes('Art. 9'))
})

test('raffinata ≥0,5 ha → HARD_NON_ACCETTABILE', () => {
  const meta = runMeta({ '22': 13 }, '2022-01-01', {
    eudr_refined: {
      jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
      forest_2020_ha_in_aoi: 13,
      forest_2020_pct_aoi: 90,
      loss_on_forest_2020_post_eudr_ha: 1.2,
      loss_pixel_count_on_forest_2020_post_eudr: 13,
      jrc_assessment_ok: true,
      lossyear_histogram_on_forest_2020: { '22': 13 },
      planted_share_of_refined_loss: 0.1,
      loss_on_planted_2020_post_eudr_ha: 0.12,
    },
  })
  const o = resolveGeospatialOutcome(meta, buildDdLastRunSnapshot(meta))
  assert.equal(o.code, 'HARD_NON_ACCETTABILE')
})

test('soft planted → PLANTED_SOFT_FLAG', () => {
  const meta = runMeta({ '22': 12 }, '2022-01-01', {
    eudr_refined: {
      jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
      forest_2020_ha_in_aoi: 20,
      forest_2020_pct_aoi: 90,
      loss_on_forest_2020_post_eudr_ha: 1.0,
      loss_pixel_count_on_forest_2020_post_eudr: 12,
      jrc_assessment_ok: true,
      lossyear_histogram_on_forest_2020: { '22': 12 },
      planted_share_of_refined_loss: 0.85,
      loss_on_planted_2020_post_eudr_ha: 0.85,
    },
  })
  const o = resolveGeospatialOutcome(meta, buildDdLastRunSnapshot(meta))
  assert.equal(o.code, 'PLANTED_SOFT_FLAG')
})

test('tendenza → TENDENZA', () => {
  const meta = runMeta({ '24': 20 }, '2026-01-01', {
    eudr_refined: {
      jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
      forest_2020_ha_in_aoi: 13,
      forest_2020_pct_aoi: 90,
      loss_on_forest_2020_post_eudr_ha: 0.8,
      loss_pixel_count_on_forest_2020_post_eudr: 9,
      jrc_assessment_ok: true,
      lossyear_histogram_on_forest_2020: { '24': 9 },
      planted_share_of_refined_loss: 0.1,
      loss_on_planted_2020_post_eudr_ha: 0.08,
    },
  })
  const o = resolveGeospatialOutcome(meta, buildDdLastRunSnapshot(meta))
  assert.equal(o.code, 'TENDENZA')
})

test('JRC incompleto → JRC_INCOMPLETE', () => {
  const meta = runMeta({ '24': 17 }, '2026-01-01')
  meta.eudr_refined = {
    ...meta.eudr_refined!,
    jrc_assessment_ok: false,
    jrc_assessment_error: 'oom',
  }
  const o = resolveGeospatialOutcome(meta, buildDdLastRunSnapshot(meta))
  assert.equal(o.code, 'JRC_INCOMPLETE')
})

test('nessuna loss → ACCETTABILE_NO_RELEVANT_LOSS', () => {
  const meta = runMeta({}, '2022-01-01', {
    loss_pixel_count: 0,
    eudr_refined: {
      jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
      forest_2020_ha_in_aoi: 10,
      forest_2020_pct_aoi: 80,
      loss_on_forest_2020_post_eudr_ha: 0,
      loss_pixel_count_on_forest_2020_post_eudr: 0,
      jrc_assessment_ok: true,
      lossyear_histogram_on_forest_2020: {},
    },
  })
  const o = resolveGeospatialOutcome(meta, buildDdLastRunSnapshot(meta))
  assert.equal(o.code, 'ACCETTABILE_NO_RELEVANT_LOSS')
})

test('snapshot-only path allinea codice esito al path metadata', () => {
  const meta = runMeta({ '22': 13 }, '2022-06-01')
  const snap = buildDdLastRunSnapshot(meta)
  const fromMeta = resolveGeospatialOutcome(meta, snap)
  const fromSnap = resolveGeospatialOutcomeFromSnapshot(snap)
  assert.equal(fromSnap.code, fromMeta.code)
  assert.ok(fromSnap.primary.length > 20)
})
