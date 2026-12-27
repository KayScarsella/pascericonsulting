import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import ts from "typescript"

// The harness loads server modules with an in-memory Supabase client.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Row = Record<string, Any>

const requireNative = createRequire(path.join(process.cwd(), "package.json"))
const EUDR = "69d3d115-acc1-49f3-8d39-a003df7145be"
const GRID = "03dd3221-ba2f-4c83-9148-8fd06f389b0a"
const CHAIN = "a5b6c7d8-e9f0-4a1b-9c2d-3e4f5a6b7c81"
const FLEGT = "881c4918-ca7f-44ad-9c52-530de70b8add"
const COUNTRY_RISK = "e8f9a0b1-c2d3-4e4f-8a9b-0c1d2e3f4a65"
const AOI = "a01a14e0-0000-4000-8000-000000000014"

type QueryInfo = {
  table: string
  op: string
  filters: Array<[string, unknown]>
  columns?: string
  payload?: Any
}

type Options = {
  anonymous?: boolean
  revoked?: boolean
  role?: string
  noAccess?: boolean
  owner?: string
  profile?: Row
  standalone?: boolean
  sessionType?: string
  toolId?: string
  metadata?: Row | null
  countryRisk?: string
  child?: Row[]
  parent?: Row[]
  aoi?: boolean
  mitigated?: boolean
  fail?: (q: QueryInfo) => "error" | "throw" | undefined
  delay?: number
}

const tick = (ms = 1) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function answer(question_id: string, answer_text: string | null, answer_json: Any = null, file_path: string | null = null): Row {
  return { question_id, answer_text, answer_json, file_path }
}

export function setup(options: Options = {}, sourceOverride?: (file: string) => string | undefined) {
  const events: Array<QueryInfo & { phase: "start" | "end" }> = []
  let authCalls = 0
  const owner = options.owner ?? "u1"
  const withSession = (session_id: string, rows: Row[]) =>
    rows.map((r) => ({ ...r, session_id, user_id: owner, tool_id: EUDR }))

  const defaultParent = [
    answer(GRID, null, [{ specie_id: "sp", paesi_id: "c1" }]),
    answer(CHAIN, "semplice"),
    answer("attachment", null, null, "owner/file.pdf"),
  ]
  const tables: Record<string, Row[]> = {
    profiles: [{ id: "u1", onboarding_completed: true, must_reset_password: false, ...options.profile }],
    tool_access: options.noAccess ? [] : [{
      user_id: "u1", tool_id: EUDR, role: options.role ?? "premium", tools: { is_active: true },
    }],
    assessment_sessions: [
      {
        id: "parent", user_id: owner, tool_id: EUDR, session_type: "verifica",
        parent_session_id: null, metadata: {}, created_at: "2026-01-10T10:00:00.000Z", status: "completed",
      },
      {
        id: "child", user_id: owner, tool_id: options.toolId ?? EUDR,
        session_type: options.sessionType ?? "analisi_finale",
        parent_session_id: options.standalone ? null : "parent",
        metadata: options.metadata === undefined
          ? {
              country: "c1", specie: "sp",
              eudr_prefill_version: 1,
              eudr_prefill_materialized_at: "2026-01-11T10:00:00.000Z",
            }
          : options.metadata,
        created_at: "2026-01-10T10:00:00.000Z", status: "in_progress",
      },
    ],
    user_responses: [
      ...withSession("parent", options.parent ?? defaultParent),
      ...withSession("child", options.child ?? []),
    ],
    country: [
      { id: "c1", country_name: "Italia", conflicts: false, sanction: false, country_risk: options.countryRisk ?? "RB", fao: 30, cpi_25: 56 },
      { id: "c2", country_name: "Brasile", conflicts: true, sanction: false, country_risk: "RA", fao: 60, cpi_25: 35 },
      { id: "c3", country_name: "Indonesia", conflicts: false, sanction: false, country_risk: "RS", fao: 50, cpi_25: 34 },
    ],
    species: [{ id: "sp", common_name: "Rovere" }],
    questions: [{ id: "fao", section_id: "section", text: "FAO Naturally regenerating" }],
    sections: [{ id: "section", tool_id: EUDR }],
    mitigation_history: options.mitigated
      ? [{ session_id: "child", question_id: AOI, new_answer: "mitigato", mitigated_at: "2026-01-12" }]
      : [],
  }

  const client = {
    auth: {
      async getUser() {
        authCalls++
        if (options.anonymous || options.revoked) {
          return { data: { user: null }, error: new Error("invalid session") }
        }
        return { data: { user: { id: "u1" } }, error: null }
      },
      async getClaims() {
        if (options.anonymous) return { data: null, error: null }
        return { data: { claims: { sub: "u1", aud: "authenticated" } }, error: null }
      },
    },
    from(table: string) {
      const info: QueryInfo = { table, op: "select", filters: [] }
      const predicates: Array<(r: Row) => boolean> = []
      let single = false
      const query: Any = {
        select(columns?: string) { info.columns = columns; return query },
        eq(column: string, value: unknown) {
          info.filters.push([column, value])
          predicates.push((r) => r[column] === value)
          return query
        },
        in(column: string, values: unknown[]) {
          info.filters.push([column, values])
          predicates.push((r) => values.includes(r[column]))
          return query
        },
        not(column: string, operator: string, value: unknown) {
          if (operator === "is") predicates.push((r) => (r[column] ?? null) !== value)
          return query
        },
        ilike(column: string, pattern: string) {
          const needle = pattern.replace(/%/g, "").toLowerCase()
          predicates.push((r) => String(r[column] ?? "").toLowerCase().includes(needle))
          return query
        },
        order() { return query },
        limit() { return query },
        single() { single = true; return query },
        maybeSingle() { single = true; return query },
        delete() { info.op = "delete"; return query },
        update(payload: Row) { info.op = "update"; info.payload = payload; return query },
        insert(payload: Row | Row[]) { info.op = "insert"; info.payload = payload; return query },
        upsert(payload: Row | Row[]) { info.op = "upsert"; info.payload = payload; return query },
        then<A, B>(resolve?: ((v: Any) => A | PromiseLike<A>) | null, reject?: ((e: unknown) => B | PromiseLike<B>) | null) {
          const run = async () => {
            events.push({ ...info, phase: "start" })
            await tick(options.delay ?? 1)
            const failure = options.fail?.(info)
            events.push({ ...info, phase: "end" })
            if (failure === "throw") throw new Error(`${table} unavailable`)
            if (failure === "error") return { data: null, error: { message: `${table} failed` } }
            const rows = tables[table] ?? (tables[table] = [])
            const matches = rows.filter((r) => predicates.every((p) => p(r)))
            if (info.op === "delete") {
              tables[table] = rows.filter((r) => !matches.includes(r))
              return { data: null, error: null }
            }
            if (info.op === "update") {
              for (const row of matches) Object.assign(row, structuredClone(info.payload))
              return { data: null, error: null }
            }
            if (info.op === "insert" || info.op === "upsert") {
              const payload = Array.isArray(info.payload) ? info.payload : [info.payload]
              for (const item of payload) {
                const existing = info.op === "upsert"
                  ? rows.find((r) => r.session_id === item.session_id && r.question_id === item.question_id)
                  : undefined
                if (existing) Object.assign(existing, structuredClone(item))
                else rows.push({
                  id: `${table}-${rows.length}`,
                  ...(table === "user_responses" ? { answer_text: null, answer_json: null, file_path: null } : {}),
                  ...structuredClone(item),
                })
              }
              return { data: null, error: null }
            }
            const data = structuredClone(matches)
            if (single) return { data: data[0] ?? null, error: data[0] ? null : null }
            return { data, error: null }
          }
          return run().then(resolve, reject)
        },
      }
      return query
    },
    storage: {
      from() {
        return {
          async remove(paths: string[]) {
            events.push({ table: "storage", op: "remove", filters: [], payload: paths, phase: "start" })
            return { error: null }
          },
          async download() {
            events.push({ table: "storage", op: "download", filters: [], phase: "start" })
            await tick(options.delay ?? 1)
            events.push({ table: "storage", op: "download", filters: [], phase: "end" })
            if (!options.aoi) return { data: null, error: new Error("missing") }
            return {
              data: {
                async text() {
                  return JSON.stringify({
                    dd_last_run: {
                      run_id: "run1",
                      triggers_non_accettabile: true,
                      reasons: ["forest loss"],
                    },
                  })
                },
              },
              error: null,
            }
          },
        }
      },
    },
  }

  const mocks: Record<string, unknown> = {
    react: { cache: <T,>(fn: T) => fn },
    "next/headers": { cookies: async () => ({ getAll: () => [], set() {} }) },
    "next/navigation": { redirect(to: string) { throw new Error(`redirect:${to}`) } },
    "next/cache": { revalidatePath() {}, revalidateTag() {}, updateTag() {}, unstable_cache: <T,>(fn: T) => fn },
    "@supabase/ssr": { createServerClient: () => client },
    "@infra/supabase/server": { createClient: async () => client },
    "@infra/supabase/admin": { createServiceRoleClient: () => client },
    "@/lib/eudr-cache": { touchEudrResponses() {}, touchEudrSearch() {} },
    "@/actions/workflows/timber-valutazione": {},
  }

  function resolveFile(name: string, from: string): string | null {
    let base: string | null = null
    if (name.startsWith("@core/")) base = path.join("core", name.slice(6))
    else if (name.startsWith("@infra/")) base = path.join("infra", name.slice(7))
    else if (name.startsWith("@modules/")) base = path.join("modules", name.slice(9))
    else if (name.startsWith("@/features/eudr-due-diligence/")) {
      base = path.join("modules/eudr-due-diligence", name.slice("@/features/eudr-due-diligence/".length))
    } else if (name.startsWith("@/")) base = path.join("src", name.slice(2))
    else if (name.startsWith(".")) base = path.join(path.dirname(from), name)
    if (base === null) return null
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
      if (fs.existsSync(path.join(process.cwd(), candidate))) return candidate
    }
    throw new Error(`Cannot resolve ${name} from ${from}`)
  }

  const loaded = new Map<string, Any>()
  function load(file: string): Any {
    if (loaded.has(file)) return loaded.get(file)
    const source = sourceOverride?.(file) ?? fs.readFileSync(path.join(process.cwd(), file), "utf8")
    const compiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2017,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText
    const mod = { exports: {} as Any }
    loaded.set(file, mod.exports)
    const req = (name: string) => {
      if (name in mocks) return mocks[name]
      const resolved = resolveFile(name, file)
      if (resolved) return load(resolved)
      return requireNative(name)
    }
    const quietConsole = { ...console, info() {}, log() {}, warn() {}, error() {} }
    new Function("require", "module", "exports", "console", compiled)(req, mod, mod.exports, quietConsole)
    return mod.exports
  }

  return {
    tables,
    events,
    client,
    load,
    authCalls: () => authCalls,
    workflows: load("src/actions/workflows.ts"),
    session: () => tables.assessment_sessions.find((s) => s.id === "child")!,
  }
}

type Harness = ReturnType<typeof setup>

function started(h: Harness, predicate: (q: QueryInfo) => boolean) {
  return h.events.filter((e) => e.phase === "start" && predicate(e))
}

function mutations(h: Harness) {
  return started(h, (e) => e.op !== "select" && e.op !== "download")
}

function normalize(value: unknown) {
  return JSON.parse(JSON.stringify(value, (key, v) =>
    ["completed_at", "dds_determined_at", "updated_at", "eudr_prefill_materialized_at", "step2_saved_at"].includes(key)
      ? "<time>"
      : v
  ))
}

export function snapshot(h: Harness, result: unknown) {
  return normalize({
    result,
    session: h.session(),
    responses: h.tables.user_responses
      .map(({ session_id, question_id, answer_text, answer_json, file_path, user_id }) =>
        ({ session_id, question_id, answer_text, answer_json, file_path, user_id }))
      .sort((a, b) => `${a.session_id}:${a.question_id}`.localeCompare(`${b.session_id}:${b.question_id}`)),
  })
}

export const scenarios: Array<{
  name: string
  options: Options
  outcome: "Rischio Trascurabile" | "Rischio Non Trascurabile"
  dds: "semplificata" | "standard"
  expiry: string | null
}> = [
  {
    name: "missing child answers are prefilled from parent",
    options: {},
    outcome: "Rischio Trascurabile", dds: "semplificata", expiry: "2027-01-10",
  },
  {
    name: "child answers override inherited risk answers while DDS uses parent",
    options: {
      child: [
        answer(COUNTRY_RISK, "RA"),
        answer(CHAIN, "non_semplice"),
        answer(GRID, null, [{ specie_id: "sp", paesi_id: "c2" }]),
      ],
    },
    outcome: "Rischio Non Trascurabile", dds: "standard", expiry: null,
  },
  {
    name: "parent DDS answers take precedence over conflicting child answers",
    options: {
      parent: [
        answer(GRID, null, [{ specie_id: "sp", paesi_id: "c1,c2" }]),
        answer(CHAIN, "non_semplice"),
      ],
      child: [
        answer(GRID, null, [{ specie_id: "sp", paesi_id: "c1" }]),
        answer(CHAIN, "semplice"),
      ],
    },
    outcome: "Rischio Trascurabile", dds: "standard", expiry: "2027-01-10",
  },
  {
    name: "existing expiry is preserved",
    options: { metadata: { country: "c1", expiry_date: "2027-03-01" } },
    outcome: "Rischio Trascurabile", dds: "semplificata", expiry: "2027-03-01",
  },
  {
    name: "standalone session uses its own prefilled answers",
    options: {
      standalone: true,
      child: [
        answer(GRID, null, [{ specie_id: "sp", paesi_id: "c1" }]),
        answer(CHAIN, "semplice"),
      ],
    },
    outcome: "Rischio Trascurabile", dds: "semplificata", expiry: "2027-01-10",
  },
  {
    name: "high country risk",
    options: { countryRisk: "RA" },
    outcome: "Rischio Non Trascurabile", dds: "standard", expiry: null,
  },
  {
    name: "unmitigated AOI gate",
    options: { aoi: true },
    outcome: "Rischio Non Trascurabile", dds: "standard", expiry: null,
  },
  {
    name: "mitigated AOI gate",
    options: { aoi: true, mitigated: true },
    outcome: "Rischio Trascurabile", dds: "semplificata", expiry: "2027-01-10",
  },
  {
    name: "empty child answer is replaced by parent answer",
    options: {
      parent: [answer(COUNTRY_RISK, "RA"), answer("other", "value"), answer("b0c1d2e3-f4a5-4b6c-8d7e-9f0a1b2c3d09", "4")],
      child: [answer("b0c1d2e3-f4a5-4b6c-8d7e-9f0a1b2c3d09", "")],
      metadata: null,
    },
    outcome: "Rischio Non Trascurabile", dds: "standard", expiry: null,
  },
  {
    name: "non-final session skips prefill",
    options: { sessionType: "verifica" },
    outcome: "Rischio Trascurabile", dds: "semplificata", expiry: "2027-01-10",
  },
]

for (const scenario of scenarios) {
  test(`final assessment: ${scenario.name}`, async () => {
    const h = setup(scenario.options)
    const result = await h.workflows.finalizeEudrAnalisi("child")
    assert.deepEqual(result, { redirectUrl: "/EUDR/risultato?session_id=child" })
    const session = h.session()
    assert.equal(session.status, "completed")
    assert.equal(session.final_outcome, scenario.outcome)
    assert.equal(session.metadata.dds_type, scenario.dds)
    assert.equal(session.metadata.expiry_date ?? null, scenario.expiry)
    assert.equal(h.authCalls(), 1)
  })
}

test("combined action verifies the user once and deletes, saves, then finalizes", async () => {
  const h = setup({
    role: "admin",
    owner: "u2",
    child: [answer("hidden", "4", null, "u2/hidden.pdf")],
  })
  const result = await h.workflows.saveAndFinalizeEudrAnalisi("child", {
    idsToDelete: ["hidden"],
    responses: [{ questionId: COUNTRY_RISK, value: "RA", inputType: "text" }],
  })
  assert.deepEqual(result, { redirectUrl: "/EUDR/risultato?session_id=child" })
  assert.equal(h.authCalls(), 1)
  const writes = mutations(h)
  assert.deepEqual(writes.slice(0, 3).map((w) => `${w.op}:${w.table}`), [
    "remove:storage", "delete:user_responses", "upsert:user_responses",
  ])
  assert.equal(writes.at(-1)?.table, "assessment_sessions")
  assert.equal(h.session().status, "completed")
  assert.equal(h.session().final_outcome, "Rischio Non Trascurabile")
  assert.equal(h.tables.user_responses.some((r) => r.session_id === "child" && r.question_id === "hidden"), false)
  const saved = h.tables.user_responses.find((r) => r.session_id === "child" && r.question_id === COUNTRY_RISK)
  assert.equal(saved?.user_id, "u2")
  assert.equal(saved?.answer_text, "RA")
})

const denied: Array<[string, Options]> = [
  ["anonymous", { anonymous: true }],
  ["revoked session", { revoked: true }],
  ["standard user", { role: "standard" }],
  ["no tool access", { noAccess: true }],
  ["another owner", { owner: "u2" }],
  ["password reset required", { profile: { must_reset_password: true } }],
  ["onboarding incomplete", { profile: { onboarding_completed: false } }],
  ["different tool", { toolId: "timber" }],
]

for (const [name, options] of denied) {
  test(`combined action rejects ${name} before writing`, async () => {
    const h = setup({ ...options, child: [answer("hidden", "1", null, "file.pdf")] })
    const before = structuredClone(h.tables)
    const result = await h.workflows.saveAndFinalizeEudrAnalisi("child", {
      idsToDelete: ["hidden"],
      responses: [{ questionId: COUNTRY_RISK, value: "RB", inputType: "text" }],
    })
    assert.ok(result.error)
    assert.deepEqual(mutations(h), [])
    assert.deepEqual(h.tables, before)
    const direct = await h.workflows.finalizeEudrAnalisi("child")
    assert.ok(direct.error)
    assert.deepEqual(mutations(h), [])
  })
}

test("failed save stops finalization", async () => {
  const h = setup({ fail: (q) => q.table === "user_responses" && q.op === "upsert" ? "error" : undefined })
  const result = await h.workflows.saveAndFinalizeEudrAnalisi("child", {
    idsToDelete: [],
    responses: [{ questionId: COUNTRY_RISK, value: "RA", inputType: "text" }],
  })
  assert.deepEqual(result, { error: "user_responses failed" })
  assert.equal(h.session().status, "in_progress")
  assert.equal(started(h, (q) => q.table === "assessment_sessions" && q.op === "update").length, 0)
})

test("failed deletion stops saving and finalization", async () => {
  const h = setup({ fail: (q) => q.table === "user_responses" && q.op === "delete" ? "error" : undefined })
  const result = await h.workflows.saveAndFinalizeEudrAnalisi("child", {
    idsToDelete: ["hidden"],
    responses: [{ questionId: COUNTRY_RISK, value: "RA", inputType: "text" }],
  })
  assert.deepEqual(result, { error: "user_responses failed" })
  assert.equal(h.session().status, "in_progress")
  assert.equal(started(h, (q) => q.op === "upsert").length, 0)
})

test("failed prefill write does not complete the session", async () => {
  const h = setup({
    aoi: true,
    fail: (q) => {
      if (q.table === "user_responses" && q.op === "upsert") return "error"
      if (q.table === "mitigation_history") return "throw"
      return undefined
    },
  })
  const result = await h.workflows.finalizeEudrAnalisi("child")
  assert.deepEqual(result, { error: "Errore durante la conclusione dell'analisi finale EUDR" })
  assert.equal(h.session().status, "in_progress")
  await tick(5)
})

test("finalization reads the session once and starts independent reads with prefill", async () => {
  const h = setup({ aoi: true, delay: 5 })
  await h.workflows.finalizeEudrAnalisi("child")
  assert.equal(started(h, (q) => q.table === "assessment_sessions" && q.op === "select").length, 1)
  assert.equal(started(h, (q) => q.table === "user_responses" && q.op === "select").length, 2)

  const index = (phase: "start" | "end", predicate: (q: QueryInfo) => boolean) =>
    h.events.findIndex((e) => e.phase === phase && predicate(e))
  const childReadEnd = index("end", (q) => q.table === "user_responses" && q.op === "select")
  assert.ok(index("start", (q) => q.table === "mitigation_history") < childReadEnd)
  assert.ok(index("start", (q) => q.table === "storage" && q.op === "download") < childReadEnd)
})

test("prefill updates metadata only when responses or prefill version change", async () => {
  const h = setup()
  const prefill = h.load("src/actions/workflows/eudr-prefill.ts")
  const run = () => prefill.materializeEudrFinalPrefillForSession(
    h.client, "u1", "child", "finalize", { force: true, returnResponses: true }
  )
  const metadataWrites = () => started(h, (q) => q.table === "assessment_sessions" && q.op === "update").length

  const first = await run()
  assert.ok(first.rowsWritten > 0)
  assert.equal(metadataWrites(), 1)

  const second = await run()
  assert.equal(second.rowsWritten, 0)
  assert.equal(metadataWrites(), 1)
  assert.equal(second.childResponses.length, first.childResponses.length)

  h.session().metadata.eudr_prefill_version = 0
  await run()
  assert.equal(metadataWrites(), 2)
  assert.equal(h.session().metadata.eudr_prefill_version, 1)

  h.tables.user_responses = h.tables.user_responses.filter(
    (r) => !(r.session_id === "child" && r.question_id === COUNTRY_RISK)
  )
  const third = await run()
  assert.equal(third.rowsWritten, 1)
  assert.equal(metadataWrites(), 3)
  assert.equal(third.childResponses.find((r: Row) => r.question_id === COUNTRY_RISK).answer_text, "RB")
})

test("failed prefill reads fall back to reloading responses", async () => {
  const failed = new Set<string>()
  const h = setup({
    fail: (q) => {
      if (q.table !== "user_responses" || q.op !== "select") return undefined
      const session = q.filters.find(([c]) => c === "session_id")?.[1] as string
      if (!failed.has(session)) {
        failed.add(session)
        return "error"
      }
      return undefined
    },
  })
  const result = await h.workflows.finalizeEudrAnalisi("child")
  assert.deepEqual(result, { redirectUrl: "/EUDR/risultato?session_id=child" })
  assert.equal(h.session().metadata.dds_type, "semplificata")
  assert.equal(started(h, (q) => q.table === "user_responses" && q.op === "select").length, 4)
})

test("evaluation runs FLEGT check and child-session read together", async () => {
  const h = setup({
    delay: 5,
    parent: [
      answer(GRID, null, [{ specie_id: "sp", paesi_id: "c3" }]),
      answer(FLEGT, "si"),
    ],
  })
  const evaluation = h.load("src/actions/workflows/eudr-valutazione.ts")
  const result = await evaluation.processEudrValutazione("parent")
  assert.equal(result.error, undefined)
  const flegtStart = h.events.findIndex((e) => e.phase === "start" && e.table === "country")
  const flegtEnd = h.events.findIndex((e) => e.phase === "end" && e.table === "country")
  const childrenStart = h.events.findIndex((e) =>
    e.phase === "start" && e.table === "assessment_sessions" &&
    e.filters.some(([c, v]) => c === "parent_session_id" && v === "parent")
  )
  assert.ok(flegtStart >= 0 && childrenStart >= 0)
  assert.ok(childrenStart < flegtEnd)
})

test("evaluation preserves FLEGT error precedence", async () => {
  const h = setup({
    parent: [
      answer(GRID, null, [{ specie_id: "sp", paesi_id: "c2" }]),
      answer(FLEGT, "si"),
    ],
    fail: (q) =>
      q.table === "assessment_sessions" && q.filters.some(([c]) => c === "parent_session_id")
        ? "throw"
        : undefined,
  })
  const evaluation = h.load("src/actions/workflows/eudr-valutazione.ts")
  const result = await evaluation.processEudrValutazione("parent")
  assert.match(result.error, /^FLEGT attivo/)
  assert.deepEqual(mutations(h), [])
})
