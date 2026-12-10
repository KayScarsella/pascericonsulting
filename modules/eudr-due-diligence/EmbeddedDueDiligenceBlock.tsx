'use client'

/**
 * Miniatura due-diligence inline dopo la domanda "Rischio paese" (sezione Paese di raccolta).
 * Mappa a sinistra, grafico a destra; sotto la mappa upload GeoJSON/JSON + data taglio + esegui analisi.
 */

import dynamic from 'next/dynamic'
import { useRef, useState } from 'react'
import {
  runDueDiligenceAoiAnalysis,
  runDueDiligenceAoiAnalysisFromStorage,
  getDueDiligenceArtifactUrl,
} from '@/actions/eudr-due-diligence'
import { parseGeoJsonText } from '@/features/eudr-due-diligence/parseGeoJsonText'
import {
  simplifiedFeatureCollection,
  simplifyUploadedFeatureCollection,
} from '@/features/eudr-due-diligence/prepareAoiGeometry'
import { normalizeAoiInput } from '@/features/eudr-due-diligence/server/earthengine/normalizeAoi'
import { createClient } from '@infra/supabase/client'
import { LossYearChart } from '@/features/eudr-due-diligence/map/LossYearChart'
import { HANSEN_LAST_LOSS_CALENDAR_YEAR } from '@/features/eudr-due-diligence/constants/hansen-version'
import { tendenzaDeforestazioneUiMessage } from '@/features/eudr-due-diligence/aoiRiskGate'
import {
  POLYGON_OVERLAP_ERROR,
  assertNoOverlappingPolygons,
} from '@/features/eudr-due-diligence/polygonOverlap'
import type { RunMetadata } from '@/features/eudr-due-diligence/types/due-diligence-run'
import { MapPin, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  USER_UPLOADS_MAX_FILE_SIZE,
  buildEudrDueDiligenceAoiUploadPath,
  uploadToUserUploadsBucket,
} from '@core/user-uploads-client'

const DueDiligenceMap = dynamic(
  () => import('@/features/eudr-due-diligence/map/DueDiligenceMap').then((m) => m.DueDiligenceMap),
  { ssr: false }
)

type Props = {
  sessionId: string
}

const MAX_POINT_BUFFER_HA = 4

/** Accept year (YYYY) or full date; persist as YYYY-01-01 for Hansen year logic. */
function normalizeCuttingDateIso(raw: string): string | null {
  const t = raw.trim()
  const yearOnly = /^\d{4}$/.test(t) ? t : /^\d{4}-\d{2}-\d{2}$/.test(t) ? t.slice(0, 4) : null
  if (!yearOnly) return null
  const y = Number.parseInt(yearOnly, 10)
  const maxYear = new Date().getFullYear()
  if (!Number.isFinite(y) || y < 2000 || y > maxYear) return null
  return `${yearOnly}-01-01`
}

function hasPointLikeGeometry(aoi: unknown): boolean {
  if (!aoi || typeof aoi !== 'object') return false
  const o = aoi as Record<string, unknown>

  if (o.type === 'Point' || o.type === 'MultiPoint') return true
  if (o.type === 'Feature' && o.geometry && typeof o.geometry === 'object') {
    const g = o.geometry as Record<string, unknown>
    return g.type === 'Point' || g.type === 'MultiPoint'
  }
  if (o.type === 'FeatureCollection' && Array.isArray(o.features)) {
    return o.features.some((f) => {
      if (!f || typeof f !== 'object') return false
      const ff = f as Record<string, unknown>
      const g = ff.geometry
      if (!g || typeof g !== 'object') return false
      const gg = g as Record<string, unknown>
      return gg.type === 'Point' || gg.type === 'MultiPoint'
    })
  }
  if (o.type === 'GeometryCollection' && Array.isArray(o.geometries)) {
    return o.geometries.some((g) => {
      if (!g || typeof g !== 'object') return false
      const gg = g as Record<string, unknown>
      return gg.type === 'Point' || gg.type === 'MultiPoint'
    })
  }
  return false
}

/** Extract Feature[] from a single GeoJSON root (Geometry / Feature / FC / GeometryCollection). */
function featuresFromGeoJsonRoot(root: unknown, sourceName: string): Array<Record<string, unknown>> {
  if (!root || typeof root !== 'object') {
    throw new Error(`File non valido (${sourceName}): JSON non riconosciuto come GeoJSON.`)
  }
  const o = root as Record<string, unknown>
  if (o.type === 'FeatureCollection' && Array.isArray(o.features)) {
    return o.features.filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === 'object') as Array<
      Record<string, unknown>
    >
  }
  if (o.type === 'Feature') {
    return [o]
  }
  if (o.type === 'GeometryCollection' && Array.isArray(o.geometries)) {
    return (o.geometries as unknown[]).map((g, i) => ({
      type: 'Feature',
      properties: { source: sourceName, geometryIndex: i },
      geometry: g,
    }))
  }
  if (
    typeof o.type === 'string' &&
    ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(o.type)
  ) {
    return [{ type: 'Feature', properties: { source: sourceName }, geometry: o }]
  }
  throw new Error(
    `File non valido (${sourceName}): servono GeoJSON/JSON con Point/MultiPoint/Polygon/MultiPolygon (WGS84).`
  )
}

function mergeGeoJsonFiles(
  parsed: Array<{ name: string; data: unknown }>
): { type: 'FeatureCollection'; features: Array<Record<string, unknown>> } {
  const features: Array<Record<string, unknown>> = []
  for (const { name, data } of parsed) {
    features.push(...featuresFromGeoJsonRoot(data, name))
  }
  if (features.length === 0) {
    throw new Error('Nessuna geometria trovata nei file selezionati.')
  }
  return { type: 'FeatureCollection', features }
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error(`Impossibile leggere ${file.name}`))
    reader.readAsText(file)
  })
}

function hasLossFromCutYear(metadata: RunMetadata): boolean {
  const iso = metadata.cutting_date_iso
  if (!iso || !/^\d{4}/.test(iso)) return false
  const y = parseInt(iso.slice(0, 4), 10)
  if (!Number.isFinite(y) || !metadata.lossyear_histogram) return false
  return Object.entries(metadata.lossyear_histogram).some(([key, count]) => {
    const band = Number(key)
    const calendarYear = band >= 1 && band <= 99 ? 2000 + band : band
    return calendarYear >= y && Number(count) > 0
  })
}

function hasTendenzaDeforestazione(metadata: RunMetadata): boolean {
  const iso = metadata.cutting_date_iso
  if (!iso || !/^\d{4}/.test(iso) || !metadata.lossyear_histogram) return false
  const refinedHa = metadata.eudr_refined?.loss_on_forest_2020_post_eudr_ha
  // Tendenza hard solo con evidenza raffinata ≥0,5 ha (no hard in base mode).
  if (refinedHa == null || refinedHa < 0.5) return false
  const y = parseInt(iso.slice(0, 4), 10)
  if (!Number.isFinite(y)) return false
  if (y <= HANSEN_LAST_LOSS_CALENDAR_YEAR) return false
  if (hasLossFromCutYear(metadata)) return false
  const forestHist = metadata.eudr_refined?.lossyear_histogram_on_forest_2020
  const hist = forestHist && Object.keys(forestHist).length > 0 ? forestHist : metadata.lossyear_histogram
  return Object.entries(hist).some(([key, count]) => {
    const band = Number(key)
    const calendarYear = band >= 1 && band <= 99 ? 2000 + band : band
    return calendarYear === HANSEN_LAST_LOSS_CALENDAR_YEAR && Number(count) > 0
  })
}

export function EmbeddedDueDiligenceBlock({ sessionId }: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [cuttingDate, setCuttingDate] = useState('')
  const [aoiText, setAoiText] = useState('')
  const [loading, setLoading] = useState(false)
  const [metadata, setMetadata] = useState<RunMetadata | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mapUrl, setMapUrl] = useState<string | null>(null)
  const [lossTilesUrlTemplate, setLossTilesUrlTemplate] = useState<string | null>(null)
  const [lossAttribution, setLossAttribution] = useState<string | undefined>(undefined)
  const [lossDualClassMode, setLossDualClassMode] = useState(false)
  const [lossTendenzaDualMode, setLossTendenzaDualMode] = useState(false)
  const [forest2020TilesUrl, setForest2020TilesUrl] = useState<string | null>(null)
  const [forest2020Attribution, setForest2020Attribution] = useState<string | undefined>(undefined)
  const [sentinel2Years, setSentinel2Years] = useState<Array<{ year: number; tilesUrlTemplate: string }>>([])
  const [sentinel2Attribution, setSentinel2Attribution] = useState<string | undefined>(undefined)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [pendingAoi, setPendingAoi] = useState<unknown>(null)
  const [pendingAoiStoragePath, setPendingAoiStoragePath] = useState<string | null>(null)
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null)
  const [pendingAoiHasPoint, setPendingAoiHasPoint] = useState(false)
  const [pointBufferAreaHa, setPointBufferAreaHa] = useState('')
  const lastRunIdRef = useRef<string | null>(null)

  async function runAnalysis(aoi: unknown) {
    setError(null)
    const cuttingIso = normalizeCuttingDateIso(cuttingDate)
    if (!cuttingIso) {
      setError("Inserire l'anno di taglio (obbligatorio, es. 2021) prima di eseguire l'analisi.")
      return
    }
    setLoading(true)
    try {
      const trimmedArea = pointBufferAreaHa.trim()
      const parsedArea = trimmedArea ? Number(trimmedArea) : null
      const pointBufferArea =
        pendingAoiHasPoint && parsedArea != null && Number.isFinite(parsedArea) ? parsedArea : null
      const res = await runDueDiligenceAoiAnalysis(sessionId, aoi, cuttingIso, pointBufferArea)
      if (res.error && !res.metadata) {
        setError(res.error)
        return
      }
      if (res.metadata?.status === 'completed' && res.metadata.artifact_paths?.aoi_geojson) {
        lastRunIdRef.current = res.runId ?? res.metadata.run_id
        setMetadata(res.metadata)
        const urlRes = await getDueDiligenceArtifactUrl(
          sessionId,
          res.metadata.artifact_paths.aoi_geojson
        )
        if (urlRes.signedUrl) setMapUrl(urlRes.signedUrl)
      }
      if (res.lossTiles?.tilesUrlTemplate) {
        setLossTilesUrlTemplate(res.lossTiles.tilesUrlTemplate)
        setLossAttribution(res.lossTiles.attribution)
        setLossDualClassMode(Boolean(res.lossTiles.dualClassMode))
        setLossTendenzaDualMode(Boolean(res.lossTiles.tendenzaDualMode))
      } else {
        setLossTilesUrlTemplate(null)
        setLossDualClassMode(false)
        setLossTendenzaDualMode(false)
      }
      if (res.forest2020Tiles?.tilesUrlTemplate) {
        setForest2020TilesUrl(res.forest2020Tiles.tilesUrlTemplate)
        setForest2020Attribution(res.forest2020Tiles.attribution)
      } else {
        setForest2020TilesUrl(null)
      }
      if (res.sentinel2YearTiles?.years?.length) {
        setSentinel2Years(res.sentinel2YearTiles.years)
        setSentinel2Attribution(res.sentinel2YearTiles.attribution)
      } else {
        setSentinel2Years([])
      }
      if (res.error) setError(res.error)
    } finally {
      setLoading(false)
    }
  }

  async function runAnalysisFromStorage(storagePath: string) {
    setError(null)
    const cuttingIso = normalizeCuttingDateIso(cuttingDate)
    if (!cuttingIso) {
      setError("Inserire l'anno di taglio (obbligatorio, es. 2021) prima di eseguire l'analisi.")
      return
    }
    setLoading(true)
    try {
      const trimmedArea = pointBufferAreaHa.trim()
      const parsedArea = trimmedArea ? Number(trimmedArea) : null
      const pointBufferArea =
        pendingAoiHasPoint && parsedArea != null && Number.isFinite(parsedArea) ? parsedArea : null

      const res = await runDueDiligenceAoiAnalysisFromStorage(sessionId, storagePath, cuttingIso, pointBufferArea)
      if (res.error && !res.metadata) {
        setError(res.error)
        return
      }
      if (res.metadata?.status === 'completed' && res.metadata.artifact_paths?.aoi_geojson) {
        lastRunIdRef.current = res.runId ?? res.metadata.run_id
        setMetadata(res.metadata)
        const urlRes = await getDueDiligenceArtifactUrl(sessionId, res.metadata.artifact_paths.aoi_geojson)
        if (urlRes.signedUrl) setMapUrl(urlRes.signedUrl)
      }
      if (res.lossTiles?.tilesUrlTemplate) {
        setLossTilesUrlTemplate(res.lossTiles.tilesUrlTemplate)
        setLossAttribution(res.lossTiles.attribution)
        setLossDualClassMode(Boolean(res.lossTiles.dualClassMode))
        setLossTendenzaDualMode(Boolean(res.lossTiles.tendenzaDualMode))
      } else {
        setLossTilesUrlTemplate(null)
        setLossDualClassMode(false)
        setLossTendenzaDualMode(false)
      }
      if (res.forest2020Tiles?.tilesUrlTemplate) {
        setForest2020TilesUrl(res.forest2020Tiles.tilesUrlTemplate)
        setForest2020Attribution(res.forest2020Tiles.attribution)
      } else {
        setForest2020TilesUrl(null)
      }
      if (res.sentinel2YearTiles?.years?.length) {
        setSentinel2Years(res.sentinel2YearTiles.years)
        setSentinel2Attribution(res.sentinel2YearTiles.attribution)
      } else {
        setSentinel2Years([])
      }
      if (res.error) setError(res.error)
    } finally {
      setLoading(false)
    }
  }

  async function onFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files
    if (!fileList || fileList.length === 0) return
    const files = Array.from(fileList)
    e.target.value = ''

    setError(null)
    if (!normalizeCuttingDateIso(cuttingDate)) {
      setError("Inserire prima l'anno di taglio (obbligatorio, es. 2021), poi caricare di nuovo il file.")
      return
    }

    const totalSize = files.reduce((sum, f) => sum + f.size, 0)
    if (totalSize > USER_UPLOADS_MAX_FILE_SIZE) {
      setError(
        `File troppo grandi (totale): massimo ${Math.round(USER_UPLOADS_MAX_FILE_SIZE / 1024 / 1024)}MB. ` +
          'Semplifica i GeoJSON (meno vertici) o esporta geometrie più leggere.'
      )
      return
    }

    setLoading(true)
    try {
      const parsed: Array<{ name: string; data: unknown }> = []
      for (const file of files) {
        const text = await readFileAsText(file)
        try {
          parsed.push({ name: file.name, data: parseGeoJsonText(text) })
        } catch {
          setError(`File non valido (${file.name}): JSON non parsabile.`)
          return
        }
      }

      const merged = mergeGeoJsonFiles(parsed)
      const light = simplifyUploadedFeatureCollection(merged)
      assertNoOverlappingPolygons(light.features.map((f) => f.geometry))

      const uploadName =
        files.length === 1 ? files[0].name : `aoi-merged-${files.length}-files.geojson`
      const mergedFile = new File([JSON.stringify(light)], uploadName, {
        type: 'application/geo+json',
      })

      // Solo il file già semplificato: niente seconda copia dell'originale in memoria.
      setPendingUploadFile(mergedFile)
      setPendingAoiStoragePath(null)
      setPendingAoi(null)
      setPendingAoiHasPoint(hasPointLikeGeometry(light))
      setConfirmOpen(true)
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'File non valido: servono GeoJSON/JSON con Point/MultiPoint/Polygon/MultiPolygon (WGS84).'
      setError(message)
    } finally {
      setLoading(false)
    }
  }

  function runFromTextarea() {
    setError(null)
    if (!normalizeCuttingDateIso(cuttingDate)) {
      setError("Inserire l'anno di taglio (obbligatorio, es. 2021).")
      return
    }
    try {
      const normalized = normalizeAoiInput(parseGeoJsonText(aoiText))
      if (!normalized) {
        setError(
          'AOI non valida: servono GeoJSON Point/MultiPoint/Polygon/MultiPolygon (WGS84).'
        )
        return
      }
      const light = simplifiedFeatureCollection(normalized.geometries)
      assertNoOverlappingPolygons(light.features.map((f) => f.geometry))
      setPendingUploadFile(null)
      setPendingAoiStoragePath(null)
      setPendingAoi(light)
      setPendingAoiHasPoint(hasPointLikeGeometry(light))
      setConfirmOpen(true)
    } catch (err) {
      const message =
        err instanceof Error && err.message === POLYGON_OVERLAP_ERROR
          ? err.message
          : 'JSON non valido. Usa il file oppure incolla GeoJSON valido.'
      setError(message)
    }
  }

  async function confirmAndRun() {
    if (pendingAoiHasPoint) {
      const parsed = Number(pointBufferAreaHa)
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_POINT_BUFFER_HA) {
        setError(`Per geometrie Point/MultiPoint inserire una superficie valida (ha) tra 0 e ${MAX_POINT_BUFFER_HA}.`)
        return
      }
    }
    setConfirmOpen(false)

    try {
      if (pendingUploadFile) {
        setLoading(true)
        try {
          const supabase = createClient()
          const {
            data: { user },
          } = await supabase.auth.getUser()
          if (!user) {
            setError('Non autenticato')
            setLoading(false)
            return
          }
          const storagePath = buildEudrDueDiligenceAoiUploadPath({
            userId: user.id,
            sessionId,
          })
          const up = await uploadToUserUploadsBucket({
            storagePath,
            file: pendingUploadFile,
            upsert: true,
          })
          if (up.error) {
            setError(up.error)
            setLoading(false)
            return
          }
          await runAnalysisFromStorage(storagePath)
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Upload AOI fallito')
          setLoading(false)
        }
      } else if (pendingAoiStoragePath) {
        await runAnalysisFromStorage(pendingAoiStoragePath)
      } else if (pendingAoi != null) {
        await runAnalysis(pendingAoi)
      }
    } finally {
      setPendingAoi(null)
      setPendingAoiStoragePath(null)
      setPendingUploadFile(null)
      setPendingAoiHasPoint(false)
    }
  }

  return (
    <div
      className="mt-10 rounded-xl border-2 border-[#967635]/25 bg-gradient-to-br from-[#fcfaf7] to-white shadow-sm overflow-hidden relative"
      data-embedded-due-diligence
    >
      {/* Full-block loading overlay (Earth Engine può richiedere decine di secondi) */}
      {loading && (
        <div
          className="absolute inset-0 z-20 flex flex-col items-center justify-center rounded-xl bg-[#fcfaf7]/95 backdrop-blur-sm"
          aria-busy="true"
          aria-live="polite"
        >
          <Loader2 className="h-10 w-10 animate-spin text-[#967635]" />
          <p className="mt-4 text-sm font-medium text-[#3d2b1a]">Analisi in corso…</p>
          <p className="mt-1 max-w-xs text-center text-xs text-slate-600">
            Hansen / JRC su Earth Engine: non chiudere la pagina. Una nuova analisi sostituisce la precedente per questa sessione.
          </p>
        </div>
      )}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent showCloseButton={!loading} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Confermare analisi AOI?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-left text-sm text-muted-foreground">
                <p>
                  Verrà eseguita l&apos;analisi JRC foresta 2020 ∩ Hansen. Senza il risultato JRC l&apos;analisi
                  non viene salvata. È un processo pesante: <strong>non rilanciare</strong> più volte di seguito.
                </p>
                <p>
                  Anno di taglio selezionato: <strong className="text-foreground">{cuttingDate || '—'}</strong>
                </p>
                <p className="text-amber-800">
                  Un eventuale risultato precedente per questa sessione verrà sostituito (artifact su storage aggiornati).
                </p>
                {pendingAoiHasPoint && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2">
                    <label className="block text-xs font-medium text-amber-900 mb-1">
                      Superficie di analisi intorno al punto (ha) — obbligatoria, massimo {MAX_POINT_BUFFER_HA} ha
                    </label>
                    <input
                      type="number"
                      min={0.01}
                      max={MAX_POINT_BUFFER_HA}
                      step={0.01}
                      value={pointBufferAreaHa}
                      onChange={(e) => setPointBufferAreaHa(e.target.value)}
                      className="w-full rounded-md border border-amber-300 bg-white px-2 py-1 text-sm text-slate-900"
                      placeholder="Es. 1.50"
                    />
                    <p className="mt-1 text-[11px] text-amber-900/90">
                      Verrà usata quest&apos;area per costruire il buffer del punto. Senza questo valore l&apos;analisi non parte.
                    </p>
                  </div>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              Annulla
            </Button>
            <Button
              type="button"
              className="bg-[#967635] hover:bg-[#856625]"
              onClick={confirmAndRun}
              disabled={
                loading ||
                (pendingAoiHasPoint &&
                  (!Number.isFinite(Number(pointBufferAreaHa)) ||
                    Number(pointBufferAreaHa) <= 0 ||
                    Number(pointBufferAreaHa) > MAX_POINT_BUFFER_HA))
              }
            >
              Avvia analisi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div className="px-5 py-4 border-b border-[#e8dcc8]/80 bg-[#faf9f6] flex items-center gap-3">
        <div className="p-2 rounded-lg bg-[#967635]/15">
          <MapPin className="w-5 h-5 text-[#967635]" />
        </div>
        <div>
          <h3 className="font-bold text-[#3d2b1a] text-base">Due diligence geospaziale (AOI)</h3>
          <p className="text-xs text-[#7a5f2a]/80 mt-0.5">
            Carica uno o più file GeoJSON/JSON con i poligoni dell&apos;area di interesse, oppure incolla il JSON.
            Dopo l&apos;analisi la mappa e il grafico compaiono qui senza uscire dalla pagina.
          </p>
        </div>
      </div>

      <div className="p-5 space-y-5">
        {/* Anno taglio — Hansen è annuale */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-2">
            Anno di taglio / harvest <span className="text-red-600">*</span> obbligatorio (YYYY)
          </label>
          <input
            type="number"
            required
            disabled={loading}
            min={2000}
            max={new Date().getFullYear()}
            step={1}
            placeholder="es. 2021"
            className="w-32 rounded-md border border-slate-300 px-3 py-2 text-sm disabled:opacity-50"
            value={cuttingDate}
            onChange={(e) => setCuttingDate(e.target.value)}
          />
          <p className="text-xs text-slate-500 mt-1">
            L&apos;analisi e il grafico usano solo gli anni <strong>dopo</strong> questo anno;
            i compositi satellite nella mappa sono limitati agli anni ≥ anno di taglio.
          </p>
        </div>

        {/* Upload file */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-2">
            Carica file .geojson o .json
          </label>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            disabled={loading}
            accept=".geojson,.json,application/geo+json,application/json"
            className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-2 file:text-sm file:font-medium file:text-[#3d2b1a] hover:file:bg-slate-50 disabled:opacity-50 disabled:pointer-events-none"
            onChange={onFileSelected}
          />
          <p className="text-xs text-slate-500 mt-1">
            Puoi selezionare più file GeoJSON: vengono uniti in un&apos;unica Area di Interesse e analizzati
            in una sola esecuzione. L&apos;upload su storage avviene solo all&apos;avvio dell&apos;analisi;
            ogni nuova analisi sostituisce file e risultati precedenti per questa sessione.
          </p>
        </div>

        {/* Incolla + esegui */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-2">
            Oppure incolla AOI (GeoJSON)
          </label>
          <textarea
            className="w-full min-h-[100px] rounded-md border border-slate-300 p-3 font-mono text-xs disabled:opacity-50"
            disabled={loading}
            placeholder='{"type":"Polygon","coordinates":[...]}'
            value={aoiText}
            onChange={(e) => setAoiText(e.target.value)}
          />
          <button
            type="button"
            disabled={loading || !aoiText.trim() || !cuttingDate.trim()}
            onClick={runFromTextarea}
            className="mt-2 inline-flex items-center gap-2 rounded-md bg-[#967635] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            {loading ? 'Analisi in corso…' : 'Esegui analisi AOI'}
          </button>
        </div>

        {error && (
          <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
        )}

        {/* Mappa a sinistra, grafico a destra */}
        {(mapUrl || metadata?.lossyear_histogram) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
            <div className="min-w-0 space-y-2">
              {/* Badge logica base vs raffinata */}
              {metadata?.eudr_refined?.jrc_assessment_ok && (
                <div className="flex flex-wrap items-center gap-2">
                  {metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha != null &&
                  metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha >= 0.5 ? (
                    <span className="rounded-full bg-amber-100 border border-amber-300 px-3 py-1 text-xs font-semibold text-amber-900">
                      Logica raffinata (JRC foresta 2020 ∩ Hansen, ≥0,5 ha)
                    </span>
                  ) : (
                    <span className="rounded-full bg-slate-100 border border-slate-300 px-3 py-1 text-xs font-medium text-slate-800">
                      Sotto soglia 0,5 ha — nessun hard gate (evidenza non forest-aligned)
                    </span>
                  )}
                </div>
              )}
              {mapUrl && (
                <DueDiligenceMap
                  onMapLoad={undefined}
                  geoJsonUrl={mapUrl}
                  lossTilesUrlTemplate={lossTilesUrlTemplate}
                  lossAttribution={lossAttribution}
                  lossDualClassMode={lossDualClassMode}
                  lossTendenzaDualMode={lossTendenzaDualMode}
                  forest2020TilesUrlTemplate={forest2020TilesUrl}
                  forest2020Attribution={forest2020Attribution}
                  sentinel2YearTiles={sentinel2Years}
                  sentinel2Attribution={sentinel2Attribution}
                  className="w-full h-[420px] rounded-lg border border-slate-200 shadow-sm"
                />
              )}
            </div>
            <div className="min-w-0 flex flex-col justify-start">
              {metadata?.lossyear_histogram && (
                <LossYearChart
                  histogram={metadata.lossyear_histogram}
                  cuttingDateIso={metadata.cutting_date_iso}
                />
              )}
              {metadata && (
                <div className="mt-3 space-y-2">
                  {metadata.cutting_date_iso && (
                    <p
                      className={
                        hasTendenzaDeforestazione(metadata)
                          ? 'rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950'
                          : 'rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-900'
                      }
                    >
                      {hasLossFromCutYear(metadata)
                        ? "Le coordinate inserite evidenziano la presenza di deforestazione per l'anno di taglio (vedi grafico in rosso)."
                        : hasTendenzaDeforestazione(metadata)
                          ? tendenzaDeforestazioneUiMessage(
                              parseInt(metadata.cutting_date_iso!.slice(0, 4), 10)
                            )
                          : "Le coordinate inserite non evidenziano la presenza di deforestazione per l'anno di taglio."}
                    </p>
                  )}
                  <p className="text-xs text-slate-600">
                    <strong>Risultato:</strong> pixel Hansen con loss (tutti gli anni) ≈{' '}
                    <span className="tabular-nums font-medium">{metadata.loss_pixel_count ?? '—'}</span>
                    {' · '}
                    AOI ≈ {metadata.aoi_area_ha?.toFixed(2) ?? '—'} ha
                  </p>
                  {metadata.eudr_refined?.jrc_assessment_ok &&
                    metadata.eudr_refined.forest_2020_ha_in_aoi != null && (
                      <p className="text-xs text-slate-700 rounded-md bg-slate-100 border border-slate-200 px-2 py-1.5">
                        <strong>JRC GFC2020 (foresta al 31/12/2020):</strong> nell&apos;AOI ≈{' '}
                        {metadata.eudr_refined.forest_2020_ha_in_aoi.toFixed(2)} ha (
                        {metadata.eudr_refined.forest_2020_pct_aoi != null
                          ? `${metadata.eudr_refined.forest_2020_pct_aoi.toFixed(1)}% dell'AOI`
                          : '—'}
                        ). Loss Hansen <em>dopo</em> il 2020 su quella foresta ≈{' '}
                        {metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha != null
                          ? `${metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha.toFixed(2)} ha`
                          : '0 ha'}
                        {' — '}
                        {metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha != null &&
                        metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha >= 0.5
                          ? 'sopra soglia 0,5 ha → evidenza EUDR-raffinata.'
                          : 'sotto soglia 0,5 ha o assente → evidenza insufficiente / non forest-aligned; nessun hard gate su Hansen dell’intera AOI.'}
                      </p>
                    )}
                  {metadata.eudr_refined?.jrc_assessment_ok &&
                    metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha != null &&
                    metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha < 0.5 && (
                      <p className="text-xs text-slate-800 rounded-md border border-slate-300 bg-slate-50 px-3 py-2">
                        Evidenza insufficiente e non allineata alla foresta 2020: la loss raffinata è sotto
                        0,5 ha. Non si produce un esito hard «non accettabile» sulla sola base Hansen
                        sull&apos;intera AOI.
                      </p>
                    )}
                  {metadata.eudr_refined?.planted_share_of_refined_loss != null &&
                    metadata.eudr_refined.planted_share_of_refined_loss >= 0.7 &&
                    (metadata.eudr_refined.loss_on_forest_2020_post_eudr_ha ?? 0) >= 0.5 && (
                      <p className="text-xs text-amber-950 rounded-md border border-amber-300 bg-amber-50 px-3 py-2">
                        Probabile harvest su planted/plantation — mitigazione documentale consigliata
                        (~{Math.round(metadata.eudr_refined.planted_share_of_refined_loss * 100)}% della
                        loss raffinata su planted). Non attiva da sola un hard «non accettabile».
                      </p>
                    )}
                  {/* Contesto degrado: tipi foresta al 2020 (JRC subtypes) — solo informativo, fuori hard gate */}
                  {metadata.forest_types_2020?.ok &&
                    metadata.forest_types_2020.ha_forest_typed_total != null &&
                    metadata.forest_types_2020.ha_forest_typed_total > 0 && (
                      <div className="rounded-md border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950">
                        <p className="font-semibold">Contesto degrado forestale (snapshot 31/12/2020)</p>
                        <p className="mt-1 text-emerald-900/95">
                          JRC <strong>forest types</strong> nell&apos;AOI (aree classificate foresta):{' '}
                          <span className="tabular-nums">
                            primaria ≈ {metadata.forest_types_2020.ha_primary?.toFixed(2) ?? '—'} ha
                          </span>
                          ,{' '}
                          <span className="tabular-nums">
                            naturalmente rigenerante ≈{' '}
                            {metadata.forest_types_2020.ha_naturally_regenerating?.toFixed(2) ?? '—'} ha
                          </span>
                          ,{' '}
                          <span className="tabular-nums">
                            piantata ≈ {metadata.forest_types_2020.ha_planted?.toFixed(2) ?? '—'} ha
                          </span>
                          . Il degrado EUDR riguarda in particolare transizioni da primaria/naturale verso
                          piantagione <em>dopo</em> il 2020 — qui abbiamo solo la fotografia al cut-off, non
                          l&apos;evoluzione temporale automatica (fuori dal hard gate).
                        </p>
                      </div>
                    )}
                  {metadata.forest_types_2020 && !metadata.forest_types_2020.ok && (
                    <p className="text-xs text-slate-500">
                      Tipi foresta JRC non disponibili: {metadata.forest_types_2020.error ?? '—'}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-600 rounded-md border border-slate-200 bg-white px-2 py-1.5">
                    Screening geospaziale non vincolante. GFC/GFT non sostituiscono la due diligence (Art.
                    9–11 EUDR).
                    {metadata.eudr_refined?.jrc_dataset_citation
                      ? ` Dataset: ${metadata.eudr_refined.jrc_dataset_citation}`
                      : ''}
                  </p>
                  <details className="rounded-md border border-amber-100 bg-amber-50/60 p-2 text-[11px] text-amber-950">
                    <summary className="cursor-pointer font-medium">Fonte dati e limiti</summary>
                    <ul className="mt-2 list-disc pl-4 space-y-1 text-amber-900/95">
                      <li>
                        <strong>Hansen GFC</strong> (UMD/GLAD, Landsat, ~30 m) mappa <em>stand-replacement
                        loss</em> con un <strong>anno</strong> per pixel; l&apos;ultimo anno disponibile nel
                        catalogo EE attuale è il <strong>2024</strong> (v1.12). Quando GLAD pubblica una
                        versione successiva si potrà estendere agli anni successivi aggiornando l&apos;asset
                        in codice.
                      </li>
                      <li>
                        Il fornitore indica che il dataset <strong>non è provato</strong> per analisi
                        areali rigorose EUDR; va usato come <strong>screening</strong> insieme ad altre
                        evidenze.
                      </li>
                      <li>
                        <strong>Rigorosità EUDR:</strong> nessun automatismo è &quot;il più rigoroso&quot; al
                        100% — la Commissione indica JRC GFC2020 come fonte <em>non obbligatoria</em> ma
                        allineata al cut-off; l&apos;approccio raffinato (foresta 2020 + loss successiva +
                        soglia ha) riduce falsi positivi rispetto al solo Hansen.
                      </li>
                      <li>
                        <strong>Data di taglio vs anno Hansen:</strong> se il taglio è a fine anno e la loss
                        cade nello stesso anno, Hansen non distingue mese — usare i compositi Sentinel-2 per
                        anno nella mappa o verifica manuale. In mappa/grafico il <strong>rosso</strong> è dalla
                        data di taglio in poi (≥ anno taglio), così la loss nell&apos;anno inserito è evidenziata;
                        il <strong>blu</strong> è solo per gli anni precedenti. Il gate risultato segue i metadati
                        run (JRC ∩ Hansen / soglie).
                      </li>
                      <li>
                        Questo flusso usa <strong>JRC GFC2020 V4</strong> + <strong>GFT subtypes V2</strong>{' '}
                        (10 m) per la foresta al 31/12/2020 e, sopra soglia 0,5 ha, per il gate raffinato.
                        Non si afferma un uplift di accuratezza certificato rispetto a V3.
                      </li>
                      <li>
                        Per <strong>frequenza maggiore</strong> (es. Sentinel-2 ogni ~5 giorni) servono
                        time-series/bi-temporale dedicate oltre questo screening.
                      </li>
                    </ul>
                  </details>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
