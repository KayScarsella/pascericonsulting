import test from 'node:test'
import assert from 'node:assert/strict'
import {
  alignReportGateWithSnapshot,
  applyTendenzaRuleToSnapshot,
  buildDdLastRunSnapshot,
  shouldSoftFlagPlantedLoss,
  snapshotNeedsTendenzaUpgrade,
  tendenzaDeforestazioneUiMessage,
  type DdLastRunSnapshot,
} from '@/features/eudr-due-diligence/aoiRiskGate'
import type { RunMetadata } from '@/features/eudr-due-diligence/types/due-diligence-run'
import {
  JRC_GFC2020_ASSET,
  JRC_GFC2020_SUBTYPES_ASSET,
  EUDR_AOI_LEGAL_NOTICE,
  PLANTED_LOSS_SOFT_FLAG_SHARE,
} from '@/features/eudr-due-diligence/constants/jrc-gfc2020'

function oldSnapshot(overrides: Partial<DdLastRunSnapshot> = {}): DdLastRunSnapshot {
  return {
    run_id: 'run-abete',
    completed_at: '2026-10-15T07:20:11.000Z',
    dataset_id: 'UMD/hansen/global_forest_change_2024_v1_12',
    eudr_cutoff_date: '2020-12-31',
    cutting_date_iso: '2026-01-01',
    loss_pixel_count: 17.247,
    has_loss_after_eudr_cutoff: true,
    has_loss_after_cutting_date: false,
    triggers_non_accettabile: false,
    reasons: [],
    loss_on_forest_2020_post_eudr_ha: 0.38,
    logic_mode: 'base',
    ...overrides,
  }
}

function runMeta(
  histogram: Record<string, number>,
  cuttingDateIso: string,
  overrides: Partial<RunMetadata> = {}
): RunMetadata {
  return {
    run_id: 'run-1',
    session_id: 'session-1',
    user_id: 'user-1',
    status: 'completed',
    created_at: '2026-10-15T07:20:11.000Z',
    dataset_id: 'UMD/hansen/global_forest_change_2024_v1_12',
    eudr_cutoff_date: '2020-12-31',
    pixel_area_m2: 900,
    loss_pixel_count: 17.247,
    lossyear_histogram: histogram,
    cutting_date_iso: cuttingDateIso,
    artifact_paths: { aoi_geojson: 'aoi.geojson', metadata_json: 'meta.json' },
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

test('copy UI tendenza include Hansen last year e anno taglio dinamico', () => {
  const msg = tendenzaDeforestazioneUiMessage(2026, 2024)
  assert.match(msg, /^Tendenza alla deforestazione:/)
  assert.match(msg, /Hansen disponibile \(2024\)/)
  assert.match(msg, /taglio successiva \(2026\)/)
})

test('default JRC assets sono GFC V4 e GFT subtypes V2', () => {
  assert.equal(JRC_GFC2020_ASSET, 'JRC/GFC2020/V4')
  assert.equal(JRC_GFC2020_SUBTYPES_ASSET, 'JRC/GFC2020_subtypes/V2')
  assert.equal(PLANTED_LOSS_SOFT_FLAG_SHARE, 0.7)
})

test('taglio 2026 e loss nel 2024 sotto 0,5 ha NON accende hard gate (base mode)', () => {
  const upgraded = applyTendenzaRuleToSnapshot(oldSnapshot(), { '24': 17.247 })
  assert.equal(upgraded.loss_on_forest_2020_post_eudr_ha, 0.38)
  assert.equal(upgraded.triggers_non_accettabile, false)
  assert.equal(upgraded.tendenza_deforestazione, undefined)
  assert.equal(upgraded.tendenza_rule_applied, true)

  const built = buildDdLastRunSnapshot(runMeta({ '24': 17.247 }, '2026-01-01'))
  assert.equal(built.logic_mode, 'base')
  assert.equal(built.triggers_non_accettabile, false)
  assert.equal(built.tendenza_deforestazione, undefined)
  assert.equal(built.tendenza_rule_applied, true)
  assert.ok((built.advisory_notes || []).some((n) => n.includes('Nessun blocco automatico')))
})

test('base mode con loss Hansen AOI non hard-triggera', () => {
  const built = buildDdLastRunSnapshot(
    runMeta({ '22': 50, '23': 20 }, '2022-01-01', {
      loss_pixel_count: 70,
      eudr_refined: {
        jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
        forest_2020_ha_in_aoi: 10,
        forest_2020_pct_aoi: 80,
        loss_on_forest_2020_post_eudr_ha: 0.2,
        loss_pixel_count_on_forest_2020_post_eudr: 2,
        jrc_assessment_ok: true,
        lossyear_histogram_on_forest_2020: { '22': 2 },
      },
    })
  )
  assert.equal(built.logic_mode, 'base')
  assert.equal(built.triggers_non_accettabile, false)
  assert.ok((built.advisory_notes || []).some((n) => n.includes(EUDR_AOI_LEGAL_NOTICE) || n.includes('Art. 9')))
})

test('raffinata ≥0,5 ha con loss post-taglio hard-triggera', () => {
  const built = buildDdLastRunSnapshot(
    runMeta({ '22': 10 }, '2022-01-01', {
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
  )
  assert.equal(built.logic_mode, 'raffinata')
  assert.equal(built.triggers_non_accettabile, true)
  assert.equal(built.planted_soft_flag, undefined)
})

test('soft-flag planted ≥70% senza hard gate se non-planted <0,5 ha', () => {
  assert.equal(
    shouldSoftFlagPlantedLoss({
      refinedLossHa: 1.0,
      plantedLossHa: 0.85,
      plantedShare: 0.85,
    }),
    true
  )
  assert.equal(
    shouldSoftFlagPlantedLoss({
      refinedLossHa: 1.0,
      plantedLossHa: 0.4,
      plantedShare: 0.4,
    }),
    false
  )
  // share alta ma non-planted ≥0.5 → no soft-flag (hard resta)
  assert.equal(
    shouldSoftFlagPlantedLoss({
      refinedLossHa: 2.0,
      plantedLossHa: 1.45,
      plantedShare: 0.725,
    }),
    false
  )

  const built = buildDdLastRunSnapshot(
    runMeta({ '22': 12 }, '2022-01-01', {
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
  )
  assert.equal(built.triggers_non_accettabile, false)
  assert.equal(built.planted_soft_flag, true)
  assert.ok((built.advisory_notes || []).some((n) => /piantata|taglio\/raccolta/i.test(n)))
})

test('mixed sotto soglia planted share resta hard gate', () => {
  const built = buildDdLastRunSnapshot(
    runMeta({ '22': 12 }, '2022-01-01', {
      eudr_refined: {
        jrc_gfc2020_dataset_id: JRC_GFC2020_ASSET,
        forest_2020_ha_in_aoi: 20,
        forest_2020_pct_aoi: 90,
        loss_on_forest_2020_post_eudr_ha: 1.0,
        loss_pixel_count_on_forest_2020_post_eudr: 12,
        jrc_assessment_ok: true,
        lossyear_histogram_on_forest_2020: { '22': 12 },
        planted_share_of_refined_loss: 0.5,
        loss_on_planted_2020_post_eudr_ha: 0.5,
      },
    })
  )
  assert.equal(built.triggers_non_accettabile, true)
  assert.equal(built.planted_soft_flag, undefined)
})

test('tendenza raffinata ≥0,5 ha con taglio 2026 e loss 2024 hard-triggera', () => {
  const built = buildDdLastRunSnapshot(
    runMeta({ '24': 20 }, '2026-01-01', {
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
  )
  assert.equal(built.logic_mode, 'raffinata')
  assert.equal(built.triggers_non_accettabile, true)
  assert.equal(built.tendenza_deforestazione, true)
})

test('taglio 2026 senza loss nel 2024 lascia il gate spento e marca la regola', () => {
  const upgraded = applyTendenzaRuleToSnapshot(oldSnapshot(), { '22': 5 })
  assert.equal(upgraded.triggers_non_accettabile, false)
  assert.equal(upgraded.tendenza_deforestazione, undefined)
  assert.equal(upgraded.tendenza_rule_applied, true)

  const built = buildDdLastRunSnapshot(runMeta({ '22': 5 }, '2026-01-01'))
  assert.equal(built.triggers_non_accettabile, false)
  assert.equal(built.tendenza_deforestazione, undefined)
  assert.equal(built.tendenza_rule_applied, true)
})

test('snapshot con regola già applicata non viene ricalcolato', () => {
  const marked = oldSnapshot({ tendenza_rule_applied: true, triggers_non_accettabile: false })
  const result = applyTendenzaRuleToSnapshot(marked, { '24': 17.247 })
  assert.equal(result, marked)
  assert.equal(result.triggers_non_accettabile, false)
  assert.equal(snapshotNeedsTendenzaUpgrade(marked), false)
  assert.equal(snapshotNeedsTendenzaUpgrade(oldSnapshot()), true)
})

test('JRC non calcolato non accende il gate Hansen', () => {
  const meta = runMeta({ '24': 17.247 }, '2026-01-01')
  meta.eudr_refined = {
    ...meta.eudr_refined!,
    jrc_assessment_ok: false,
    jrc_assessment_error: 'User memory limit exceeded',
  }
  const built = buildDdLastRunSnapshot(meta)
  assert.equal(built.triggers_non_accettabile, false)
  assert.equal(built.tendenza_deforestazione, undefined)
})

test('snapshot include legal notice Art. 9–11', () => {
  const built = buildDdLastRunSnapshot(runMeta({ '22': 1 }, '2022-01-01'))
  assert.equal(built.legal_notice, EUDR_AOI_LEGAL_NOTICE)
  assert.ok((built.advisory_notes || []).some((n) => n.includes('Art. 9')))
})

test('il report PDF sostituisce il messaggio di assenza deforestazione (solo raffinata)', () => {
  const snapshot = applyTendenzaRuleToSnapshot(
    oldSnapshot({
      logic_mode: 'raffinata',
      loss_on_forest_2020_post_eudr_ha: 0.8,
    }),
    { '24': 4 }
  )
  assert.equal(snapshot.triggers_non_accettabile, true)
  const aligned = alignReportGateWithSnapshot(
    {
      gate_triggers_non_accettabile: false,
      gate_reasons: [] as string[],
      ui_blocks: [
        {
          heading: 'Messaggio sintetico',
          body: "Le coordinate inserite non evidenziano la presenza di deforestazione per l'anno di taglio.",
        },
      ],
    },
    snapshot
  )
  assert.equal(aligned.gate_triggers_non_accettabile, true)
  assert.equal(aligned.ui_blocks?.[0]?.heading, 'Tendenza alla deforestazione')
  assert.match(aligned.ui_blocks?.[0]?.body ?? '', /2026/)
  assert.equal(aligned.gate_reasons?.[0], snapshot.reasons[0])
})
