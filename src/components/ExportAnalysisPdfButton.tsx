'use client'

import { useState } from 'react'
import { FileDown, Loader2 } from 'lucide-react'
import type { jsPDF } from 'jspdf'
import type { RiskDetail } from '@core/risk-calculator'
import {
  getEudrDdsPdfOutcomeLine,
  stripEudrDdsAppendix,
} from '@/lib/eudr-dds-determination'
import type { EudrDdsType } from '@core/types/session'

const DISCLAIMER_EUTR =
  "Il rapporto è stato generato tramite il portale timber tutor di Pasceri Consulting. La responsabilità della valutazione della trascurabilità del rischio ricade esclusivamente sull'operatore EUTR che utilizza tale strumento informatico."
const DISCLAIMER_EUDR =
  "Il rapporto è stato generato tramite il portale EUDR tutor di Pasceri Consulting. La responsabilità della valutazione della trascurabilità del rischio ricade esclusivamente sull'operatore che utilizza tale strumento informatico."

const THRESHOLD = 0.30

const TEMPLATE_TEAL: [number, number, number] = [0, 112, 192] // Office blue (EUTR / Timber)
/** Brand green from EUDR DOCX mockup (#006613) */
const EUDR_BRAND: [number, number, number] = [0, 102, 19]
const EUDR_TABLE_BORDER: [number, number, number] = [198, 198, 198] // #C6C6C6
const TEMPLATE_YELLOW: [number, number, number] = [254, 222, 0] // #FEDE00 (soglia grafico)
const HEADER_LOGO_W = 54
const HEADER_LOGO_H = 16
const TABLE_BODY_GRAY: [number, number, number] = [242, 242, 242]

async function registerMontserratFont(doc: jsPDF): Promise<boolean> {
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const [regRes, boldRes] = await Promise.all([
      fetch(`${origin}/fonts/Montserrat-Regular.ttf`),
      fetch(`${origin}/fonts/Montserrat-Bold.ttf`),
    ])
    if (!regRes.ok || !boldRes.ok) return false
    const [regBuf, boldBuf] = await Promise.all([regRes.arrayBuffer(), boldRes.arrayBuffer()])
    const toBase64 = (buf: ArrayBuffer) => {
      const bytes = new Uint8Array(buf)
      let binary = ''
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
      }
      return btoa(binary)
    }
    doc.addFileToVFS('Montserrat-Regular.ttf', toBase64(regBuf))
    doc.addFileToVFS('Montserrat-Bold.ttf', toBase64(boldBuf))
    doc.addFont('Montserrat-Regular.ttf', 'Montserrat', 'normal')
    doc.addFont('Montserrat-Bold.ttf', 'Montserrat', 'bold')
    return true
  } catch {
    return false
  }
}

export interface SectionForPdf {
  sectionTitle: string
  questions: {
    questionId: string
    questionText: string
    answerText: string
    riskIndex?: number
    mitigation?: { previousLabel: string; newLabel: string; date: string; comment?: string | null }[]
  }[]
}

/** Da dd_report.json — replica PDF senza GEE; screenshot mappa se cattura riuscita */
export interface DdPdfPayload {
  cutting_date_iso: string
  cutting_year: number
  dual_class_mode: boolean
  color_blue: string
  color_red: string
  lossyear_histogram: Record<string, number>
  aoi_area_ha?: number
  loss_pixel_count?: number
  legend_blue: string
  legend_red: string
  sources_limits: string
  has_snapshot?: boolean
  snapshot_storage_filename?: string
  /**
   * From dd_report.json — why map PNG is missing/present.
   * Used for PDF copy only; export never waits on Earth Engine.
   */
  snapshot_skip_reason?: 's2_bbox_skipped' | 'render_failed' | 'persist_failed' | 'ok'
  /** Impostato lato server; in handleClick si scarica e si passa come data URL */
  dd_snapshot_signed_url?: string
  /** Impostato in handleClick prima di buildPdf */
  dd_snapshot_image_data_url?: string
  /** Set in handleClick when signed URL was present but fetch/read failed */
  dd_snapshot_fetch_failed?: boolean
  ui_blocks?: { heading?: string; body: string }[]
  methodology_bullets?: string[]
  gate_triggers_non_accettabile?: boolean
  gate_reasons?: string[]
  advisory_notes?: string[]
}

export interface ExportAnalysisPdfProps {
  /** Forza comportamenti specifici regolamento (wrapping titoli, disclaimer default, ecc.) */
  variant?: 'EUDR' | 'EUTR'
  nomeOperazione: string
  /** Dati operatore (profilo) per sezione PDF "Dati operatore" */
  userProfile?: {
    full_name?: string | null
    ragione_sociale?: string | null
    cf_partita_iva?: string | null
    indirizzo?: string | null
    cap?: string | null
    citta?: string | null
    provincia?: string | null
    recapito_telefonico?: string | null
    email?: string | null
  } | null
  /** Disclaimer personalizzato (es. EUDR vs EUTR) */
  disclaimerText?: string
  outcome: 'accettabile' | 'non accettabile'
  outcomeDescription: string
  specieName: string
  countryName: string
  countryHasConflicts: boolean
  expiryDate: string | null
  overallRisk: number
  details: RiskDetail[]
  sectionsForPdf: SectionForPdf[]
  sessionId: string
  baseEvaluationCode?: number | null
  /** Tipo DDS EUDR (semplificata / standard) — stampato nel box esito e in tabella sintesi */
  ddsType?: EudrDdsType
  /** Opzionale: screening AOI — grafico a barre con colori blu/rosso come in app */
  ddPdfPayload?: DdPdfPayload | null
}

async function fetchLogoAsDataUrl(): Promise<{ dataUrl: string; format: 'JPEG' | 'PNG' } | null> {
  try {
    const res = await fetch(
      `${typeof window !== 'undefined' ? window.location.origin : ''}/pasceri-consulting-logo.png`
    )
    if (!res.ok) return null
    const blob = await res.blob()
    const dataUrl = await new Promise<string | null>((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve((r.result as string) || null)
      r.onerror = () => resolve(null)
      r.readAsDataURL(blob)
    })
    return dataUrl ? { dataUrl, format: 'PNG' as const } : null
  } catch {
    return null
  }
}

async function buildPdf(
  props: ExportAnalysisPdfProps,
  logoResult: { dataUrl: string; format: 'JPEG' | 'PNG' } | null
): Promise<jsPDF> {
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  const autoTable = autoTableMod.default

  const {
    variant,
    nomeOperazione,
    userProfile,
    disclaimerText,
    outcome,
    outcomeDescription,
    specieName,
    countryName,
    countryHasConflicts,
    expiryDate,
    overallRisk,
    details,
    sectionsForPdf,
    sessionId,
    baseEvaluationCode,
    ddsType,
    ddPdfPayload,
  } = props

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageW = 210
  const pageH = 297
  const margin = 14
  let y = margin

  const isAccettabile = outcome === 'accettabile'
  const resolvedVariant: 'EUDR' | 'EUTR' =
    variant ??
    (Boolean((disclaimerText || '').includes('operatore EUDR') || (disclaimerText || '').trim() === DISCLAIMER_EUDR.trim())
      ? 'EUDR'
      : 'EUTR')
  const isEudrPdf = resolvedVariant === 'EUDR'
  const brandColor: [number, number, number] = isEudrPdf ? EUDR_BRAND : TEMPLATE_TEAL
  let fontFamily = 'helvetica'
  if (isEudrPdf && (await registerMontserratFont(doc))) {
    fontFamily = 'Montserrat'
  }
  const setPdfFont = (style: 'normal' | 'bold' = 'normal') => {
    doc.setFont(fontFamily, style)
  }
  const tableHeadStyles = (fontSize = 11) => ({
    fillColor: brandColor,
    textColor: [255, 255, 255] as [number, number, number],
    fontStyle: 'bold' as const,
    fontSize,
    font: fontFamily,
  })
  const tableBodyStyles = (fontSize = 10) => ({
    fontSize,
    fillColor: TABLE_BODY_GRAY,
    font: fontFamily,
  })
  const tableThemeExtras = isEudrPdf
    ? { styles: { lineColor: EUDR_TABLE_BORDER, lineWidth: 0.1, font: fontFamily } }
    : { styles: { font: fontFamily } }
  const formatValue = (value: unknown) => String(value ?? '').trim() || '—'
  const addressLine = [
    userProfile?.indirizzo,
    [userProfile?.cap, userProfile?.citta].filter(Boolean).join(' '),
    userProfile?.provincia ? `(${userProfile.provincia})` : '',
  ]
    .filter((p) => String(p || '').trim())
    .join(', ')
  const companyLabel = formatValue(userProfile?.ragione_sociale || userProfile?.full_name)
  const analysisCode =
    baseEvaluationCode != null && Number.isFinite(baseEvaluationCode)
      ? String(baseEvaluationCode)
      : sessionId.slice(0, 8).toUpperCase()

  /**
   * Normalizza spaziature “non semantiche” (tabs, doppi spazi, nbsp) che in PDF
   * possono diventare “buchi” visivi. Preserva gli a-capo.
   */
  const normalizePdfText = (input: unknown): string => {
    const raw = String(input ?? '')
    if (!raw) return ''
    const cleaned = raw
      .replace(/\u00a0/g, ' ')
      .replace(/\u200b/g, '') // zero-width space
      .split(/\r?\n/)
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter((line) => line.length > 0)
      .join('\n')

    const fixLetterSpacedRuns = (line: string) => {
      let s = line
      // Unisci run di lettere spaziatissime: "R o s s o" -> "Rosso"
      s = s.replace(/(?:\p{L}\s){5,}\p{L}/gu, (m) => m.replace(/\s+/g, ''))
      // Unisci run di cifre spaziatissime: "2 0 2 3" -> "2023"
      s = s.replace(/(?:\d\s){3,}\d/g, (m) => m.replace(/\s+/g, ''))
      // Ripulisci apostrofi/punteggiatura
      s = s
        .replace(/\s*'\s*/g, "'")
        .replace(/\s+([,:;.!?])/g, '$1')
        .replace(/([(\["“‘])\s+/g, '$1')
        .replace(/\s+([)\]"”’])/g, '$1')
      return s
    }

    // Alcune stringhe (da JSON/HTML) arrivano “letter-spaced” (una lettera per token).
    // Ricompone in modo aggressivo ma solo su run lunghi, lasciando intatte le frasi normali.
    return cleaned
      .split('\n')
      .map((line) => fixLetterSpacedRuns(line))
      .join('\n')
      .replace(/[’‘]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/…/g, '...')
      .replace(/—/g, '-')
      .replace(/≈/g, '~')
      .replace(/≥/g, '>=')
      .replace(/≤/g, '<=')
      .replace(/∩/g, '∩') // keep if font supports; replaced below if not
      .replace(/∪/g, 'U')
      // Drop any remaining non-latin1 chars (jsPDF core fonts are WinAnsi-ish)
      .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '')
  }

  const drawSectionDivider = (title: string, titleSize = 16) => {
    if (y > pageH - 30) {
      doc.addPage()
      y = margin
    }
    doc.setDrawColor(brandColor[0], brandColor[1], brandColor[2])
    doc.setLineWidth(0.6)
    doc.line(margin, y, pageW - margin, y)
    y += 5
    setPdfFont('bold')
    doc.setFontSize(titleSize)
    doc.setTextColor(brandColor[0], brandColor[1], brandColor[2])
    doc.text(title, margin, y)
    doc.setTextColor(0, 0, 0)
    y += 5
    doc.setDrawColor(210, 210, 210)
    doc.setLineWidth(0.2)
    doc.line(margin, y, pageW - margin, y)
    y += 6
  }

  // 1. Logo in alto a destra + titolo + barra superiore
  const topLogoY = 8
  if (logoResult) {
    const xLogo = pageW - margin - HEADER_LOGO_W
    try {
      doc.addImage(logoResult.dataUrl, logoResult.format, xLogo, topLogoY, HEADER_LOGO_W, HEADER_LOGO_H)
    } catch {
      /* ignore */
    }
  }
  y = 28
  const regulationLabel = resolvedVariant === 'EUDR' ? 'EUDR' : 'Timber Regulation'
  const mainTitle = isEudrPdf
    ? `VALUTAZIONE DEL RISCHIO ${regulationLabel}`
    : `Valutazione del Rischio ${regulationLabel}`
  doc.setFontSize(isEudrPdf ? 18 : 21)
  setPdfFont('bold')
  doc.setTextColor(brandColor[0], brandColor[1], brandColor[2])
  doc.text(mainTitle, margin, y)
  doc.setTextColor(0, 0, 0)
  y += 5

  const contactParts = [
    companyLabel !== '—' ? companyLabel : '',
    addressLine.trim() || '',
    String(userProfile?.recapito_telefonico || '').trim(),
    String(userProfile?.email || '').trim(),
  ].filter(Boolean)
  const contactLineCount = Math.max(contactParts.length, 2)
  const barTop = y
  const barH = Math.max(24, 4 + contactLineCount * 6.2)
  doc.setFillColor(isEudrPdf ? 245 : 236, isEudrPdf ? 248 : 246, isEudrPdf ? 245 : 246)
  doc.rect(margin, barTop, pageW - 2 * margin, barH, 'F')
  doc.setDrawColor(isEudrPdf ? 210 : 210, isEudrPdf ? 220 : 230, isEudrPdf ? 210 : 230)
  doc.rect(margin, barTop, pageW - 2 * margin, barH)

  const supplierX = margin + 3
  y = barTop + 6
  doc.setFontSize(10)
  setPdfFont('normal')
  for (const line of contactParts.length > 0 ? contactParts : [companyLabel, formatValue(addressLine)]) {
    doc.text(line, supplierX, y, { maxWidth: pageW - 2 * margin - 6 })
    y += 6.2
  }
  y = barTop + barH + 7

  const outcomeLabels = {
    acceptable: 'Rischio Trascurabile',
    unacceptable: 'Rischio Non Trascurabile',
  } as const

  // Esito in evidenza prima della sintesi analisi (dettaglio dentro il box verde/rosso)
  const nonAcceptableMessage =
    'Esito non trascurabile non è conforme alla normativa EUDR a causa di evidenza geospaziale di possibile deforestazione. Sono necessarie verifiche e/o mitigazione.'
  const ddsOutcomeLine =
    isEudrPdf && ddsType ? getEudrDdsPdfOutcomeLine(ddsType) : null
  const outcomeTextWidth = pageW - 2 * margin - 10
  const mainOutcomeText = isAccettabile
    ? stripEudrDdsAppendix((outcomeDescription || '').trim()) || '—'
    : nonAcceptableMessage
  const mainOutcomeLines = doc.splitTextToSize(mainOutcomeText, outcomeTextWidth)
  const ddsOutcomeLines = ddsOutcomeLine
    ? doc.splitTextToSize(ddsOutcomeLine, outcomeTextWidth)
    : []
  const outcomeBoxH =
    16 +
    mainOutcomeLines.length * 4.2 +
    (ddsOutcomeLines.length > 0 ? 4 + ddsOutcomeLines.length * 4.2 : 0)
  const outcomeColor: [number, number, number] = isAccettabile
    ? isEudrPdf
      ? EUDR_BRAND
      : [74, 124, 46]
    : [185, 28, 28]
  const outcomeBg: [number, number, number] = isAccettabile ? [232, 245, 226] : [254, 242, 242]
  doc.setFillColor(outcomeBg[0], outcomeBg[1], outcomeBg[2])
  doc.roundedRect(margin, y, pageW - 2 * margin, outcomeBoxH, 2, 2, 'F')
  doc.setDrawColor(outcomeColor[0], outcomeColor[1], outcomeColor[2])
  doc.setLineWidth(0.4)
  doc.line(margin + 2, y + 1.5, margin + 2, y + outcomeBoxH - 1.5)
  doc.setFontSize(13)
  setPdfFont('bold')
  doc.setTextColor(outcomeColor[0], outcomeColor[1], outcomeColor[2])
  doc.text(isAccettabile ? outcomeLabels.acceptable : outcomeLabels.unacceptable, margin + 6, y + 7)
  doc.setFontSize(9)
  setPdfFont('normal')
  doc.text(`Indice massimo: ${overallRisk.toFixed(2)}`, margin + 6, y + 13)
  doc.setFontSize(8.5)
  doc.setTextColor(outcomeColor[0], outcomeColor[1], outcomeColor[2])
  doc.text(mainOutcomeLines, margin + 6, y + 17)
  if (ddsOutcomeLines.length > 0) {
    const ddsY = y + 17 + mainOutcomeLines.length * 4.2 + 4
    doc.text(ddsOutcomeLines, margin + 6, ddsY)
  }
  doc.setTextColor(0, 0, 0)
  y += outcomeBoxH + 6

  // 2. Tabella riepilogo progetto con codice sessione base.
  autoTable(doc, {
    startY: y,
    head: [[isEudrPdf ? 'SINTESI RICHIESTA' : 'Sintesi richiesta', '']],
    body: [
      ['Codice analisi', analysisCode],
      ['Operazione', nomeOperazione],
      ['Specie', specieName],
      ['Paese', countryName + (countryHasConflicts ? ' (Conflitti)' : '')],
      ['Scadenza', expiryDate ? new Date(expiryDate).toLocaleDateString('it-IT') : '—'],
      ['Rischio complessivo (MAX)', overallRisk.toFixed(2)],
      ['Esito', isAccettabile ? outcomeLabels.acceptable : outcomeLabels.unacceptable],
      ...(ddsOutcomeLine ? [['Tipo DDS', ddsOutcomeLine] as [string, string]] : []),
    ],
    margin: { left: margin, right: margin },
    theme: 'grid',
    ...tableThemeExtras,
    headStyles: tableHeadStyles(11),
    bodyStyles: tableBodyStyles(10),
    columnStyles: {
      0: { cellWidth: 70, fontStyle: 'bold' },
      1: { cellWidth: pageW - 2 * margin - 70 },
    },
    pageBreak: 'auto',
  })
  const docWithTableHeader = doc as jsPDF & { lastAutoTable?: { finalY: number } }
  y = (docWithTableHeader.lastAutoTable?.finalY ?? y) + 6

  autoTable(doc, {
    startY: y,
    head: [[isEudrPdf ? 'DATI OPERATORE' : 'Dati operatore', '']],
    body: [
      ['Ragione sociale / Nome', companyLabel],
      ['CF / P.IVA', formatValue(userProfile?.cf_partita_iva)],
      ['Indirizzo', formatValue(addressLine)],
      ['Telefono', formatValue(userProfile?.recapito_telefonico)],
      [isEudrPdf ? 'E-mail' : 'Email', formatValue(userProfile?.email)],
    ],
    margin: { left: margin, right: margin },
    theme: 'grid',
    ...tableThemeExtras,
    headStyles: tableHeadStyles(11),
    bodyStyles: tableBodyStyles(10),
    columnStyles: {
      0: { cellWidth: 70, fontStyle: 'bold' },
      1: { cellWidth: pageW - 2 * margin - 70 },
    },
    pageBreak: 'auto',
  })
  y = (docWithTableHeader.lastAutoTable?.finalY ?? y) + 6
  if (!isAccettabile) {
    y += 2
  }

  // 4. Report di dettaglio (tabelle)
  const reportTitle = 'Report analisi (dettaglio risposte)'
  const drawReportHeaderOnce = () => {
    const headerH = 10
    doc.setFillColor(brandColor[0], brandColor[1], brandColor[2])
    doc.rect(margin, y, pageW - 2 * margin, headerH, 'F')
    doc.setTextColor(255, 255, 255)
    setPdfFont('bold')
    doc.setFontSize(11)
    doc.text(reportTitle, margin + 3, y + 6.8)
    doc.setTextColor(0, 0, 0)
    y += headerH + 8
  }

  // EUDR: keep Verifica / Informazioni preliminari as separate sections (no A+B merge).
  // Timber (EUTR): keep letter prefixes for section titles.
  const sectionsForPdfMerged: SectionForPdf[] = [...sectionsForPdf]
  if (!isEudrPdf && sectionsForPdfMerged.length >= 2) {
    const firstTitle = normalizePdfText(sectionsForPdfMerged[0].sectionTitle).toUpperCase()
    const secondTitle = normalizePdfText(sectionsForPdfMerged[1].sectionTitle).toUpperCase()
    const firstIsA = firstTitle.startsWith('A)') || firstTitle.startsWith('A.')
    const secondIsB = secondTitle.startsWith('B)') || secondTitle.startsWith('B.')
    if (firstIsA && secondIsB) {
      const mergedFirst: SectionForPdf = {
        sectionTitle: 'A) INFORMAZIONI PRELIMINARI',
        questions: [...sectionsForPdfMerged[0].questions, ...sectionsForPdfMerged[1].questions],
      }
      sectionsForPdfMerged.splice(0, 2, mergedFirst)
    }
  }

  const withSequentialLetterPrefix = (title: string, index: number): string => {
    const letter = String.fromCharCode('A'.charCodeAt(0) + (index % 26))
    const t = normalizePdfText(title).trim()
    const rest = t.replace(/^[A-Z][).]\s*/i, '').trim()
    return `${letter}) ${rest || t}`
  }

  /** EUDR: strip leftover letter prefixes; do not re-letter. */
  const eudrSectionTitle = (title: string): string => {
    const t = normalizePdfText(title).trim()
    return t.replace(/^[A-Z]\s*[).]\s*/i, '').trim() || t
  }

  if (sectionsForPdfMerged.length > 0) {
    if (y > 230) {
      doc.addPage()
      y = margin
    }
    drawReportHeaderOnce()
  }

  const docWithTable = doc as jsPDF & { lastAutoTable?: { finalY: number } }
  for (const [idx, section] of sectionsForPdfMerged.entries()) {
    if (y > 260) {
      doc.addPage()
      y = margin
    }
    setPdfFont('bold')
    doc.setFontSize(13)
    if (isEudrPdf) {
      setPdfFont('bold')
      doc.setTextColor(brandColor[0], brandColor[1], brandColor[2])
      const titleLines = doc.splitTextToSize(
        eudrSectionTitle(section.sectionTitle),
        pageW - 2 * margin
      )
      const lineH = 6
      // Se il titolo occupa troppo spazio a fondo pagina, vai a pagina nuova.
      if (y + titleLines.length * lineH > pageH - margin - 10) {
        doc.addPage()
        y = margin
      }
      doc.text(titleLines, margin, y)
      doc.setTextColor(0, 0, 0)
      y += titleLines.length * lineH + 5
    } else {
      setPdfFont('bold')
      doc.text(withSequentialLetterPrefix(section.sectionTitle, idx), margin, y)
      y += 11
    }

    const tableBody: Array<
      [
        { content: string; styles?: Record<string, unknown> },
        { content: string; styles?: Record<string, unknown> },
      ]
    > = []

    for (const q of section.questions) {
      tableBody.push([{ content: q.questionText }, { content: q.answerText || '—' }])

      if (q.mitigation && q.mitigation.length > 0) {
        tableBody.push([
          { content: '' },
          { content: 'Mitigazione', styles: { fontStyle: 'bold' } },
        ])
        for (const m of q.mitigation) {
          tableBody.push([
            { content: '' },
            {
              content: `${m.date}: da "${m.previousLabel}" a "${m.newLabel}".`,
              styles: { fontStyle: 'bold' },
            },
          ])
          if (m.comment) {
            tableBody.push([
              { content: '' },
              { content: `Commento: ${m.comment}`, styles: { fontStyle: 'bold' } },
            ])
          }
        }
      }
    }

    autoTable(doc, {
      startY: y,
      head: [['Domanda', 'Risposta']],
      body: tableBody,
      margin: { left: margin, right: margin },
      theme: 'grid',
      ...tableThemeExtras,
      headStyles: tableHeadStyles(11),
      bodyStyles: tableBodyStyles(10),
      columnStyles: {
        0: { cellWidth: 95 },
        1: { cellWidth: pageW - 2 * margin - 95 },
      },
      pageBreak: 'auto',
    })
    y = (docWithTable.lastAutoTable?.finalY ?? y) + 8
  }

  drawSectionDivider('Grafico dei rischi', 13)
  // Risk chart after questionnaire responses
  if (details.length > 0) {
    if (y > 240) {
      doc.addPage()
      y = margin
    }

    const labelW = 62
    const valueW = 14
    const barX = margin + labelW + 2
    const barW = pageW - margin - barX - valueW
    const barH = 4
    const rowGap = 2.5

    // Guida visiva rapida per lettura intuitiva del grafico
    setPdfFont('normal')
    doc.setFontSize(8)
    doc.setFillColor(245, 245, 245)
    doc.rect(barX, y - 1.2, barW, 1.4, 'F')
    const tXLegend = barX + barW * THRESHOLD
    doc.setDrawColor(TEMPLATE_YELLOW[0], TEMPLATE_YELLOW[1], TEMPLATE_YELLOW[2])
    doc.setLineWidth(0.4)
    doc.line(tXLegend, y - 2.2, tXLegend, y + 1.8)
    doc.setDrawColor(0, 0, 0)
    doc.setLineWidth(0.2)
    doc.setFontSize(7.5)
    doc.text('Soglia 0.30', tXLegend + 1.5, y + 1.2)
    y += 5

    const getBarColor = (risk: number) => {
      if (risk <= 0.30) return [74, 124, 46] as const
      if (risk <= 0.60) return [217, 119, 6] as const
      return [220, 38, 38] as const
    }

    let rowY = y
    for (const d of details) {
      const label = d.shortLabel || d.label
      setPdfFont('normal')
      doc.setFontSize(8)
      const labelTxt = doc.splitTextToSize(label, labelW)
      const rowH = barH + rowGap + (labelTxt.length > 1 ? (labelTxt.length - 1) * 3.2 : 0)
      if (rowY + rowH > pageH - margin - 6) {
        doc.addPage()
        rowY = margin
      }
      doc.text(labelTxt, margin, rowY + 3)

      doc.setFillColor(245, 245, 245)
      doc.rect(barX, rowY, barW, barH, 'F')

      const tX = barX + barW * THRESHOLD
      doc.setDrawColor(TEMPLATE_YELLOW[0], TEMPLATE_YELLOW[1], TEMPLATE_YELLOW[2])
      doc.setLineWidth(0.4)
      doc.line(tX, rowY - 0.6, tX, rowY + barH + 0.6)
      doc.setLineWidth(0.2)
      doc.setDrawColor(0, 0, 0)

      const w = Math.max(0, Math.min(1, d.riskIndex)) * barW
      const [r, g, b] = getBarColor(d.riskIndex)
      doc.setFillColor(r, g, b)
      doc.rect(barX, rowY, w, barH, 'F')

      setPdfFont('bold')
      doc.setFontSize(8)
      doc.text(d.riskIndex.toFixed(2), barX + barW + 2, rowY + 3.3)

      rowY += rowH
    }

    y = rowY + 10
  }

  // 5. Screening AOI — subito prima del disclaimer:
  // includi sempre la sezione se il run AOI è stato salvato su storage.
  // La presenza/assenza di loss post-2020 può rendere la histogram vuota (o tutti zeri),
  // ma il report (legenda + note) deve comunque comparire.
  if (ddPdfPayload || isEudrPdf) {
    doc.addPage()
    y = margin
    drawSectionDivider('Allegato Due Diligence geospaziale')
    setPdfFont('bold')
    doc.setFontSize(14)
    y += 4
    setPdfFont('normal')
    doc.setFontSize(9)

    if (!ddPdfPayload) {
      autoTable(doc, {
        startY: y,
        head: [['Stato allegato Area Di Interesse']],
        body: [[
          'Dati Area Di Interesse non disponibili per questa analisi (run non presente o artefatti non caricati).',
        ]],
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: tableHeadStyles(10),
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(9),
        columnStyles: { 0: { cellWidth: pageW - 2 * margin } },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 10
    }

    if (ddPdfPayload) {
      // Summary line + synthetic message (gate outcome moved to Dettagli)
      const gateActive = Boolean(ddPdfPayload.gate_triggers_non_accettabile)
      const gateOutcomeLabel = gateActive ? 'Non trascurabile' : 'Nessun gate attivato'
      const isSyntheticMessageHeading = (heading?: string) => {
        const normalized = (heading || '').trim().toLowerCase()
        return normalized === 'messaggio sintetico' || normalized === 'tendenza deforestazione'
      }
      const messaggioSinteticoBlock = ddPdfPayload.ui_blocks?.find((b) =>
        isSyntheticMessageHeading(b.heading)
      )
      const messaggioSinteticoText =
        messaggioSinteticoBlock?.body?.trim() ||
        'Messaggio sintetico non disponibile per questo run.'

      const aoiSummaryRows: Array<[string, string]> = [
        ['Data di taglio', normalizePdfText(`${ddPdfPayload.cutting_date_iso} (anno ${ddPdfPayload.cutting_year})`)],
        ['Messaggio sintetico', normalizePdfText(messaggioSinteticoText)],
      ]
      autoTable(doc, {
        startY: y,
        head: [['Sintesi', 'Valore']],
        body: aoiSummaryRows,
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: tableHeadStyles(10),
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(9),
        columnStyles: {
          0: { cellWidth: 50 },
          1: { cellWidth: pageW - 2 * margin - 50 },
        },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 6

      // KPI table
      const kpiRows: Array<[string, string]> = [
        ['Area Di Interesse (ha)', ddPdfPayload.aoi_area_ha != null ? ddPdfPayload.aoi_area_ha.toFixed(2) : '—'],
        ['Pixel loss Hansen (tot)', ddPdfPayload.loss_pixel_count != null ? String(ddPdfPayload.loss_pixel_count) : '—'],
        ['Anno taglio', String(ddPdfPayload.cutting_year || '—')],
      ]
      autoTable(doc, {
        startY: y,
        head: [['Parametro', 'Valore']],
        body: kpiRows,
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: tableHeadStyles(10),
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(9),
        columnStyles: {
          0: { cellWidth: 70 },
          1: { cellWidth: pageW - 2 * margin - 70 },
        },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 6

    // Immagine mappa in sezione dedicata
    if (ddPdfPayload.dd_snapshot_image_data_url) {
      drawSectionDivider('Foto mappa area di interesse salvata')
      try {
        const maxMapW = pageW - 2 * margin
        const maxMapH = 115
        const props = doc.getImageProperties(ddPdfPayload.dd_snapshot_image_data_url)
        const iw = props.width || 1
        const ih = props.height || 1
        const ratio = ih / iw
        let drawW = maxMapW
        let drawH = drawW * ratio
        if (drawH > maxMapH) {
          drawH = maxMapH
          drawW = drawH / ratio
        }
        const imgX = margin + (maxMapW - drawW) / 2
        if (y + drawH > pageH - margin - 12) {
          doc.addPage()
          y = margin
        }
        doc.addImage(ddPdfPayload.dd_snapshot_image_data_url, 'PNG', imgX, y, drawW, drawH)
        y += drawH + 4
        doc.setFontSize(7)
        doc.setTextColor(90, 90, 90)
        doc.text('Mappa Area Di Interesse (Sentinel-2/JRC/Hansen) — immagine generata e salvata su storage', margin, y)
        doc.setTextColor(0, 0, 0)
        y += 6
      } catch {
        doc.setFontSize(8)
        doc.text(
          '(Vista mappa non inclusa — limiti CORS sui tile; dati numerici e istogramma sotto.)',
          margin,
          y
        )
        y += 8
      }
    } else {
      doc.setFontSize(8)
      doc.setTextColor(80, 80, 80)
      const mapMissingText = ddPdfPayload.dd_snapshot_fetch_failed
        ? 'Impossibile scaricare lo snapshot (rete/URL). Riprova export.'
        : ddPdfPayload.snapshot_skip_reason === 's2_bbox_skipped'
          ? 'Mappa raster non generata (AOI troppo estesa per Sentinel-2). KPI e istogramma restano validi.'
          : 'Snapshot mappa non disponibile. I dati numerici restano validi.'
      const mapMissingLines = doc.splitTextToSize(mapMissingText, pageW - 2 * margin)
      doc.text(mapMissingLines, margin, y)
      doc.setTextColor(0, 0, 0)
      y += Math.max(10, mapMissingLines.length * 4 + 4)
    }
    // Legend (compact)
    if (y > 265) {
      doc.addPage()
      y = margin
    }
    const legendLines = [ddPdfPayload.legend_blue, ...(ddPdfPayload.dual_class_mode ? [ddPdfPayload.legend_red] : [])]
    autoTable(doc, {
      startY: y,
      head: [['Legenda']],
      body: legendLines.map((l) => [normalizePdfText(l)]),
      margin: { left: margin, right: margin },
      theme: 'grid',
      headStyles: tableHeadStyles(10),
      ...tableThemeExtras,
      bodyStyles: tableBodyStyles(8),
      columnStyles: { 0: { cellWidth: pageW - 2 * margin } },
      pageBreak: 'auto',
    })
    y = (docWithTable.lastAutoTable?.finalY ?? y) + 6

    // Gate reasons (if any)
    if (gateActive && ddPdfPayload.gate_reasons?.length) {
      autoTable(doc, {
        startY: y,
        head: [['Motivazioni (gate Area Di Interesse)']],
        body: ddPdfPayload.gate_reasons.map((r) => [normalizePdfText(r)]),
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: { fillColor: [180, 30, 30], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 10, font: fontFamily },
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(8),
        columnStyles: { 0: { cellWidth: pageW - 2 * margin } },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 6
    }

    // Dettagli e note operative (tabella grigia stile office)
    // Messaggio sintetico is shown in Sintesi; put Esito gate here instead.
    const detailRowsFromPayload: Array<[string, string]> =
      (ddPdfPayload.ui_blocks ?? [])
        .filter((b) => !isSyntheticMessageHeading(b.heading))
        .map((b): [string, string] => [normalizePdfText(b.heading || 'Dettaglio'), normalizePdfText(b.body)])
    const detailRows: Array<[string, string]> =
      detailRowsFromPayload.length > 0
        ? [
            ['Esito gate Area Di Interesse', normalizePdfText(gateOutcomeLabel)],
            ...detailRowsFromPayload,
          ]
        : [
            ['Esito gate Area Di Interesse', normalizePdfText(gateOutcomeLabel)],
            [
              'Logica screening',
              gateActive
                ? 'Gate Area Di Interesse attivato (esito non trascurabile).'
                : 'Nessun gate Area Di Interesse attivato.',
            ],
            [
              'Risultato numerico',
              `Pixel Hansen con loss ~ ${ddPdfPayload.loss_pixel_count ?? '—'} · Area Di Interesse ~ ${ddPdfPayload.aoi_area_ha?.toFixed(2) ?? '—'} ha`,
            ],
          ]
    autoTable(doc, {
      startY: y,
      head: [['Dettagli e note operative', '']],
      body: detailRows,
      margin: { left: margin, right: margin },
      theme: 'grid',
      headStyles: tableHeadStyles(10),
      ...tableThemeExtras,
      bodyStyles: tableBodyStyles(8),
      columnStyles: {
        0: { cellWidth: 55, fontStyle: 'bold' },
        1: { cellWidth: pageW - 2 * margin - 55 },
      },
      pageBreak: 'auto',
    })
    y = (docWithTable.lastAutoTable?.finalY ?? y) + 6

    // Istogramma a barre (stessi colori)
    const bandToYear = (band: number) => (band >= 1 && band <= 99 ? 2000 + band : band)
    const entries = Object.entries(ddPdfPayload.lossyear_histogram)
      .map(([k, c]) => ({ year: bandToYear(Number(k)), count: Number(c) || 0, band: Number(k) }))
      .filter((e) => e.band > 0 && e.count > 0 && e.year >= 2021)
      .sort((a, b) => a.year - b.year)
    if (entries.length > 0) {
      if (y > 200) {
        doc.addPage()
        y = margin
      }
      setPdfFont('bold')
      doc.text('Istogramma forest loss (Hansen) — pixel per anno', margin, y)
      y += 8
      const maxC = Math.max(...entries.map((e) => e.count), 1)
      const barW = 6
      const gap = 2
      const baseY = y + 28
      let x0 = margin
      doc.setFontSize(7)
      for (const e of entries) {
        if (x0 + barW > pageW - margin) break
        const h = Math.max(4, (e.count / maxC) * 22)
        const isRed = ddPdfPayload.dual_class_mode && e.year >= ddPdfPayload.cutting_year
        const rgb = isRed ? [220, 38, 38] : [37, 99, 235]
        doc.setFillColor(rgb[0], rgb[1], rgb[2])
        doc.rect(x0, baseY - h, barW, h, 'F')
        doc.setTextColor(0, 0, 0)
        doc.text(String(e.year), x0 + barW / 2, baseY + 4, { align: 'center' })
        x0 += barW + gap
      }
      y = baseY + 12
    }
    if (ddPdfPayload.advisory_notes?.length) {
      autoTable(doc, {
        startY: y,
        head: [['Note']],
        body: ddPdfPayload.advisory_notes.map((n) => [normalizePdfText(n)]),
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: tableHeadStyles(10),
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(8),
        columnStyles: { 0: { cellWidth: pageW - 2 * margin } },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 6
    }
      const bullets = ddPdfPayload.methodology_bullets?.length
        ? ddPdfPayload.methodology_bullets
        : [ddPdfPayload.sources_limits]
      autoTable(doc, {
        startY: y,
        head: [['Fonti dati e limiti']],
        body: bullets.map((b) => [normalizePdfText(b)]),
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: { fillColor: [180, 180, 180], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 10, font: fontFamily },
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(7),
        columnStyles: { 0: { cellWidth: pageW - 2 * margin } },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 8

      // Glossario termini (nuova tabella grigia)
      const glossaryRows: Array<[string, string, string]> = [
        ['Area Di Interesse', 'Area of Interest (AOI)', 'La zona geografica specifica dove il legno e stato tagliato'],
        ['Hansen', 'Global Forest Change Dataset da UMD', 'Dati satellitari mondiali che rilevano tagli forestali'],
        ['Loss', 'Forest Loss (riduzione copertura forestale)', 'Aree dove gli alberi sono stati abbattuti'],
        ['Screening', 'Verifica automatica iniziale', 'Test che controlla rapidamente se il legno e conforme'],
        ['JRC', 'Joint Research Centre europeo', "Centro di ricerca dell'Unione Europea"],
        ['GFC', 'Global Forest Change', 'Progetto che monitora i cambiamenti forestali globali'],
        ['Ettari (ha)', 'Unità di misura dell\'area ~ 10.000 m²', 'Circa 1,2 campi da calcio o 14 piscine olimpioniche'],
      ]
      autoTable(doc, {
        startY: y,
        head: [['Termine', 'Significato tecnico', 'Spiegazione semplice']],
        body: glossaryRows,
        margin: { left: margin, right: margin },
        theme: 'grid',
        headStyles: { fillColor: [180, 180, 180], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 10, font: fontFamily },
        ...tableThemeExtras,
        bodyStyles: tableBodyStyles(8),
        columnStyles: {
          0: { cellWidth: 36 },
          1: { cellWidth: 70 },
          2: { cellWidth: pageW - 2 * margin - 106 },
        },
        pageBreak: 'auto',
      })
      y = (docWithTable.lastAutoTable?.finalY ?? y) + 10
    }
  }

  // 6. Disclaimer at the end (more space above)
  if (y > 250) {
    doc.addPage()
    y = 20
  }
  drawSectionDivider('Disclaimer')
  y += 18
  doc.setFontSize(8)
  setPdfFont('normal')
  const disclaimer = (disclaimerText || (resolvedVariant === 'EUDR' ? DISCLAIMER_EUDR : DISCLAIMER_EUTR)).trim()
  const disclaimerLines = doc.splitTextToSize(disclaimer, pageW - 2 * margin)
  doc.text(disclaimerLines, margin, y)

  return doc
}

export function ExportAnalysisPdfButton(props: ExportAnalysisPdfProps) {
  const [loading, setLoading] = useState(false)

  const buildPdfFilename = (analysisName: string, sessionId: string): string => {
    const normalizedName = String(analysisName || '').trim()
    if (!normalizedName) {
      return `analisi-finale-${sessionId.slice(0, 8)}.pdf`
    }

    // Keep the visible title intact while removing only Windows-invalid filename chars.
    const safeName = normalizedName.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim()
    return `${safeName || normalizedName}.pdf`
  }

  const handleClick = async () => {
    setLoading(true)
    try {
      const logoResult = await fetchLogoAsDataUrl()
      let propsForPdf = props
      if (props.ddPdfPayload?.dd_snapshot_signed_url) {
        let imageDataUrl: string | null = null
        let fetchFailed = false
        try {
          const r = await fetch(props.ddPdfPayload.dd_snapshot_signed_url)
          if (r.ok) {
            const blob = await r.blob()
            imageDataUrl = await new Promise<string | null>((resolve) => {
              const fr = new FileReader()
              fr.onload = () => resolve((fr.result as string) || null)
              fr.onerror = () => resolve(null)
              fr.readAsDataURL(blob)
            })
            if (!imageDataUrl) fetchFailed = true
          } else {
            fetchFailed = true
          }
        } catch {
          fetchFailed = true
        }
        propsForPdf = {
          ...props,
          ddPdfPayload: {
            ...props.ddPdfPayload,
            ...(imageDataUrl ? { dd_snapshot_image_data_url: imageDataUrl } : {}),
            ...(fetchFailed ? { dd_snapshot_fetch_failed: true } : {}),
          },
        }
      }
      const doc = await buildPdf(propsForPdf, logoResult)
      const filename = buildPdfFilename(props.nomeOperazione, props.sessionId)
      doc.save(filename)
    } finally {
      setLoading(false)
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={loading}
      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border-2 border-[#967635]/30 bg-white hover:bg-[#fcfaf7] text-[#3d2b1a] font-semibold text-sm shadow-sm transition-all duration-200 disabled:opacity-60"
    >
      {loading ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : (
        <FileDown className="w-4 h-4" />
      )}
      {loading ? 'Generazione PDF...' : 'Scarica analisi completa (PDF)'}
    </button>
  )
}

export const PDF_DISCLAIMERS = {
  EUTR: DISCLAIMER_EUTR,
  EUDR: DISCLAIMER_EUDR,
} as const
