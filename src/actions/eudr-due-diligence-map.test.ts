import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import * as paths from '../../modules/eudr-due-diligence/storage/paths'

type Row = Record<string, unknown>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loaded = Record<string, any>

type Options = {
  largeArea?: boolean
  locked?: boolean
  preflightError?: boolean
  assessmentError?: boolean
  aoiUploadError?: boolean
  failedRenderYears?: number[]
  pngUpload?: 'error' | 'throw'
  reportBuildError?: boolean
  reportUploadThrow?: boolean
  holdTiles?: boolean
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function setup(options: Options = {}) {
  const events: string[] = []
  const stored = new Map<string, string | Buffer>()
  const writes: Array<{ path: string; value: string | Buffer }> = []
  const renderedYears: number[] = []
  let metadata: Row = options.locked
    ? { dd_analysis_in_progress: true, dd_analysis_started_at: new Date().toISOString() }
    : {}
  let releaseTiles!: () => void
  const tilesGate = new Promise<void>((resolve) => {
    releaseTiles = resolve
  })
  if (!options.holdTiles) releaseTiles()

  const user = { id: 'u1' }
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from() {
      let update: Row | null = null
      const query = {
        select() { return query },
        eq() { return query },
        update(value: Row) { update = value; return query },
        single() { return Promise.resolve({ data: { metadata: { ...metadata }, user_id: 'u1' }, error: null }) },
        then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
          if (update) {
            metadata = { ...(update.metadata as Row) }
            events.push(metadata.dd_analysis_in_progress ? 'lock' : 'unlock')
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject)
        },
      }
      return query
    },
    storage: {
      from() {
        return {
          async upload(file: string, value: string | Buffer) {
            events.push(`upload:${path.basename(file)}`)
            writes.push({ path: file, value })
            if (file.endsWith('aoi.geojson') && options.aoiUploadError) {
              return { error: { message: 'AOI upload failed' } }
            }
            if (file.endsWith('.png')) {
              if (options.pngUpload === 'error') return { error: { message: 'PNG upload failed' } }
              if (options.pngUpload === 'throw') throw new Error('PNG upload threw')
            }
            if (file.endsWith('dd_report.json') && options.reportUploadThrow) {
              throw new Error('Report upload threw')
            }
            stored.set(file, value)
            return { error: null }
          },
          async download(file: string) {
            events.push(`download:${path.basename(file)}`)
            const value = stored.get(file)
            return value === undefined
              ? { data: null, error: new Error('missing') }
              : { data: { text: async () => String(value) }, error: null }
          },
          async remove() { return { error: null } },
        }
      },
    },
  }

  const geometry = {
    buffer() { return geometry },
    bounds() { return { bounds: true } },
  }
  const ee = {
    Geometry() { return geometry },
    Image(image: { year: number }) {
      return {
        getThumbURL(_params: unknown, cb: (url: string | null, error?: Error) => void) {
          renderedYears.push(image.year)
          events.push(`render:${image.year}`)
          if (options.failedRenderYears?.includes(image.year)) cb(null, new Error('render failed'))
          else cb(`https://example.test/${image.year}`)
        },
      }
    },
  }

  const polygon = { type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] }
  const prefix = '@/features/eudr-due-diligence/'
  let uuid = 0
  const mocks: Record<string, unknown> = {
    crypto: { randomUUID: () => `run-${++uuid}` },
    '@infra/supabase/server': { createClient: async () => client },
    '@infra/supabase/admin': { createServiceRoleClient: () => client },
    '@core/constants': { EUDR_TOOL_ID: 'eudr' },
    '@/actions/questions': { validateSessionAccess: async () => ({ user }) },
    '@google/earthengine': ee,
    [prefix + 'storage/paths']: paths,
    [prefix + 'storage/buildDdReportPayload']: {
      buildDdReportPayload(
        meta: Row,
        _snapshot: unknown,
        _dual: boolean,
        snapshot: { hasSnapshot: boolean; snapshotSkipReason: string }
      ) {
        if (options.reportBuildError) throw new Error('Report build failed')
        return {
          run_id: meta.run_id,
          snapshot_storage_filename: paths.AOI_MAP_RENDER_FILENAME,
          has_snapshot: snapshot.hasSnapshot,
          snapshot_skip_reason: snapshot.snapshotSkipReason,
        }
      },
    },
    [prefix + 'storage/cleanupSessionRuns']: {
      removePreviousDueDiligenceRuns: async () => { events.push('cleanup') },
    },
    [prefix + 'server/earthengine/initialize']: {
      isEarthEngineConfigured: () => true,
      ensureEarthEngineInitialized: async () => {},
    },
    [prefix + 'server/earthengine/normalizeAoi']: {
      normalizeAoiInput: () => ({ geometries: [polygon] }),
    },
    [prefix + 'aoiAnalysisPreflight']: {
      aoiPreflightRejectMessage: () => options.preflightError ? 'Preflight rejected' : null,
      aoiScalePreflightWarning: () => null,
    },
    [prefix + 'polygonOverlap']: { aoiHasOverlappingPolygons: () => false },
    [prefix + 'prepareAoiGeometry']: {
      AOI_S2_MAX_BBOX_KM2: 2500,
      aoiBoundingBoxAreaKm2: () => options.largeArea ? 2501 : 10,
      featureCollectionFromGeometries: (g: unknown) => ({ type: 'FeatureCollection', g }),
      geometriesToMapGeometry: (g: unknown) => g,
      simplifyAoiGeometries: (g: unknown) => g,
    },
    [prefix + 'dissolveAoiPolygons']: { dissolveOverlappingAoiPolygons: (g: unknown) => g },
    [prefix + 'server/earthengine/runEudrAoiAssessment']: {
      runEudrAoiAssessment: async () => {
        events.push('assessment')
        if (options.assessmentError) throw new Error('JRC GFC2020 non disponibile')
        return { jrc_assessment_ok: true, aoi_area_ha: 1 }
      },
    },
    [prefix + 'server/earthengine/slotLedger']: {
      withEarthEngineSlot: async (_kind: string, work: () => Promise<unknown>) => work(),
    },
    [prefix + 'server/earthengine/getHansenLossTiles']: {
      getHansenLossTilesForAoi: async () => {
        events.push('tiles:hansen')
        await tilesGate
        events.push('tiles:hansen:done')
        return { tilesUrlTemplate: 'hansen', dualClassMode: true }
      },
    },
    [prefix + 'server/earthengine/getJrcForest2020Tiles']: {
      getJrcForest2020TilesForAoi: async () => {
        events.push('tiles:jrc')
        await tilesGate
        return { tilesUrlTemplate: 'jrc' }
      },
    },
    [prefix + 'server/earthengine/getSentinel2YearCompositeTiles']: {
      getSentinel2YearCompositeTilesForAoi: async () => {
        events.push('tiles:s2')
        await tilesGate
        return { years: [{ year: 2023 }] }
      },
    },
    [prefix + 'server/earthengine/aoiMapLayerSpecs']: {
      composeAoiPosterEeImage: ({ sentinel2Year }: { sentinel2Year: number }) => ({ year: sentinel2Year }),
    },
    [prefix + 'aoiRiskGate']: {
      buildDdLastRunSnapshot: (meta: Row) => ({ run_id: meta.run_id, triggers_non_accettabile: false }),
    },
  }

  const source = fs.readFileSync(path.join(process.cwd(), 'src/actions/eudr-due-diligence.ts'), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2017,
      esModuleInterop: true,
    },
  }).outputText
  const mod = { exports: {} as Loaded }
  const fetchMock = async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(3000),
  })
  new Function('require', 'module', 'exports', 'fetch', compiled)(
    (name: string) => mocks[name] ?? {},
    mod,
    mod.exports,
    fetchMock
  )

  return {
    events,
    writes,
    renderedYears,
    releaseTiles,
    metadata: () => metadata,
    reports: () => writes
      .filter((w) => w.path.endsWith('dd_report.json'))
      .map((w) => JSON.parse(String(w.value)) as Row),
    run: (): Promise<Loaded> => mod.exports.runDueDiligenceAoiAnalysis('s1', polygon, '2022'),
  }
}

test('map PNG starts with map layers and the complete report is written once', async () => {
  const h = setup({ holdTiles: true })
  const running = h.run()
  for (let i = 0; i < 20 && !h.events.includes('render:2024'); i++) await tick()
  assert.ok(h.events.includes('tiles:hansen'))
  assert.ok(h.events.includes('tiles:jrc'))
  assert.ok(h.events.includes('tiles:s2'))
  assert.ok(h.events.includes('render:2024'))
  assert.equal(h.events.includes('tiles:hansen:done'), false)
  assert.equal(h.reports().length, 0)
  assert.equal(h.metadata().dd_analysis_in_progress, true)

  h.releaseTiles()
  const result = await running
  assert.equal(result.error, undefined)
  assert.equal(result.lossTiles.tilesUrlTemplate, 'hansen')
  assert.deepEqual(h.reports(), [{
    run_id: result.runId,
    snapshot_storage_filename: 'aoi_map_render.png',
    has_snapshot: true,
    snapshot_skip_reason: 'ok',
  }])
  assert.equal(h.events.some((e) => e.startsWith('download:')), false)
  assert.ok(h.events.indexOf('upload:aoi_map_render.png') < h.events.indexOf('upload:dd_report.json'))
  assert.equal(h.metadata().dd_analysis_in_progress, undefined)
  assert.ok(h.metadata().dd_last_run)
})

test('failed primary PNG render falls back to the last successful Sentinel-2 year', async () => {
  const h = setup({ failedRenderYears: [2024] })
  const result = await h.run()
  assert.equal(result.error, undefined)
  assert.deepEqual(h.renderedYears, [2024, 2023])
  assert.equal(h.reports().length, 1)
  assert.equal(h.reports()[0].has_snapshot, true)
})

for (const [name, options, reason] of [
  ['render failure', { failedRenderYears: [2024, 2023] }, 'render_failed'],
  ['PNG upload error', { pngUpload: 'error' }, 'persist_failed'],
  ['PNG upload exception', { pngUpload: 'throw' }, 'persist_failed'],
  ['area above Sentinel-2 limit', { largeArea: true }, 's2_bbox_skipped'],
] as Array<[string, Options, string]>) {
  test(`${name} writes one report without a snapshot`, async () => {
    const h = setup(options)
    const result = await h.run()
    assert.equal(result.error, undefined)
    assert.equal(h.reports().length, 1)
    assert.equal(h.reports()[0].has_snapshot, false)
    assert.equal(h.reports()[0].snapshot_skip_reason, reason)
    assert.equal(h.events.some((e) => e.startsWith('download:')), false)
    if (options.largeArea) {
      assert.deepEqual(h.renderedYears, [])
      assert.equal(h.events.includes('tiles:s2'), false)
    }
    assert.equal(h.metadata().dd_analysis_in_progress, undefined)
  })
}

for (const [name, options, error] of [
  ['assessment failure', { assessmentError: true }, 'JRC GFC2020 non disponibile'],
  ['AOI upload failure', { aoiUploadError: true }, 'AOI upload failed'],
  ['report build failure', { reportBuildError: true }, 'Report build failed'],
  ['report upload exception', { reportUploadThrow: true }, 'Report upload threw'],
] as Array<[string, Options, string]>) {
  test(`${name} returns the existing error and releases the lock`, async () => {
    const h = setup(options)
    const result = await h.run()
    assert.equal(result.error, error)
    assert.equal(h.metadata().dd_analysis_in_progress, undefined)
    assert.equal(h.metadata().dd_last_run, undefined)
    if (options.assessmentError || options.aoiUploadError) {
      assert.deepEqual(h.renderedYears, [])
      assert.equal(h.reports().length, 0)
    }
  })
}

test('preflight rejection and an active lock prevent analysis', async () => {
  const rejected = setup({ preflightError: true })
  assert.equal((await rejected.run()).error, 'Preflight rejected')
  assert.deepEqual(rejected.events, [])

  const locked = setup({ locked: true })
  assert.match((await locked.run()).error, /già in corso/)
  assert.deepEqual(locked.events, [])
  assert.equal(locked.metadata().dd_analysis_in_progress, true)
})
