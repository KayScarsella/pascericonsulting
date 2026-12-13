'use client'

import { useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import Map, { Source, Layer, NavigationControl, type MapRef } from 'react-map-gl/maplibre'
import type { LayerProps } from 'react-map-gl/maplibre'
import 'maplibre-gl/dist/maplibre-gl.css'
import { COLOR_POST_CUT, COLOR_POST_EU_ONLY } from '../constants/hansen-visual'
import { MAP_TILES_MISSING_IT } from '../constants/geospatial-outcomes'

const MAP_STYLE_LIGHT = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json'

const SATELLITE_TILES_ESRI = [
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
]

/** Opzionale: basemap raster da env (stesso schema URL tile XYZ Esri). */
function getHighResTilesTemplate(): string | null {
  if (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_SATELLITE_TILES_HIGH_RES?.trim()) {
    return process.env.NEXT_PUBLIC_SATELLITE_TILES_HIGH_RES.trim()
  }
  return null
}

type FeatureCollection = {
  type: 'FeatureCollection'
  features: Array<{ type: string; geometry?: { type: string; coordinates: unknown } }>
}

type LonLatBounds = { minLon: number; maxLon: number; minLat: number; maxLat: number }

/** Walk all coordinate arrays in a GeoJSON geometry and accumulate lon/lat bounds. */
function walkCoords(coords: unknown, acc: LonLatBounds): void {
  if (!Array.isArray(coords) || coords.length === 0) return
  if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
    const lon = coords[0] as number
    const lat = coords[1] as number
    if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      acc.minLon = Math.min(acc.minLon, lon)
      acc.maxLon = Math.max(acc.maxLon, lon)
      acc.minLat = Math.min(acc.minLat, lat)
      acc.maxLat = Math.max(acc.maxLat, lat)
    }
    return
  }
  for (const child of coords) walkCoords(child, acc)
}

function computeFeatureBounds(feature: FeatureCollection['features'][number]): LonLatBounds | null {
  const geom = feature.geometry
  if (!geom || !('coordinates' in geom) || geom.coordinates == null) return null
  const acc: LonLatBounds = {
    minLon: Infinity,
    maxLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
  }
  walkCoords(geom.coordinates, acc)
  if (acc.minLon === Infinity) return null
  return acc
}

/** Bounds of first valid feature (one lot) — avoids world-zoom on multi-lot GeoJSON. */
function computeFocusLotBounds(fc: FeatureCollection): LonLatBounds | null {
  for (const feature of fc.features ?? []) {
    const bounds = computeFeatureBounds(feature)
    if (bounds) return bounds
  }
  return null
}

/** Union bbox of all features — for maxBounds / raster Source.bounds (limit EE tile fetches). */
function computeAllFeatureBounds(fc: FeatureCollection): LonLatBounds | null {
  const acc: LonLatBounds = {
    minLon: Infinity,
    maxLon: -Infinity,
    minLat: Infinity,
    maxLat: -Infinity,
  }
  let any = false
  for (const feature of fc.features ?? []) {
    const b = computeFeatureBounds(feature)
    if (!b) continue
    any = true
    acc.minLon = Math.min(acc.minLon, b.minLon)
    acc.maxLon = Math.max(acc.maxLon, b.maxLon)
    acc.minLat = Math.min(acc.minLat, b.minLat)
    acc.maxLat = Math.max(acc.maxLat, b.maxLat)
  }
  return any ? acc : null
}

/** Pad lon/lat bbox ~10% (min ~0.02°) so outline/tiles non tagliano il bordo AOI. */
function padBounds(b: LonLatBounds, factor = 0.1): LonLatBounds {
  const dLon = Math.max((b.maxLon - b.minLon) * factor, 0.02)
  const dLat = Math.max((b.maxLat - b.minLat) * factor, 0.02)
  return {
    minLon: Math.max(-180, b.minLon - dLon),
    maxLon: Math.min(180, b.maxLon + dLon),
    minLat: Math.max(-90, b.minLat - dLat),
    maxLat: Math.min(90, b.maxLat + dLat),
  }
}

function boundsToRasterTuple(b: LonLatBounds): [number, number, number, number] {
  return [b.minLon, b.minLat, b.maxLon, b.maxLat]
}

function fitMapToBounds(
  mapRef: RefObject<MapRef | null>,
  bounds: LonLatBounds,
  setViewState: Dispatch<SetStateAction<{ longitude: number; latitude: number; zoom: number }>>,
  duration = 0
): void {
  const { minLon, maxLon, minLat, maxLat } = bounds
  const center = { longitude: (minLon + maxLon) / 2, latitude: (minLat + maxLat) / 2 }
  setViewState((prev) => ({ ...prev, ...center, zoom: Math.max(prev.zoom, 10) }))
  try {
    const m = mapRef.current?.getMap() as unknown as {
      fitBounds?: (b: [[number, number], [number, number]], o: { padding: number; duration: number }) => void
    }
    m?.fitBounds?.(
      [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      { padding: 40, duration }
    )
  } catch {
    /* ignore */
  }
}

export type YearTileEntry = { year: number; tilesUrlTemplate: string }

type Props = {
  /** Chiamato quando la mappa è pronta — per cattura canvas → PNG su storage */
  onMapLoad?: (map: { getCanvas: () => HTMLCanvasElement }) => void
  geoJsonUrl: string | null
  lossTilesUrlTemplate?: string | null
  lossAttribution?: string
  lossDualClassMode?: boolean
  /** Rosso = ultimo anno Hansen (taglio successivo al catalogo) */
  lossTendenzaDualMode?: boolean
  /** Overlay verde: foresta JRC al 31/12/2020 */
  forest2020TilesUrlTemplate?: string | null
  forest2020Attribution?: string
  /** Compositi Sentinel-2 per anno (clip AOI) — overlay opzionale sul satellite */
  sentinel2YearTiles?: YearTileEntry[]
  sentinel2Attribution?: string
  className?: string
}

const aoiFillLayer: LayerProps = {
  id: 'aoi-fill',
  type: 'fill',
  paint: { 'fill-color': '#1e40af', 'fill-opacity': 0.08 },
}

const aoiLineLayer: LayerProps = {
  id: 'aoi-line',
  type: 'line',
  paint: { 'line-color': '#1e3a8a', 'line-width': 2.5 },
}

/** Keep Sources mounted: conditional unmount remounts layers on top of AOI (outline/colors vanish). */
function layerVisibility(visible: boolean): { visibility: 'visible' | 'none' } {
  return { visibility: visible ? 'visible' : 'none' }
}

export function DueDiligenceMap({
  onMapLoad,
  geoJsonUrl,
  lossTilesUrlTemplate,
  lossAttribution,
  lossDualClassMode = false,
  lossTendenzaDualMode = false,
  forest2020TilesUrlTemplate,
  forest2020Attribution,
  sentinel2YearTiles,
  sentinel2Attribution,
  className,
}: Props) {
  const [geojson, setGeojson] = useState<FeatureCollection | null>(null)
  const [viewState, setViewState] = useState({ longitude: 0, latitude: 20, zoom: 2 })
  const [showBasemap, setShowBasemap] = useState(true)
  const [showForest2020, setShowForest2020] = useState(true)
  const [showLoss, setShowLoss] = useState(true)
  /** Sentinel-2 annual composite — solo AOI; satellite Esri resta sempre a opacità massima */
  const [sentinel2Opacity, setSentinel2Opacity] = useState(0)
  const [forestOpacity, setForestOpacity] = useState(0.55)
  const [lossOpacity, setLossOpacity] = useState(0.86)
  const [selectedYear, setSelectedYear] = useState<number | null>(null)
  const [aoiBounds, setAoiBounds] = useState<LonLatBounds | null>(null)
  const [tileBounds, setTileBounds] = useState<LonLatBounds | null>(null)
  const mapRef = useRef<MapRef>(null)
  const pendingFitRef = useRef<{ bounds: LonLatBounds; duration: number } | null>(null)
  const mapReadyRef = useRef(false)

  const highResTiles = useMemo(() => getHighResTilesTemplate(), [])
  const yearsAvailable = useMemo(
    () => sentinel2YearTiles?.map((e) => e.year) ?? [],
    [sentinel2YearTiles]
  )
  // Resolve year synchronously so first paint uses S2 sources (avoid Esri→S2 remount above AOI).
  const resolvedYear =
    selectedYear ?? (yearsAvailable.length > 0 ? yearsAvailable[yearsAvailable.length - 1] : null)
  const activeYearEntry =
    resolvedYear != null ? sentinel2YearTiles?.find((e) => e.year === resolvedYear) : null

  function requestFitToBounds(bounds: LonLatBounds, duration: number) {
    if (mapReadyRef.current && mapRef.current) {
      fitMapToBounds(mapRef, bounds, setViewState, duration)
    } else {
      pendingFitRef.current = { bounds, duration }
      // Still update viewState center so first paint is closer
      const center = {
        longitude: (bounds.minLon + bounds.maxLon) / 2,
        latitude: (bounds.minLat + bounds.maxLat) / 2,
      }
      setViewState((prev) => ({ ...prev, ...center, zoom: Math.max(prev.zoom, 10) }))
    }
  }

  function bringAoiLayersToFront() {
    try {
      const map = mapRef.current?.getMap() as
        | { getLayer?: (id: string) => unknown; moveLayer?: (id: string) => void }
        | undefined
      if (!map?.moveLayer) return
      if (map.getLayer?.('aoi-fill')) map.moveLayer('aoi-fill')
      if (map.getLayer?.('aoi-line')) map.moveLayer('aoi-line')
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (!geoJsonUrl) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGeojson(null)
      setAoiBounds(null)
      pendingFitRef.current = null
      return
    }
    fetch(geoJsonUrl)
      .then((r) => r.json())
      .then((data: FeatureCollection) => {
        setGeojson(data)
        const focus = computeFocusLotBounds(data)
        const all = computeAllFeatureBounds(data)
        setAoiBounds(focus)
        setTileBounds(all ? padBounds(all) : null)
        if (focus) requestFitToBounds(focus, 0)
      })
      .catch(() => {
        setGeojson(null)
        setAoiBounds(null)
        setTileBounds(null)
      })
  }, [geoJsonUrl])

  // After any thematic/basemap source change, keep AOI outline above rasters.
  useEffect(() => {
    if (!geojson || !mapReadyRef.current) return
    bringAoiLayersToFront()
  }, [
    geojson,
    showBasemap,
    showForest2020,
    showLoss,
    activeYearEntry?.year,
    forest2020TilesUrlTemplate,
    lossTilesUrlTemplate,
  ])

  const rasterBounds = tileBounds ? boundsToRasterTuple(tileBounds) : undefined
  const mapMaxBounds = tileBounds
    ? ([
        [tileBounds.minLon, tileBounds.minLat],
        [tileBounds.maxLon, tileBounds.maxLat],
      ] as [[number, number], [number, number]])
    : undefined

  const mapClass = useMemo(() => className ?? 'w-full h-[480px] rounded-lg border border-slate-200', [className])

  return (
    <div className="space-y-3">
      {/* Controlli layer */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
        <span className="font-semibold text-slate-700">Layer</span>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={showBasemap}
            onChange={(e) => setShowBasemap(e.target.checked)}
          />
          Basemap / satellite
        </label>
        {aoiBounds && (
          <button
            type="button"
            className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
            onClick={() => requestFitToBounds(aoiBounds, 400)}
          >
            Centra
          </button>
        )}
        {forest2020TilesUrlTemplate && (
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showForest2020}
              onChange={(e) => setShowForest2020(e.target.checked)}
            />
            Foresta 31/12/2020 (JRC)
          </label>
        )}
        {lossTilesUrlTemplate && (
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showLoss} onChange={(e) => setShowLoss(e.target.checked)} />
            Loss Hansen
          </label>
        )}
        {yearsAvailable.length > 0 && (
          <span className="inline-flex items-center gap-2 ml-2 pl-2 border-l border-slate-200">
            <span className="text-slate-600">Immagine anno:</span>
            <select
              className="rounded border border-slate-300 px-2 py-1 text-xs"
              value={resolvedYear ?? ''}
              onChange={(e) => setSelectedYear(e.target.value ? Number(e.target.value) : null)}
            >
              {yearsAvailable.map((y) => (
                <option key={y} value={y}>
                  {y} (Sentinel-2)
                </option>
              ))}
            </select>
          </span>
        )}
      </div>

      <div className={mapClass}>
        <Map
          ref={mapRef}
          {...viewState}
          onLoad={() => {
            mapReadyRef.current = true
            const pending = pendingFitRef.current
            if (pending) {
              pendingFitRef.current = null
              fitMapToBounds(mapRef, pending.bounds, setViewState, pending.duration)
            }
            bringAoiLayersToFront()
            try {
              const m = mapRef.current?.getMap() as { getCanvas?: () => HTMLCanvasElement } | undefined
              if (m?.getCanvas && onMapLoad) onMapLoad(m as { getCanvas: () => HTMLCanvasElement })
            } catch {
              /* ignore */
            }
          }}
          onMove={(evt) => setViewState(evt.viewState)}
          mapStyle={MAP_STYLE_LIGHT}
          reuseMaps
          maxZoom={22}
          maxBounds={mapMaxBounds}
        >
          <NavigationControl position="top-right" showCompass={true} />
          {/*
            Basemap + thematic rasters stay mounted; toggle via layout.visibility.
            Unmounting/remounting appends layers above AOI → outline and colors disappear.
          */}
          {activeYearEntry ? (
            <>
              <Source
                id="satellite-under-s2"
                type="raster"
                tiles={SATELLITE_TILES_ESRI}
                tileSize={256}
                attribution="Esri"
              >
                <Layer
                  id="satellite-under-s2-layer"
                  type="raster"
                  layout={layerVisibility(showBasemap)}
                  paint={{ 'raster-opacity': 1 }}
                />
              </Source>
              <Source
                id="s2-year"
                type="raster"
                tiles={[activeYearEntry.tilesUrlTemplate]}
                tileSize={256}
                attribution={sentinel2Attribution || 'Sentinel-2'}
                {...(rasterBounds ? { bounds: rasterBounds } : {})}
              >
                <Layer
                  id="s2-year-layer"
                  type="raster"
                  layout={layerVisibility(showBasemap)}
                  paint={{ 'raster-opacity': sentinel2Opacity }}
                />
              </Source>
            </>
          ) : highResTiles ? (
            <Source
              id="satellite-hires"
              type="raster"
              tiles={[highResTiles]}
              tileSize={256}
              attribution="High-res tiles (config)"
            >
              <Layer
                id="satellite-hires-layer"
                type="raster"
                layout={layerVisibility(showBasemap)}
                paint={{ 'raster-opacity': 1 }}
              />
            </Source>
          ) : (
            <Source
              id="satellite"
              type="raster"
              tiles={SATELLITE_TILES_ESRI}
              tileSize={256}
              attribution="Esri"
            >
              <Layer
                id="satellite-layer"
                type="raster"
                layout={layerVisibility(showBasemap)}
                paint={{ 'raster-opacity': 1 }}
              />
            </Source>
          )}
          {forest2020TilesUrlTemplate && (
            <Source
              id="forest-2020"
              type="raster"
              tiles={[forest2020TilesUrlTemplate]}
              tileSize={256}
              attribution={forest2020Attribution || 'JRC'}
              {...(rasterBounds ? { bounds: rasterBounds } : {})}
            >
              <Layer
                id="forest-2020-raster"
                type="raster"
                layout={layerVisibility(showForest2020)}
                paint={{ 'raster-opacity': forestOpacity }}
              />
            </Source>
          )}
          {lossTilesUrlTemplate && (
            <Source
              id="hansen-loss"
              type="raster"
              tiles={[lossTilesUrlTemplate]}
              tileSize={256}
              attribution={lossAttribution || 'Hansen'}
              {...(rasterBounds ? { bounds: rasterBounds } : {})}
            >
              <Layer
                id="hansen-loss-raster"
                type="raster"
                layout={layerVisibility(showLoss)}
                paint={{ 'raster-opacity': lossOpacity }}
              />
            </Source>
          )}
          {geojson && (
            <Source id="aoi" type="geojson" data={geojson as GeoJSON.FeatureCollection}>
              <Layer {...aoiFillLayer} />
              <Layer {...aoiLineLayer} />
            </Source>
          )}
        </Map>
      </div>

      {/* Opacità (satellite Esri sempre al 100%; qui solo overlay) */}
      {(activeYearEntry || forest2020TilesUrlTemplate || lossTilesUrlTemplate) && (
        <div className="flex flex-wrap gap-4 text-[11px] text-slate-600">
          {activeYearEntry && (
            <label className="inline-flex items-center gap-2">
              Opacità Sentinel-2 (solo AOI)
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(sentinel2Opacity * 100)}
                onChange={(e) => setSentinel2Opacity(Number(e.target.value) / 100)}
              />
            </label>
          )}
          {forest2020TilesUrlTemplate && (
            <label className="inline-flex items-center gap-2">
              Opacità foresta 2020
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(forestOpacity * 100)}
                onChange={(e) => setForestOpacity(Number(e.target.value) / 100)}
              />
            </label>
          )}
          {lossTilesUrlTemplate && (
            <label className="inline-flex items-center gap-2">
              Opacità loss
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(lossOpacity * 100)}
                onChange={(e) => setLossOpacity(Number(e.target.value) / 100)}
              />
            </label>
          )}
        </div>
      )}

      <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-700 space-y-2">
        {lossTilesUrlTemplate && lossDualClassMode && (
          <div className="flex flex-wrap gap-4 pb-2 border-b border-slate-200">
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="h-4 w-4 rounded shadow-sm" style={{ backgroundColor: COLOR_POST_EU_ONLY }} />
              {lossTendenzaDualMode
                ? 'Blu: loss 2021…anno prima dell’ultimo Hansen'
                : 'Blu: loss 2021…anno prima del taglio (escluso anno inserito)'}
            </span>
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="h-4 w-4 rounded shadow-sm" style={{ backgroundColor: COLOR_POST_CUT }} />
              {lossTendenzaDualMode
                ? 'Rosso: loss nell’ultimo anno Hansen (tendenza / evidenza indicativa)'
                : 'Rosso: dall’anno di taglio in poi (≥) — incluso l’anno inserito'}
            </span>
          </div>
        )}
        {forest2020TilesUrlTemplate && (
          <p>
            <strong>Verde:</strong> area classificata <strong>foresta al 31/12/2020</strong> (JRC GFC2020 V4, 10 m).
            Non è l&apos;unica fonte ammessa dall&apos;UE ma è quella esplicitamente legata al cut-off EUDR.
          </p>
        )}
        {activeYearEntry && (
          <p>
            <strong>Sentinel-2 {selectedYear}:</strong> composito annuale ad alta risoluzione sull&apos;area di
            interesse; regolare l&apos;opacità sopra per sovrapporlo al satellite.
          </p>
        )}
        {!lossTilesUrlTemplate && (
          <p className="text-amber-800">{MAP_TILES_MISSING_IT}</p>
        )}
      </div>
    </div>
  )
}
