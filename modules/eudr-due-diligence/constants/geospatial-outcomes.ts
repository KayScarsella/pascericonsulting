/**
 * Copy unica per esiti geospaziali EUDR (UI + PDF).
 * Una sola riga primaria per caso; nota legale Art. 9–11 una sola volta.
 */

import { HANSEN_LAST_LOSS_CALENDAR_YEAR } from './hansen-version'

/** Codici esito mostrati all'operatore (e nel doc outcomes). */
export type GeospatialOutcomeCode =
  | 'HARD_NON_ACCETTABILE'
  | 'BASE_UNDER_THRESHOLD'
  | 'PLANTED_SOFT_FLAG'
  | 'TENDENZA'
  | 'ACCETTABILE_NO_RELEVANT_LOSS'
  | 'JRC_INCOMPLETE'
  | 'MAP_TILES_MISSING'

export type GeospatialOutcomeTone = 'danger' | 'warning' | 'neutral' | 'ok'

export type GeospatialOutcomeCopy = {
  code: GeospatialOutcomeCode
  /** Etichetta breve (chip / heading PDF). */
  label: string
  /** Messaggio primario — uno solo in UI. */
  primary: string
  tone: GeospatialOutcomeTone
}

/** Nota legale Art. 9–11 — mostrare una sola volta per run. */
export const EUDR_AOI_LEGAL_NOTICE =
  'Screening geospaziale non vincolante. GFC/GFT non sostituiscono la due diligence (Art. 9–11 EUDR).'

/** Layer mappa assenti (Hansen/foresta) — avviso mappa, non verdetto hard. */
export const MAP_TILES_MISSING_IT =
  'Solo AOI — rieseguire l’analisi per i layer Hansen/foresta.'

/** Allineato a DEFAULT_MIN_LOSS_ON_FOREST_HA / PLANTED_LOSS_SOFT_FLAG_SHARE (evita cicli import). */
const MIN_HA_IT = '0,5'
const SOFT_PCT_IT = 70

/** Messaggi fissi (senza interpolazione anno). */
export const GEOSPATIAL_OUTCOME_MESSAGES = {
  HARD_NON_ACCETTABILE: {
    code: 'HARD_NON_ACCETTABILE' as const,
    label: 'Non accettabile',
    primary: `Esito non accettabile: perdita su foresta al 31/12/2020 di almeno ${MIN_HA_IT} ha (Hansen su JRC). Servono verifiche o mitigazione.`,
    tone: 'danger' as const,
  },
  BASE_UNDER_THRESHOLD: {
    code: 'BASE_UNDER_THRESHOLD' as const,
    label: 'Sotto soglia 0,5 ha',
    primary: `Nessun blocco automatico: la perdita su foresta 2020 è sotto ${MIN_HA_IT} ha. Le barre rosse del grafico mostrano solo perdita Hansen nell’AOI — sotto soglia non equivalgono a deforestazione EUDR.`,
    tone: 'neutral' as const,
  },
  PLANTED_SOFT_FLAG: {
    code: 'PLANTED_SOFT_FLAG' as const,
    label: 'Avviso piantata',
    primary: `Avviso (non blocco): almeno il ${SOFT_PCT_IT}% della perdita raffinata cade su area piantata. Probabile taglio/raccolta — documentare; non è da solo un esito «non accettabile».`,
    tone: 'warning' as const,
  },
  ACCETTABILE_NO_RELEVANT_LOSS: {
    code: 'ACCETTABILE_NO_RELEVANT_LOSS' as const,
    label: 'Accettabile',
    primary:
      'Screening accettabile: nessuna perdita rilevante su foresta 2020 rispetto ai criteri di controllo (anno di taglio incluso, se indicato).',
    tone: 'ok' as const,
  },
  JRC_INCOMPLETE: {
    code: 'JRC_INCOMPLETE' as const,
    label: 'Analisi incompleta',
    primary:
      'Analisi foresta 2020 incompleta: non si emette un verdetto hard basato solo su Hansen. Rieseguire l’analisi; se compare «Solo AOI», mancano i layer mappa.',
    tone: 'warning' as const,
  },
  MAP_TILES_MISSING: {
    code: 'MAP_TILES_MISSING' as const,
    label: 'Solo AOI',
    primary: MAP_TILES_MISSING_IT,
    tone: 'warning' as const,
  },
} satisfies Record<Exclude<GeospatialOutcomeCode, 'TENDENZA'>, GeospatialOutcomeCopy>

/** Tendenza: anno taglio dopo ultimo Hansen + loss sull’ultimo anno. */
export function tendenzaOutcomeCopy(
  cuttingYear: number,
  lastYear: number = HANSEN_LAST_LOSS_CALENDAR_YEAR
): GeospatialOutcomeCopy {
  return {
    code: 'TENDENZA',
    label: 'Tendenza alla deforestazione',
    primary: `Tendenza alla deforestazione: perdita rilevata nell’ultimo anno Hansen disponibile (${lastYear}), con data di taglio successiva (${cuttingYear}).`,
    tone: 'warning',
  }
}

/** Soft-flag con percentuale effettiva (opzionale). */
export function plantedSoftFlagPrimary(plantedSharePct?: number | null): string {
  const base = GEOSPATIAL_OUTCOME_MESSAGES.PLANTED_SOFT_FLAG.primary
  if (plantedSharePct == null || !Number.isFinite(plantedSharePct)) return base
  return `${base} (circa ${Math.round(plantedSharePct)}% su piantata).`
}

/** Alias usati da aoiRiskGate / snapshot advisory. */
export const BASE_MODE_INSUFFICIENT_EVIDENCE_IT =
  GEOSPATIAL_OUTCOME_MESSAGES.BASE_UNDER_THRESHOLD.primary

export const PLANTED_HARVEST_SOFT_FLAG_IT = GEOSPATIAL_OUTCOME_MESSAGES.PLANTED_SOFT_FLAG.primary
