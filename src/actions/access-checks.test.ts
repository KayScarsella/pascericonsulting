import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import * as supabaseJs from "@supabase/supabase-js"

type Row = Record<string, unknown>
// The harness loads several unrelated modules through the same mock registry.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loaded = Record<string, any>

const EUDR = "69d3d115-acc1-49f3-8d39-a003df7145be"
const TIMBER = "timber"
const tick = (ms = 2) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Options = {
  cached?: boolean
  anonymous?: boolean
  claimsError?: boolean
  fallbackUser?: boolean
  revoked?: boolean
  authErrorWithUser?: boolean
  role?: string
  timberRole?: string | null
  noAccess?: boolean
  accessError?: boolean
  profile?: Row | null
  owner?: string
  profileDelay?: number
  accessDelay?: number
  profileThrow?: boolean
  accessThrow?: boolean
  accessSyncThrow?: boolean
  twoTools?: boolean
}

function setup(options: Options = {}) {
  const events: string[] = []
  const tables: Record<string, Row[]> = {
    profiles: options.profile === null ? [] : [{
      id: "u1",
      full_name: "Test",
      onboarding_completed: true,
      must_reset_password: false,
      ...options.profile,
    }],
    tool_access: [
      ...(options.noAccess ? [] : [{
        user_id: "u1",
        tool_id: EUDR,
        role: options.role ?? "premium",
        tools: { is_active: true },
      }]),
      ...(options.timberRole ? [{
        user_id: "u1",
        tool_id: TIMBER,
        role: options.timberRole,
        tools: { is_active: true },
      }] : []),
    ],
    assessment_sessions: [
      { id: "s1", user_id: options.owner ?? "u1", tool_id: EUDR, parent_session_id: null, metadata: {} },
      ...(options.twoTools ? [
        { id: "s2", user_id: "u2", tool_id: TIMBER, parent_session_id: null, metadata: {} },
      ] : []),
    ],
    user_responses: [],
    mitigation_history: [],
  }

  const client = {
    auth: {
      async getClaims() {
        events.push("auth:getClaims")
        if (options.claimsError) return { data: null, error: new Error("claims failed") }
        if (options.anonymous) return { data: null, error: null }
        return {
          data: { claims: { sub: "u1", aud: "authenticated", email: "test@example.com" } },
          error: null,
        }
      },
      async getUser() {
        events.push("auth:getUser")
        if (options.authErrorWithUser) {
          return { data: { user: { id: "u1" } }, error: new Error("auth failed") }
        }
        if (options.anonymous || options.revoked) {
          return { data: { user: null }, error: new Error("no user") }
        }
        if (options.claimsError && !options.fallbackUser) {
          return { data: { user: null }, error: new Error("no user") }
        }
        return { data: { user: { id: "u1" } }, error: null }
      },
    },
    from(table: string) {
      if (table === "tool_access" && options.accessSyncThrow) {
        throw new Error("access query failed")
      }
      let operation = "select"
      let single = false
      const filters: Array<[string, unknown]> = []
      const query = {
        select() { return query },
        eq(column: string, value: unknown) {
          filters.push([column, [value]])
          return query
        },
        in(column: string, values: unknown[]) {
          filters.push([column, values])
          return query
        },
        not() { return query },
        single() { single = true; return query },
        maybeSingle() { single = true; return query },
        delete() { operation = "delete"; return query },
        update() { operation = "update"; return query },
        insert() { operation = "insert"; return query },
        then<A, B>(
          resolve?: ((value: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null,
          reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
        ) {
          const run = async () => {
            events.push(`start:${operation}:${table}`)
            await tick(table === "profiles" ? options.profileDelay ?? 2 : table === "tool_access" ? options.accessDelay ?? 2 : 1)
            events.push(`end:${operation}:${table}`)
            if (table === "profiles" && options.profileThrow) throw new Error("profile query failed")
            if (table === "tool_access" && options.accessThrow) throw new Error("access query failed")
            if (table === "tool_access" && options.accessError) {
              return { data: null, error: new Error("access error") }
            }
            const rows = (tables[table] ?? []).filter((row) =>
              filters.every(([column, values]) => (values as unknown[]).includes(row[column]))
            )
            if (operation === "delete") {
              tables[table] = (tables[table] ?? []).filter((row) => !rows.includes(row))
              return { data: null, error: null }
            }
            if (table === "user_responses" && operation === "select" && filters.some(([c]) => c === "question_id")) {
              throw new Error("evaluation authorized")
            }
            if (single) {
              return rows[0]
                ? { data: rows[0], error: null }
                : { data: null, error: null }
            }
            return { data: rows, error: null }
          }
          return run().then(resolve, reject)
        },
      }
      return query
    },
    storage: {
      from() {
        return { async remove() { events.push("storage:remove"); return { error: null } } }
      },
    },
  }

  function cache<A extends unknown[], R>(fn: (...args: A) => R) {
    if (!options.cached) return fn
    const values = new Map<string, R>()
    const objects = new WeakMap<object, R>()
    return (...args: A): R => {
      const key = args[0]
      if (key !== null && typeof key === "object") {
        if (!objects.has(key)) objects.set(key, fn(...args))
        return objects.get(key) as R
      }
      const serialized = JSON.stringify(args)
      if (!values.has(serialized)) values.set(serialized, fn(...args))
      return values.get(serialized) as R
    }
  }

  const cleanup: string[] = []
  const mocks: Record<string, unknown> = {
    react: { cache },
    "@supabase/supabase-js": supabaseJs,
    "next/headers": { cookies: async () => ({ getAll: () => [], set() {} }) },
    "next/navigation": {
      redirect(to: string) { throw new Error(`redirect:${to}`) },
    },
    "next/cache": { revalidatePath() { events.push("revalidate") } },
    "@supabase/ssr": { createServerClient: () => client },
    "@infra/supabase/server": { createClient: async () => client },
    "@infra/supabase/admin": { createServiceRoleClient: () => client },
    "@core/constants": { EUDR_TOOL_ID: EUDR, TIMBER_TOOL_ID: TIMBER },
    "@/lib/eudr-cache": { touchEudrResponses() {}, touchEudrSearch() {} },
    "@/lib/eudr-question-ids": {
      EUDR_Q_FLEGT: "flegt",
      EUDR_SPEC_PAESE_GRID_QUESTION_ID: "grid",
      isYesLikeAnswer: () => false,
    },
    "@/actions/workflows/shared": {},
    "@/actions/workflows/eudr-prefill": {},
    "@/features/eudr-due-diligence/storage/cleanupSessionRuns": {
      async removePreviousDueDiligenceRuns(_storage: unknown, userId: string, sessionId: string) {
        cleanup.push(`${userId}:${sessionId}`)
      },
    },
  }

  const files: Record<string, string> = {
    "@core/session-context": "core/session-context.ts",
    "@core/rbac/tool-auth": "core/rbac/tool-auth.ts",
    "@core/action-result": "core/action-result.ts",
    "@infra/supabase/timeout-fetch": "infra/supabase/timeout-fetch.ts",
    "@/actions/questions": "src/actions/questions.ts",
    "@/actions/workflows/session-access": "src/actions/workflows/session-access.ts",
    "@core/perf-debug": "core/perf-debug.ts",
  }

  const ddMocks: Record<string, unknown> = {
    crypto: { randomUUID: () => "uuid" },
    "@/features/eudr-due-diligence/server/earthengine/initialize": {
      isEarthEngineConfigured: () => true,
    },
    "@/features/eudr-due-diligence/server/earthengine/normalizeAoi": {
      normalizeAoiInput: () => ({ geometries: [{ type: "Polygon" }] }),
    },
    "@/features/eudr-due-diligence/aoiAnalysisPreflight": {
      aoiPreflightRejectMessage: () => null,
      aoiScalePreflightWarning: () => null,
    },
    "@/features/eudr-due-diligence/polygonOverlap": {
      aoiHasOverlappingPolygons: () => false,
    },
    "@/features/eudr-due-diligence/constants/aoi-upload": {
      AOI_UPLOAD_MAX_BYTES: 1000,
      AOI_UPLOAD_MAX_MB: 1,
    },
    "@/features/eudr-due-diligence/storage/paths": {
      aoiGeoJsonSessionPath() { throw new Error("due diligence authorized") },
    },
  }

  const loaded = new Map<string, Loaded>()
  function load(file: string): Loaded {
    const existing = loaded.get(file)
    if (existing) return existing
    const source = fs.readFileSync(path.join(process.cwd(), file), "utf8")
    const compiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2017,
        esModuleInterop: true,
      },
    }).outputText
    const mod = { exports: {} as Loaded }
    loaded.set(file, mod.exports)
    const requireMock = (name: string) => {
      if (name in mocks) return mocks[name]
      if (name in files) return load(files[name])
      if (file === "src/actions/eudr-due-diligence.ts") {
        return ddMocks[name] ?? {}
      }
      throw new Error(`Unexpected import ${name} in ${file}`)
    }
    new Function("require", "module", "exports", compiled)(requireMock, mod, mod.exports)
    return mod.exports
  }

  return {
    events,
    tables,
    cleanup,
    client,
    context: load("core/session-context.ts"),
    auth: load("core/rbac/tool-auth.ts"),
    questions: load("src/actions/questions.ts"),
    evaluation: load("src/actions/workflows/eudr-valutazione.ts"),
    deletion: load("src/actions/actions.ts"),
    diligence: load("src/actions/eudr-due-diligence.ts"),
  }
}

type Harness = ReturnType<typeof setup>
const count = (h: Harness, event: string) => h.events.filter((e) => e === event).length

function assertNoMutations(h: Harness) {
  assert.deepEqual(h.cleanup, [])
  assert.equal(
    h.events.some((e) => /start:(delete|update|insert):/.test(e) || e === "storage:remove" || e === "revalidate"),
    false,
  )
}

for (const cached of [true, false]) {
  test(`profile and tool permissions are read in parallel (request cache: ${cached})`, async () => {
    const h = setup({ cached, profileDelay: 10, accessDelay: 10 })
    const result = await h.auth.getToolAccess(EUDR)
    assert.deepEqual(result, { role: "premium", userId: "u1", isToolActive: true })
    assert.ok(h.events.indexOf("auth:getClaims") < h.events.indexOf("start:select:profiles"))
    assert.ok(h.events.indexOf("auth:getClaims") < h.events.indexOf("start:select:tool_access"))
    assert.ok(h.events.indexOf("start:select:profiles") < h.events.indexOf("end:select:tool_access"))
    assert.ok(h.events.indexOf("start:select:tool_access") < h.events.indexOf("end:select:profiles"))
    assert.equal(count(h, "auth:getClaims"), 1)
    assert.equal(count(h, "auth:getUser"), 0)
    assert.equal(count(h, "start:select:profiles"), 1)
    assert.equal(count(h, "start:select:tool_access"), 1)
  })

  test(`actions verify the user once with Supabase Auth (request cache: ${cached})`, async () => {
    for (const role of ["premium", "admin"]) {
      const owner = role === "admin" ? "u2" : "u1"

      const evaluation = setup({ cached, role, owner })
      assert.deepEqual(await evaluation.evaluation.processEudrValutazione("s1"), {
        error: "evaluation authorized",
      })
      assert.equal(count(evaluation, "auth:getUser"), 1)
      assert.equal(count(evaluation, "auth:getClaims"), 0)
      assertParallelAccessReads(evaluation)
      assert.equal(count(evaluation, "start:select:profiles"), 1)

      const diligence = setup({ cached, role, owner })
      assert.deepEqual(await diligence.diligence.runDueDiligenceAoiAnalysis("s1", {}, "2024"), {
        runId: "uuid",
        error: "due diligence authorized",
      })
      assert.deepEqual(
        diligence.cleanup,
        owner === "u1" ? ["u1:s1"] : ["u2:s1", "u1:s1"],
      )
      assert.equal(count(diligence, "auth:getUser"), 1)
      assert.equal(count(diligence, "auth:getClaims"), 0)
      assertParallelAccessReads(diligence)

      const deletion = setup({ cached, role, owner })
      assert.deepEqual(await deletion.deletion.deleteRecords(["s1"]), { success: true })
      assert.deepEqual(deletion.tables.assessment_sessions, [])
      assert.equal(count(deletion, "auth:getUser"), 1)
      assert.equal(count(deletion, "auth:getClaims"), 0)
      assertParallelAccessReads(deletion)
    }
  })
}

function assertParallelAccessReads(h: Harness) {
  const verified = h.events.indexOf("auth:getUser")
  assert.ok(verified >= 0)
  assert.ok(verified < h.events.indexOf("start:select:profiles"))
  assert.ok(verified < h.events.indexOf("start:select:tool_access"))
  assert.ok(h.events.indexOf("start:select:profiles") < h.events.indexOf("end:select:tool_access"))
  assert.ok(h.events.indexOf("start:select:tool_access") < h.events.indexOf("end:select:profiles"))
}

test("password reset takes precedence over onboarding and tool permission errors", async () => {
  for (const extra of [
    {},
    { accessError: true },
    { accessThrow: true },
    { accessSyncThrow: true },
  ]) {
    const h = setup({
      ...extra,
      profile: { must_reset_password: true, onboarding_completed: false },
      accessDelay: 0,
    })
    assert.deepEqual(await h.auth.assertToolAccess(EUDR), {
      ok: false,
      error: "Devi reimpostare la password",
    })
    await assert.rejects(h.auth.getToolAccess(EUDR), /redirect:\/auth\/reset-password/)
    await tick(5)
  }
})

test("onboarding and missing permissions keep their denial behavior", async () => {
  const missingProfile = setup({ profile: null, accessThrow: true, accessDelay: 0 })
  await assert.rejects(missingProfile.auth.getToolAccess(EUDR), /redirect:\/onboarding/)

  const onboarding = setup({ profile: { onboarding_completed: false }, noAccess: true })
  assert.deepEqual(await onboarding.auth.assertToolAccess(EUDR), {
    ok: false,
    error: "Completa l'onboarding per continuare",
  })

  for (const options of [{ noAccess: true }, { accessError: true }]) {
    const h = setup(options)
    assert.deepEqual(await h.auth.assertToolAccess(EUDR), {
      ok: false,
      error: "Accesso non autorizzato a questo tool",
    })
    await assert.rejects(h.auth.getToolAccess(EUDR), /redirect:\/landingPage/)
  }

  const standard = setup({ role: "standard" })
  assert.deepEqual(await standard.auth.assertToolAdmin(EUDR), {
    ok: false,
    error: "Non autorizzato: servono permessi admin",
  })
  await tick(5)
})

test("query exceptions preserve the original error precedence", async () => {
  const both = setup({ profileThrow: true, accessThrow: true, profileDelay: 10, accessDelay: 0 })
  await assert.rejects(both.auth.assertToolAccess(EUDR), /profile query failed/)

  const access = setup({ accessThrow: true })
  await assert.rejects(access.auth.assertToolAccess(EUDR), /access query failed/)

  const sync = setup({ accessSyncThrow: true })
  await assert.rejects(sync.auth.assertToolAccess(EUDR), /access query failed/)
})

test("shared session context reuses profiles and isolates separate requests", async () => {
  const first = setup({ cached: true })
  const context = await first.context.getSessionContext()
  assert.equal(context.user.id, "u1")
  await first.auth.getToolAccess(EUDR)
  assert.equal(await first.context.getSessionContext(), context)
  assert.equal(count(first, "start:select:profiles"), 1)

  const second = setup({ cached: true, anonymous: true })
  assert.equal(await second.context.getSessionContext(), null)
  await assert.rejects(second.auth.getToolAccess(EUDR), /redirect:\/login/)
  assert.equal(count(second, "start:select:profiles"), 0)
  assert.equal(count(second, "start:select:tool_access"), 0)

  const fallback = setup({ claimsError: true, fallbackUser: true })
  assert.equal((await fallback.auth.getToolAccess(EUDR)).userId, "u1")
  assert.equal(count(fallback, "auth:getUser"), 1)
})

test("all changed actions deny unauthenticated, restricted, and non-owner users", async () => {
  const cases: Array<{ options: Options; sessionError: string; deletionError: string }> = [
    {
      options: { anonymous: true },
      sessionError: "Non autenticato",
      deletionError: "Non autenticato",
    },
    {
      options: { claimsError: true },
      sessionError: "Non autenticato",
      deletionError: "Non autenticato",
    },
    {
      options: { revoked: true, role: "admin" },
      sessionError: "Non autenticato",
      deletionError: "Non autenticato",
    },
    {
      options: { authErrorWithUser: true, role: "admin" },
      sessionError: "Non autenticato",
      deletionError: "Non autenticato",
    },
    {
      options: { role: "admin", profile: { must_reset_password: true } },
      sessionError: "Accesso negato: Utente non autorizzato",
      deletionError: "redirect:/auth/reset-password",
    },
    {
      options: { role: "admin", profile: { onboarding_completed: false } },
      sessionError: "Accesso negato: Utente non autorizzato",
      deletionError: "redirect:/onboarding",
    },
    {
      options: { noAccess: true },
      sessionError: "Accesso negato: Utente non autorizzato",
      deletionError: "redirect:/landingPage",
    },
    {
      options: { owner: "u2", role: "premium" },
      sessionError: "Accesso negato: Non hai i permessi per modificare questa sessione",
      deletionError: "Non autorizzato a eliminare una o più analisi o verifiche.",
    },
  ]

  for (const { options, sessionError, deletionError } of cases) {
    const h = setup(options)
    await assert.rejects(h.questions.validateSessionAccess(h.client, EUDR, "s1"), {
      message: sessionError,
    })
    assert.deepEqual(await h.evaluation.processEudrValutazione("s1"), { error: sessionError })
    assert.deepEqual(await h.diligence.runDueDiligenceAoiAnalysis("s1", {}, "2024"), {
      error: sessionError,
    })
    assert.deepEqual(await h.deletion.deleteRecords(["s1"]), {
      success: false,
      error: deletionError,
    })
    assertNoMutations(h)
    if (options.anonymous || options.claimsError || options.revoked || options.authErrorWithUser) {
      assert.equal(count(h, "start:select:assessment_sessions"), 0)
    }
  }

  const standard = setup({ role: "standard" })
  await assert.rejects(standard.questions.validateSessionAccess(standard.client, EUDR, "s1"), {
    message: "Accesso negato: Questa funzionalità richiede un piano Premium",
  })
  assert.deepEqual(await standard.deletion.deleteRecords(["s1"]), { success: true })

  const missing = setup()
  await assert.rejects(missing.questions.validateSessionAccess(missing.client, EUDR, "missing"), {
    message: "Sessione non trovata o non valida",
  })
  await assert.rejects(missing.questions.validateSessionAccess(missing.client, TIMBER, "s1"))
})

test("deletion checks admin permissions separately for each tool", async () => {
  const denied = setup({ role: "admin", timberRole: "premium", twoTools: true })
  assert.deepEqual(await denied.deletion.deleteRecords(["s1", "s2"]), {
    success: false,
    error: "Non autorizzato a eliminare una o più analisi o verifiche.",
  })
  assertNoMutations(denied)

  const allowed = setup({ role: "admin", timberRole: "admin", twoTools: true })
  assert.deepEqual(await allowed.deletion.deleteRecords(["s1", "s2"]), { success: true })
  assert.equal(count(allowed, "auth:getUser"), 1)
  assert.equal(count(allowed, "auth:getClaims"), 0)
  assert.equal(count(allowed, "start:select:profiles"), 1)

  const empty = setup({ anonymous: true })
  assert.deepEqual(await empty.deletion.deleteRecords([]), { success: true })
  assert.deepEqual(empty.events, [])
})

test("each action rechecks Supabase Auth after a cached page access check", async () => {
  const options: Options = { cached: true, role: "admin" }
  const h = setup(options)
  await h.auth.getToolAccess(EUDR)
  assert.equal(count(h, "auth:getClaims"), 1)

  await h.questions.validateSessionAccess(h.client, EUDR, "s1")
  await h.questions.validateSessionAccess(h.client, EUDR, "s1")
  assert.equal(count(h, "auth:getUser"), 2)

  options.revoked = true
  assert.deepEqual(await h.deletion.deleteRecords(["s1"]), {
    success: false,
    error: "Non autenticato",
  })
  assert.equal(count(h, "auth:getUser"), 3)
  assert.equal(h.tables.assessment_sessions.length, 1)
  assertNoMutations(h)
})
