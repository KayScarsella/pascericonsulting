import type { EudrDdsType } from '@core/types/session'

export type { EudrDdsType }

export const EUDR_DDS_SEMPLIFICATA_APPENDIX =
  "Dichiarazione di Dovuta Diligenza Semplificata ai sensi dell'Articolo 13 del Regolamento (UE) 2023/1115 (EUDR)"

export const EUDR_DDS_STANDARD_LABEL =
  "Dichiarazione di Dovuta Diligenza standard ai sensi dell'articolo 8 del Regolamento (UE) 2023/1115 (EUDR)"

/** Testo legacy Art. 10–11 (sessioni salvate prima dell'aggiornamento). */
export const EUDR_DDS_STANDARD_LABEL_LEGACY =
  'Dichiarazione di Dovuta Diligenza ai sensi degli articoli 10–11 del Regolamento (UE) 2023/1115 (EUDR)'

export const EUDR_DDS_STANDARD_PDF_LABEL = EUDR_DDS_STANDARD_LABEL

/** Semplificata: un solo paese a basso rischio (RB) + catena semplice. */
const MAX_COUNTRIES_SEMPLIFICATA = 1

export type EudrChainComplexity = 'semplice' | 'non_semplice'

export type EudrDdsDeterminationInput = {
  /** Risposta domanda 4) Complessità della catena */
  chainComplexity: EudrChainComplexity | null
  countryCount: number
  countryRiskCodes: string[]
  isRiskTrascurabile: boolean
  aoiGateTriggered?: boolean
}

/**
 * Parse catena answer. Accepts current select values and legacy numeric counts
 * stored on the same question id before it became "Complessità della catena"
 * (1–3 → semplice, ≥4 → non_semplice — matches the option copy).
 */
export function parseEudrChainComplexity(
  raw: string | null | undefined
): EudrChainComplexity | null {
  const v = String(raw ?? '')
    .trim()
    .toLowerCase()
  if (v === 'semplice' || v === 'non_semplice') return v

  const n = Number.parseInt(v, 10)
  if (Number.isFinite(n) && n >= 1) {
    return n < 4 ? 'semplice' : 'non_semplice'
  }
  return null
}

export function determineEudrDdsType(input: EudrDdsDeterminationInput): EudrDdsType {
  if (input.aoiGateTriggered) return 'standard'
  if (!input.isRiskTrascurabile) return 'standard'
  if (input.chainComplexity !== 'semplice') return 'standard'
  if (input.countryCount !== MAX_COUNTRIES_SEMPLIFICATA) return 'standard'
  // Require an explicit RB code for that single country (do not treat [] as "all RB").
  if (input.countryRiskCodes.length !== MAX_COUNTRIES_SEMPLIFICATA) return 'standard'

  const allLowRisk = input.countryRiskCodes.every((code) => code.toUpperCase() === 'RB')
  if (allLowRisk) return 'semplificata'

  return 'standard'
}

export function getEudrDdsDisplayLabel(ddsType: EudrDdsType): string {
  return ddsType === 'semplificata' ? 'DDS Semplificata (Art. 13)' : 'DDS Standard (Art. 8)'
}

export function getEudrDdsPdfOutcomeLine(ddsType: EudrDdsType): string {
  return ddsType === 'semplificata'
    ? EUDR_DDS_SEMPLIFICATA_APPENDIX
    : EUDR_DDS_STANDARD_PDF_LABEL
}

/** Rimuove appendix DDS già inclusi in outcomeDescription per evitare duplicati nel PDF. */
export function stripEudrDdsAppendix(description: string): string {
  let text = (description || '').trim()
  for (const appendix of [
    EUDR_DDS_SEMPLIFICATA_APPENDIX,
    EUDR_DDS_STANDARD_LABEL,
    EUDR_DDS_STANDARD_LABEL_LEGACY,
  ]) {
    if (text.includes(appendix)) {
      text = text.replace(appendix, '').replace(/\n{2,}/g, '\n\n').trim()
    }
  }
  return text
}

/** Append DDS regulatory line(s) to the risk outcome description when risk is trascurabile. */
export function buildEudrOutcomeDescription(
  baseDescription: string,
  ddsType: EudrDdsType,
  isRiskTrascurabile: boolean
): string {
  const base = (baseDescription || '').trim()
  if (!isRiskTrascurabile) return base

  const appendix =
    ddsType === 'semplificata' ? EUDR_DDS_SEMPLIFICATA_APPENDIX : EUDR_DDS_STANDARD_LABEL

  if (!appendix) return base
  if (base.includes(appendix)) return base
  return `${base}\n\n${appendix}`
}
