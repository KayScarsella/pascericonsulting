/**
 * Pure decision for Hansen map/chart coloring (no Earth Engine).
 * Dual-class rosso/blu needs a cutting year within or after the Hansen catalog.
 */

import { HANSEN_LAST_LOSS_CALENDAR_YEAR, HANSEN_LOSSYEAR_MAX_BAND } from '../constants/hansen-version'

export type HansenMapClassification =
  /** Blu = 2021…cut-1; rosso = ≥ anno taglio (incluso). */
  | { mode: 'dual'; cutBand: number; cuttingYear: number }
  /**
   * Taglio dopo l'ultimo anno Hansen: non esiste loss «post-taglio» nel catalogo.
   * Rosso = ultimo anno Hansen (evidenza tendenza); blu = 2021…last-1.
   */
  | { mode: 'tendenza-dual'; lastBand: number; cuttingYear: number }
  /** Senza data taglio valida: gradient blu per lossyear post-EUDR. */
  | { mode: 'year-gradient' }

export function parseCuttingCalendarYear(iso: string | null | undefined): number | null {
  if (!iso || !/^\d{4}/.test(iso)) return null
  const y = parseInt(iso.slice(0, 4), 10)
  return Number.isFinite(y) ? y : null
}

/** Band Hansen (1…N) for a calendar year, or null if before 2001. */
export function calendarYearToHansenBand(calendarYear: number): number | null {
  const band = calendarYear - 2000
  if (band < 1) return null
  return band
}

/**
 * How the Hansen overlay (and matching chart) should color loss given the cutting date.
 * Cutting years after the Hansen catalog used to fall through to year-gradient (no rosso).
 */
export function resolveHansenMapClassification(
  cuttingDateIso?: string | null
): HansenMapClassification {
  const cuttingYear = parseCuttingCalendarYear(cuttingDateIso ?? undefined)
  if (cuttingYear == null) return { mode: 'year-gradient' }

  const band = calendarYearToHansenBand(cuttingYear)
  if (band == null) return { mode: 'year-gradient' }

  if (cuttingYear > HANSEN_LAST_LOSS_CALENDAR_YEAR) {
    return {
      mode: 'tendenza-dual',
      lastBand: HANSEN_LOSSYEAR_MAX_BAND,
      cuttingYear,
    }
  }

  return { mode: 'dual', cutBand: band, cuttingYear }
}

/** Chart/map: is this calendar year painted rosso under the active classification? */
export function isHansenLossYearRed(
  calendarYear: number,
  classification: HansenMapClassification
): boolean {
  if (classification.mode === 'dual') {
    return calendarYear >= classification.cuttingYear
  }
  if (classification.mode === 'tendenza-dual') {
    return calendarYear === HANSEN_LAST_LOSS_CALENDAR_YEAR
  }
  return false
}
