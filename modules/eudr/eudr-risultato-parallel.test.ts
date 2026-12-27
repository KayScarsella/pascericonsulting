import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { EUDR_DDS_REQUIRED_QUESTION_IDS, EUDR_PREFILL_DERIVED_QUESTION_IDS } from "./eudr-question-ids"

// The loader executes the real server modules with isolated database and storage clients.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const nativeRequire = createRequire(import.meta.url)
const compiled = new Map<string, string>()
const tick = () => new Promise<void>((r) => setTimeout(r, 5))
async function waitUntil(condition: () => boolean) {
  const deadline = Date.now() + 3000
  while (!condition() && Date.now() < deadline) await tick()
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value ?? null))

const snapshot = {
  run_id: "run-1",
  completed_at: "2026-01-01T00:00:00.000Z",
  dataset_id: "test",
  eudr_cutoff_date: "2020-12-31",
  has_loss_after_eudr_cutoff: true,
  has_loss_after_cutting_date: true,
  triggers_non_accettabile: true,
  reasons: ["loss"],
  tendenza_rule_applied: true,
}

const baseResult = {
  details: [],
  overallRisk: 0,
  outcome: "accettabile",
  outcomeDescription: "Accettabile",
  expiryDate: "2027-01-01",
}

type Call = {
  table: string
  columns: string
  filters: Record<string, Any>
  update?: Any
  done: boolean
}

function createFixture(sources: Record<string, string> = {}) {
  const calls: Call[] = []
  const storageCalls: string[] = []
  const callbacks: (() => Promise<void>)[] = []
  const state: Any = {
    role: "premium",
    userId: "owner",
    loggedIn: true,
    missingSession: false,
    parent: true,
    hold: new Set<string>(),
    failures: new Map<string, Error>(),
    adminAvailable: true,
    artifactVisible: true,
    activeLabels: 0,
    maxLabels: 0,
    sections: [],
  }
  state.session = {
    id: "child",
    user_id: "owner",
    parent_session_id: "parent",
    metadata: { dd_last_run: { ...snapshot } },
    status: "completed",
    final_outcome: "Rischio Non Trascurabile",
    evaluation_code: 1,
    created_at: "2026-01-01T00:00:00.000Z",
  }
  const released: (() => void)[] = []
  const wait = async (key: string) => {
    if (state.hold.has(key)) await new Promise<void>((r) => released.push(r))
    else await new Promise<void>((r) => setTimeout(r, 1))
    const failure = state.failures.get(key)
    if (failure) throw failure
  }
  const release = () => {
    state.hold.clear()
    for (const r of released.splice(0)) r()
  }

  const report = {
    run_id: "run-1",
    dd_last_run: { ...snapshot },
    lossyear_histogram: {},
    cutting_date_iso: "2025-01-01",
    has_snapshot: true,
    snapshot_storage_filename: "map.png",
  }
  const files = new Map<string, string>([
    ["owner/eudr-due-diligence/child/dd_report.json", JSON.stringify(report)],
  ])

  const labelTables = Array.from({ length: 6 }, (_, i) => `labels_${i}`)
  state.sections = [{
    id: "section",
    title: "Section",
    questions: [
      { id: "supplier", text: "Supplier", type: "supplier_manager", config: null },
      ...labelTables.map((table) => ({
        id: table,
        text: table,
        type: "async_select",
        config: { source_table: table },
      })),
    ],
  }]

  function resultFor(call: Call): Any {
    const { table, columns, filters } = call
    if (call.update) {
      Object.assign(state.session, plain(call.update))
      return null
    }
    switch (table) {
      case "assessment_sessions":
        if (filters.id === "child") return state.missingSession ? null : plain(state.session)
        if (filters.id === "parent") return { id: "parent", user_id: "owner", evaluation_code: 42 }
        if (filters.id === "artifact") return state.artifactVisible ? { user_id: "other-owner" } : null
        return null
      case "profiles":
        return { full_name: "Owner" }
      case "species":
        return { common_name: "Oak", scientific_name: "Quercus" }
      case "country":
        if (columns === "id, country_risk") return [{ id: "it", country_risk: "RB" }]
        return { country_name: "Italy", conflicts: false }
      case "sections":
        return state.sections
      case "suppliers":
        return [{ id: "sup", name: "Supplier name", vat_number: null }]
      case "mitigation_history":
        if (columns === "new_answer") return null
        return [{
          id: "m1",
          question_id: "labels_0",
          previous_answer: "a",
          new_answer: "b",
          mitigated_at: "2026-01-02T00:00:00.000Z",
        }]
      default:
        if (labelTables.includes(table)) {
          return (filters.id as string[]).map((id) => ({ id, name: `${table}:${id}` }))
        }
        throw new Error(`Unexpected table ${table}`)
    }
  }

  const client: Any = {
    from(table: string) {
      const call: Call = { table, columns: "", filters: {}, done: false }
      let started = false
      let promise: Promise<Any>
      const query: Any = {
        select(columns: string) { call.columns = columns; return query },
        eq(column: string, value: Any) { call.filters[column] = value; return query },
        in(column: string, value: Any) { call.filters[column] = value; return query },
        order() { return query },
        limit() { return query },
        single() { return query },
        maybeSingle() { return query },
        update(value: Any) { call.update = value; return query },
        then(onFulfilled: Any, onRejected: Any) {
          if (!started) {
            started = true
            calls.push(call)
            const key = table === "country" && call.columns === "id, country_risk"
              ? "dds-country"
              : table === "assessment_sessions" && call.columns === "evaluation_code"
                ? "parent"
                : table
            const isLabel = labelTables.includes(table)
            if (isLabel) {
              state.activeLabels++
              state.maxLabels = Math.max(state.maxLabels, state.activeLabels)
            }
            promise = (async () => {
              try {
                await wait(key)
                return { data: resultFor(call), error: null }
              } finally {
                call.done = true
                if (isLabel) state.activeLabels--
              }
            })()
          }
          return promise.then(onFulfilled, onRejected)
        },
      }
      return query
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, "user-uploads")
        return {
          async download(path: string) {
            storageCalls.push(`download:${path}`)
            await wait("download")
            const content = files.get(path)
            return content === undefined
              ? { data: null, error: new Error("missing") }
              : { data: new Blob([content]), error: null }
          },
          async createSignedUrl(path: string, expires: number) {
            storageCalls.push(`sign:${path}:${expires}`)
            await wait("sign")
            return { data: { signedUrl: `https://example.test/${path}` } }
          },
        }
      },
    },
  }

  const responses: Record<string, Any[]> = {
    parent: [
      { question_id: EUDR_PREFILL_DERIVED_QUESTION_IDS.PAESE_RACCOLTA, answer_text: "it", answer_json: null },
      { question_id: EUDR_PREFILL_DERIVED_QUESTION_IDS.SPECIE, answer_text: "oak", answer_json: null },
      { question_id: EUDR_DDS_REQUIRED_QUESTION_IDS.CHAIN_COMPLEXITY, answer_text: "non_semplice", answer_json: null },
      { question_id: EUDR_DDS_REQUIRED_QUESTION_IDS.SPEC_PAESE_GRID, answer_text: null, answer_json: [{ paesi_id: "it" }] },
    ],
    child: [
      { question_id: EUDR_DDS_REQUIRED_QUESTION_IDS.CHAIN_COMPLEXITY, answer_text: "semplice", answer_json: null },
    ],
  }

  const component = (name: string) => Object.assign(function Component() { return null }, { displayName: name })
  const mocks: Record<string, Any> = {
    "@infra/supabase/server": { createClient: async () => client },
    "@infra/supabase/admin": {
      createServiceRoleClient: () => {
        if (!state.adminAvailable) throw new Error("unavailable")
        return client
      },
    },
    "@core/rbac/tool-auth": { getToolAccess: async () => ({ role: state.role, userId: state.userId }) },
    "@core/session-context": {
      getSessionContext: async () => state.loggedIn ? { supabase: client } : null,
    },
    "@core/perf-debug": { logRoutePerf: () => undefined },
    "@/lib/eudr-cache": {
      getCachedEudrSessionResponses: async (id: string) => {
        const call: Call = { table: "responses", columns: "", filters: { id }, done: false }
        calls.push(call)
        try {
          await wait("responses")
          return responses[id] ?? []
        } finally {
          call.done = true
        }
      },
    },
    "next/server": { after: (cb: () => Promise<void>) => callbacks.push(cb) },
    "next/navigation": { redirect: (path: string) => { throw new Error(`redirect:${path}`) } },
    "next/link": { __esModule: true, default: component("Link") },
    "lucide-react": { ShieldAlert: component("ShieldAlert"), ArrowLeft: component("ArrowLeft") },
    react: { Suspense: component("Suspense"), cache: (fn: Any) => fn },
    "react/jsx-runtime": {
      jsx: (type: Any, props: Any) => ({ type, props }),
      jsxs: (type: Any, props: Any) => ({ type, props }),
    },
    "@/components/eudr/EudrRisultatoDeferred": {
      EudrRisultatoMitigationDeferred: component("Mitigation"),
      EudrRisultatoPdfDeferred: component("Pdf"),
      EudrRisultatoResolvedShell: component("Resolved"),
    },
    "@/components/eudr/EudrRisultatoDeferredSkeleton": { EudrRisultatoPdfSkeleton: component("Skeleton") },
    "@/components/eudr/EudrRisultatoOutcomeSections": {
      EudrRisultatoOutcomeSections: component("Outcome"),
      toEudrRisultatoOutcomeView: (view: Any) => view,
    },
  }

  const cache = new Map<string, Any>()
  function resolveFile(name: string, from: string): string | null {
    let base: string
    if (name.startsWith("@core/")) base = join(root, "core", name.slice(6))
    else if (name.startsWith("@infra/")) base = join(root, "infra", name.slice(7))
    else if (name.startsWith("@modules/")) base = join(root, "modules", name.slice(9))
    else if (name.startsWith("@/features/eudr-due-diligence/")) {
      base = join(root, "modules/eudr-due-diligence", name.slice("@/features/eudr-due-diligence/".length))
    } else if (name.startsWith("@/")) base = join(root, "src", name.slice(2))
    else if (name.startsWith(".")) base = resolve(dirname(from), name)
    else return null
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.json`, join(base, "index.ts")]) {
      if (existsSync(candidate) && /\.(ts|tsx|json)$/.test(candidate)) return candidate
    }
    throw new Error(`Cannot resolve ${name} from ${from}`)
  }

  function load(file: string): Any {
    if (cache.has(file)) return cache.get(file).exports
    if (file.endsWith(".json")) return JSON.parse(readFileSync(file, "utf8"))
    const relative = file.slice(root.length + 1)
    const source = sources[relative] ?? readFileSync(file, "utf8")
    const cacheKey = `${file}\0${source}`
    let output = compiled.get(cacheKey)
    if (output === undefined) {
      output = ts.transpileModule(source, {
        fileName: file,
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2019,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      }).outputText
    compiled.set(cacheKey, output)
    }
    const mod = { exports: {} as Any }
    cache.set(file, mod)
    const req = (name: string) => {
      if (name in mocks) return mocks[name]
      const target = resolveFile(name, file)
      if (target) return load(target)
      return nativeRequire(name)
    }
    runInNewContext(output, {
      module: mod,
      exports: mod.exports,
      require: req,
      console,
      process,
      Buffer,
      Blob,
      Date,
      setTimeout,
      clearTimeout,
      URL,
    }, { filename: file })
    return mod.exports
  }

  const get = (file: string) => load(join(root, file))
  const deferredParams = (overrides: Record<string, Any> = {}) => ({
    sessionId: "child",
    sessionUserId: "owner",
    answersMap: {
      supplier: "sup",
      ...Object.fromEntries(labelTables.map((table) => [table, "a"])),
    },
    answersJsonMap: {},
    result: baseResult,
    ddLastRun: { ...snapshot },
    ...overrides,
  })

  return {
    state, calls, storageCalls, files, report, client, callbacks, release, labelTables,
    get, deferredParams,
    page: () => get("src/app/EUDR/risultato/page.tsx").default({
      searchParams: Promise.resolve({ session_id: "child" }),
    }),
    deferred: (overrides: Record<string, Any> = {}) =>
      get("modules/eudr/eudr-risultato-deferred-data.ts").loadEudrRisultatoDeferredData(deferredParams(overrides)),
    flush: async () => {
      for (const cb of callbacks.splice(0)) await cb()
    },
  }
}

function findProps(node: Any): Any {
  if (!node || typeof node !== "object") return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findProps(child)
      if (found) return found
    }
    return null
  }
  if (node.props?.getDeferredData) return node.props
  return findProps(node.props?.children) ?? findProps(node.props?.pdf)
}

test("result page starts independent reads together after authorization", async () => {
  const f = createFixture()
  f.state.hold = new Set(["profiles", "parent", "responses", "mitigation_history"])
  const pending = f.page()
  await waitUntil(() => f.calls.length >= 6)
  assert.equal(f.calls[0]?.table, "assessment_sessions")
  assert.equal(f.calls[0].done, true)
  assert.deepEqual(
    f.calls.slice(1).map((c) => c.table === "assessment_sessions" && c.columns === "evaluation_code" ? "parent" : c.table).sort(),
    ["mitigation_history", "parent", "profiles", "responses", "responses"]
  )
  assert.ok(f.calls.slice(1).every((c) => !c.done))
  f.release()
  const props = findProps(await pending)
  assert.equal(props.baseEvaluationCode, 42)
  assert.equal(props.specieName, "Oak - Quercus")
  assert.equal(props.countryName, "Italy")
  assert.equal(props.answersMap[EUDR_DDS_REQUIRED_QUESTION_IDS.CHAIN_COMPLEXITY], "semplice")
  assert.equal(props.result.outcome, "non accettabile")
  assert.equal(props.ddsType, "standard")
})

test("DDS country data loads alongside species and country and is queried once", async () => {
  for (const parent of [true, false]) {
    const f = createFixture()
    if (!parent) {
      f.state.session.parent_session_id = null
      f.state.session.id = "child"
    }
    f.state.session.metadata.dd_last_run.triggers_non_accettabile = false
    f.state.hold = new Set(["profiles", "species"])
    const pending = f.page()
    if (parent) {
      await waitUntil(() =>
        f.calls.some((c) => c.table === "country" && c.columns === "id, country_risk") &&
        f.calls.some((c) => c.table === "species")
      )
    }
    const dds = f.calls.filter((c) => c.table === "country" && c.columns === "id, country_risk")
    if (parent) {
      assert.equal(dds.length, 1)
      assert.ok(f.calls.some((c) => c.table === "species" && !c.done))
    }
    f.release()
    const props = findProps(await pending)
    if (parent) assert.equal(props.ddsType, "semplificata")
    else assert.equal(props.ddsType, "standard")
    assert.equal(
      f.calls.filter((c) => c.table === "country" && c.columns === "id, country_risk").length,
      parent ? 1 : 0
    )
  }
})

test("result page denies unauthorized access before loading private data", async () => {
  for (const scenario of ["standard", "other", "missing", "login", "admin"]) {
    const f = createFixture()
    if (scenario === "standard") f.state.role = "standard"
    if (scenario === "other" || scenario === "admin") f.state.userId = "visitor"
    if (scenario === "admin") f.state.role = "admin"
    if (scenario === "missing") f.state.missingSession = true
    if (scenario === "login") f.state.loggedIn = false
    if (scenario === "login") await assert.rejects(f.page(), /redirect:\/login/)
    else {
      const output = await f.page()
      if (scenario === "admin") assert.ok(findProps(output))
      else assert.equal(findProps(output), null)
    }
    if (scenario !== "admin") {
      assert.deepEqual(
        f.calls.map((c) => c.table),
        scenario === "other" || scenario === "missing" ? ["assessment_sessions"] : []
      )
      assert.equal(f.callbacks.length, 0)
    }
  }
})

test("result page preserves the first error in the original read order", async () => {
  const f = createFixture()
  f.state.failures.set("profiles", new Error("profile failed"))
  f.state.failures.set("responses", new Error("responses failed"))
  await assert.rejects(f.page(), /profile failed/)
  await tick()
})

test("deferred loader overlaps report, mitigation, sections, suppliers and bounded labels", async () => {
  const f = createFixture()
  f.state.hold = new Set(["mitigation_history", "sections", "download"])
  const pending = f.deferred()
  await waitUntil(() =>
    f.calls.some((c) => c.table === "mitigation_history") &&
    f.calls.some((c) => c.table === "sections") &&
    f.storageCalls.length > 0
  )
  assert.ok(f.calls.some((c) => c.table === "mitigation_history" && !c.done))
  assert.ok(f.calls.some((c) => c.table === "sections" && !c.done))
  assert.deepEqual(f.storageCalls, ["download:owner/eudr-due-diligence/child/dd_report.json"])
  assert.equal(f.calls.filter((c) => c.table === "assessment_sessions").length, 0)
  f.release()
  const data = await pending
  assert.equal(data.ddPdfPayload.dd_snapshot_signed_url, "https://example.test/owner/eudr-due-diligence/child/map.png")
  assert.equal(data.mitigationHistory.length, 1)
  assert.equal(data.sectionsForPdf[0].questions[0].answerText, "Supplier name")
  assert.equal(data.sectionsForPdf[0].questions.at(-1).answerText, "labels_5:a")
  assert.equal(f.state.maxLabels, 4)
  assert.equal(data.queryCount, 10)
})

test("deferred loader runs suppliers and label queries concurrently", async () => {
  const f = createFixture()
  f.state.hold = new Set(["suppliers"])
  const pending = f.deferred()
  await waitUntil(() =>
    f.calls.some((c) => c.table === "suppliers") &&
    f.calls.filter((c) => f.labelTables.includes(c.table)).length === 6
  )
  assert.ok(f.calls.some((c) => c.table === "suppliers" && !c.done))
  assert.equal(f.calls.filter((c) => f.labelTables.includes(c.table)).length, 6)
  f.release()
  await pending
})

test("deferred loader checks access to other artifact sessions and preserves fallbacks", async () => {
  const denied = createFixture()
  denied.state.artifactVisible = false
  const other = { ...snapshot, dd_artifact_session_id: "artifact", dd_artifact_user_id: "legacy" }
  const deniedData = await denied.deferred({ ddLastRun: other })
  assert.equal(deniedData.ddPdfPayload, null)
  assert.deepEqual(denied.storageCalls, [])
  assert.equal(denied.calls.filter((c) => c.table === "assessment_sessions").length, 1)

  const fallback = createFixture()
  fallback.state.adminAvailable = false
  const legacyPath = "legacy/eudr-due-diligence/artifact/run-1/dd_report.json"
  fallback.files.set(legacyPath, JSON.stringify(fallback.report))
  const data = await fallback.deferred({ ddLastRun: other })
  assert.deepEqual(fallback.storageCalls, [
    "download:other-owner/eudr-due-diligence/artifact/dd_report.json",
    "download:other-owner/eudr-due-diligence/artifact/run-1/dd_report.json",
    "download:legacy/eudr-due-diligence/artifact/dd_report.json",
    `download:${legacyPath}`,
    "sign:legacy/eudr-due-diligence/artifact/run-1/map.png:3600",
  ])
  assert.ok(data.ddPdfPayload)
})

test("deferred loader handles recovered, missing and invalid reports and read errors", async () => {
  const recovered = createFixture()
  const data = await recovered.deferred({
    ddLastRun: undefined,
    resolveStorage: true,
    baseResult,
    responses: { answersMap: {}, answersJsonMap: {} },
  })
  assert.equal(data.resolvedOutcome.ddLastRunNormalized.run_id, "run-1")
  assert.ok(data.ddPdfPayload)

  const empty = createFixture()
  empty.files.clear()
  empty.state.sections = []
  empty.state.failures.set("mitigation_history", new Error("history failed"))
  const emptyData = await empty.deferred({ ddLastRun: undefined })
  assert.equal(emptyData.ddPdfPayload, null)
  assert.deepEqual(plain(emptyData.sectionsForPdf), [])
  assert.deepEqual(plain(emptyData.mitigationHistory), [])

  const invalid = createFixture()
  invalid.files.set("owner/eudr-due-diligence/child/dd_report.json", "invalid json")
  assert.equal((await invalid.deferred()).ddPdfPayload, null)

  const failed = createFixture()
  failed.state.failures.set("labels_1", new Error("label failed"))
  await assert.rejects(failed.deferred(), /label failed/)
})

test("deferred loader splits large label lookups into chunks", async () => {
  const f = createFixture()
  const ids = Array.from({ length: 1001 }, (_, i) => String(i))
  const data = await f.deferred({ answersMap: { labels_0: ids.join(",") } })
  const chunks = f.calls.filter((c) => c.table === "labels_0").map((c) => c.filters.id.length)
  assert.deepEqual(chunks, [500, 500, 1])
  const question = data.sectionsForPdf[0].questions.find((q: Any) => q.questionText === "labels_0")
  assert.ok(question.answerText.endsWith("labels_0:1000"))
})

test("session synchronization skips unchanged writes and persists changed results", async () => {
  const f = createFixture()
  const sync = f.get("modules/eudr/eudr-risultato-sync.ts")
  const gate = f.get("modules/eudr-due-diligence/aoiRiskGate.ts")
  const result = gate.applyAoiGateToEudrRiskResult(baseResult, snapshot, { mitigated: false })
  const run = async (overrides: Record<string, Any> = {}) => {
    sync.scheduleEudrSessionFinalize({
      supabase: f.client,
      sessionId: "child",
      sessionUserId: "owner",
      sessionStatus: f.state.session.status,
      sessionFinalOutcome: f.state.session.final_outcome,
      metadata: plain(f.state.session.metadata),
      openedAt: f.state.session.created_at,
      result,
      ddsType: "standard",
      displayOutcomeDescription: result.outcomeDescription,
      ddsOutcome: { ddsInputs: { chainComplexity: "semplice", countryCount: 1, countryRiskCodes: ["RB"] } },
      ddLastRunNormalized: { ...snapshot },
      ...overrides,
    })
    await f.flush()
  }
  const writes = () => f.calls.filter((c) => c.update).length

  f.state.session.status = "in_progress"
  f.state.session.final_outcome = null
  await run()
  assert.equal(writes(), 1)
  assert.equal(f.state.session.status, "completed")

  f.state.session.metadata = Object.fromEntries(Object.entries(f.state.session.metadata).reverse())
  f.state.session.metadata.dds_determined_at = "2026-01-01T00:00:00.000Z"
  await run()
  assert.equal(writes(), 1)
  assert.equal(f.state.session.metadata.dds_determined_at, "2026-01-01T00:00:00.000Z")

  await run({ displayOutcomeDescription: "Changed description" })
  assert.equal(writes(), 2)
  assert.equal(f.state.session.metadata.outcome_description, "Changed description")

  f.state.session.final_outcome = "Rischio Trascurabile"
  await run()
  assert.equal(writes(), 3)
  assert.equal(f.state.session.final_outcome, "Rischio Non Trascurabile")

  f.state.session.status = "in_progress"
  await run()
  assert.equal(writes(), 4)
  assert.equal(f.state.session.status, "completed")
})
