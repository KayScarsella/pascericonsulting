import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import * as supabaseJs from "@supabase/supabase-js"

type Row = Record<string, unknown>
type Session = { id: string; user_id: string; tool_id: string; parent_session_id: string | null }
type Event = { name: string; phase: "start" | "end"; detail?: unknown }
type Result = { data: Row[] | null; error: unknown }

const tick = (ms = 2) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function session(id: string, parent: string | null = null, user = "u1", tool = "eudr"): Session {
  return { id, user_id: user, tool_id: tool, parent_session_id: parent }
}

function setup(sessions: Session[], options?: {
  anonymous?: boolean
  revoked?: boolean
  adminTools?: string[]
  serviceRoleUnavailable?: boolean
  failCleanup?: string
  failDelete?: string
  fetchError?: boolean
  duplicateOwners?: boolean
}) {
  const events: Event[] = []
  const tables: Record<string, Row[]> = {
    assessment_sessions: sessions.map((s) => ({ ...s })),
    user_responses: sessions.map((s) => ({ session_id: s.id, file_path: `${s.id}/response.pdf` })),
    mitigation_history: sessions.map((s) => ({ session_id: s.id, file_path: `${s.id}/mitigation.pdf` })),
  }
  let activeCleanup = 0
  let maxCleanup = 0
  let requested: string[] = []

  async function run<T>(name: string, detail: unknown, fn: () => T, delay = 2): Promise<T> {
    events.push({ name, phase: "start", detail })
    await tick(delay)
    try {
      return fn()
    } finally {
      events.push({ name, phase: "end", detail })
    }
  }

  function client() {
    return {
      auth: {
        async getUser() {
          return run("auth", null, () => ({
            data: { user: options?.anonymous || options?.revoked ? null : { id: "u1" } },
            error: options?.revoked ? new Error("Session revoked") : null,
          }))
        },
        async getClaims() {
          throw new Error("Deletion must verify the user with getUser()")
        },
      },
      from(table: string) {
        let operation: "select" | "delete" = "select"
        let columns = ""
        let byParent = false
        let selectedIds: string[] = []
        const filters: Array<(row: Row) => boolean> = []
        const query = {
          select(value: string) {
            columns = value
            return query
          },
          delete() {
            operation = "delete"
            return query
          },
          in(column: string, values: string[]) {
            selectedIds = [...values]
            byParent = column === "parent_session_id"
            filters.push((row) => values.includes(String(row[column])))
            return query
          },
          not(column: string) {
            filters.push((row) => row[column] != null)
            return query
          },
          then<A, B>(
            resolve?: ((value: Result) => A | PromiseLike<A>) | null,
            reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
          ) {
            let name = `${operation}:${table}`
            if (table === "assessment_sessions" && operation === "select") {
              if (byParent) name = columns === "id" ? "read:children" : "read:parent-children"
              else if (columns === "id, user_id") name = "read:owners"
              else name = "read:sessions"
            }
            if (operation === "delete") {
              name = selectedIds.some((id) => requested.includes(id)) ? "delete:requested" : "delete:children"
            }
            return run(name, selectedIds, (): Result => {
              const rows = tables[table].filter((row) => filters.every((filter) => filter(row)))
              if (operation === "delete") {
                if (options?.failDelete === name) return { data: null, error: new Error(`${name} failed`) }
                tables[table] = tables[table].filter((row) => !rows.includes(row))
                return { data: null, error: null }
              }
              if (name === "read:sessions" && options?.fetchError) {
                return { data: null, error: new Error("fetch failed") }
              }
              const fields = columns.split(",").map((f) => f.trim())
              const data = rows.map((row) => Object.fromEntries(fields.map((field) => [field, row[field]])))
              if (name === "read:owners" && options?.duplicateOwners && data.length) data.push({ ...data[0] })
              return { data, error: null }
            }).then(resolve, reject)
          },
        }
        return query
      },
      storage: {
        from(bucket: string) {
          assert.equal(bucket, "user-uploads")
          return {
            remove(paths: string[]) {
              return run("remove:attachments", paths, () => ({ data: [], error: null }))
            },
          }
        },
      },
    }
  }

  const userClient = client()
  const serviceClient = client()
  const modules: Record<string, unknown> = {
    "@supabase/ssr": {
      createServerClient(_url: string, _key: string, config: { global?: { fetch?: unknown } }) {
        assert.equal(
          config.global?.fetch,
          (modules["@infra/supabase/timeout-fetch"] as typeof import("@infra/supabase/timeout-fetch")).supabaseFetch,
        )
        return userClient
      },
    },
    "@supabase/supabase-js": supabaseJs,
    react: { cache: <T,>(fn: T) => fn },
    "next/headers": { cookies: async () => ({ getAll: () => [] }) },
    "next/cache": {
      revalidatePath(route: string) {
        events.push({ name: "revalidate", phase: "end", detail: route })
      },
    },
    "@core/rbac/tool-auth": {
      getToolAccessForVerifiedSession(tool: string, verified: { user: { id: string }; supabase: unknown }) {
        assert.equal(verified.user.id, "u1")
        assert.equal(verified.supabase, userClient)
        return run("access", tool, () => ({
          role: options?.adminTools?.includes(tool) ? "admin" : "standard",
          userId: verified.user.id,
          isToolActive: true,
        }))
      },
    },
    "@infra/supabase/admin": {
      createServiceRoleClient() {
        if (options?.serviceRoleUnavailable) throw new Error("unavailable")
        return serviceClient
      },
    },
    "@/features/eudr-due-diligence/storage/cleanupSessionRuns": {
      async removePreviousDueDiligenceRuns(storage: unknown, userId: string, sessionId: string) {
        assert.equal(storage, options?.serviceRoleUnavailable ? userClient : serviceClient)
        activeCleanup++
        maxCleanup = Math.max(maxCleanup, activeCleanup)
        try {
          await run(
            "cleanup",
            `${userId}:${sessionId}`,
            () => {
              if (options?.failCleanup === sessionId) throw new Error("cleanup failed")
            },
            options?.failCleanup === sessionId ? 3 : 8,
          )
        } finally {
          activeCleanup--
        }
      },
    },
  }

  const requireMock = (name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected import: ${name}`)
    return modules[name]
  }
  function load<T>(file: string): T {
    const source = fs.readFileSync(path.join(process.cwd(), file), "utf8")
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
    }).outputText
    const loaded = { exports: {} as T }
    new Function("require", "module", "exports", compiled)(requireMock, loaded, loaded.exports)
    return loaded.exports
  }
  modules["@infra/supabase/timeout-fetch"] = load("infra/supabase/timeout-fetch.ts")
  modules["@core/session-context"] = load("core/session-context.ts")
  const loaded = {
    exports: load<{ deleteRecords: (ids: string[]) => Promise<{ success: boolean; error?: string }> }>(
      "src/actions/actions.ts",
    ),
  }

  const starts = (name: string) => events.filter((e) => e.name === name && e.phase === "start")
  const index = (name: string, phase: "start" | "end") => {
    const found = events.findIndex((e) => e.name === name && e.phase === phase)
    assert.notEqual(found, -1, `Missing ${phase} event: ${name}`)
    return found
  }

  return {
    events,
    tables,
    starts,
    index,
    async delete(ids: string[]) {
      requested = [...ids]
      return loaded.exports.deleteRecords(ids)
    },
    get maxCleanup() { return maxCleanup },
    get activeCleanup() { return activeCleanup },
  }
}

type Harness = ReturnType<typeof setup>

function assertParallel(h: Harness, names: string[]) {
  const lastStart = Math.max(...names.map((name) => h.index(name, "start")))
  const firstEnd = Math.min(...names.map((name) => h.index(name, "end")))
  assert.ok(lastStart < firstEnd, `Expected parallel calls: ${names.join(", ")}`)
}

function lastIndex(h: Harness, name: string) {
  let found = -1
  h.events.forEach((e, i) => {
    if (e.name === name && e.phase === "end") found = i
  })
  assert.notEqual(found, -1, `Missing completed event: ${name}`)
  return found
}

function assertNoChanges(h: Harness) {
  assert.equal(
    h.events.some((e) =>
      e.name === "cleanup" || e.name === "remove:attachments" || e.name.startsWith("delete:") || e.name === "revalidate"
    ),
    false,
  )
}

test("deleteRecords reads related data in parallel and deletes files before children and requested sessions", async () => {
  const h = setup([
    session("parent"),
    session("child", "parent"),
    session("orphan-parent"),
    session("orphan-child", "orphan-parent"),
    session("shared-parent"),
    session("shared-child", "shared-parent"),
    session("remaining-child", "shared-parent"),
    session("unrelated"),
  ], { duplicateOwners: true })

  assert.deepEqual(await h.delete(["parent", "orphan-child", "shared-child"]), { success: true })

  assert.equal(h.starts("read:sessions").length, 1)
  assert.deepEqual(h.starts("read:sessions")[0].detail, ["parent", "orphan-child", "shared-child"])
  assertParallel(h, ["read:children", "read:parent-children"])
  assertParallel(h, ["select:user_responses", "select:mitigation_history", "read:owners"])
  assert.ok(h.index("access", "end") < h.index("read:children", "start"))
  assert.ok(h.index("access", "end") < h.index("read:parent-children", "start"))

  const cleaned = h.starts("cleanup").map((e) => e.detail)
  assert.deepEqual([...cleaned].sort(), [
    "u1:child",
    "u1:orphan-child",
    "u1:orphan-parent",
    "u1:parent",
    "u1:shared-child",
  ])
  const affected = ["parent", "child", "orphan-parent", "orphan-child", "shared-child"]
  assert.deepEqual(h.starts("remove:attachments")[0].detail, [
    ...affected.map((id) => `${id}/response.pdf`),
    ...affected.map((id) => `${id}/mitigation.pdf`),
  ])

  assert.ok(lastIndex(h, "read:owners") < h.index("cleanup", "start"))
  assert.ok(lastIndex(h, "select:user_responses") < h.index("cleanup", "start"))
  assert.ok(lastIndex(h, "select:mitigation_history") < h.index("cleanup", "start"))
  assert.ok(lastIndex(h, "cleanup") < h.index("remove:attachments", "start"))
  assert.ok(h.index("remove:attachments", "end") < h.index("delete:children", "start"))
  assert.ok(h.index("delete:children", "end") < h.index("delete:requested", "start"))
  assert.deepEqual(h.starts("delete:children")[0].detail, ["child"])
  assert.deepEqual(h.starts("delete:requested")[0].detail, ["parent", "orphan-child", "shared-child"])
  assert.deepEqual(
    h.events.filter((e) => e.name === "revalidate").map((e) => e.detail),
    ["/timberRegulation/search", "/EUDR/search", "/search"],
  )
})

test("deleteRecords limits storage cleanup to four concurrent sessions", async () => {
  const sessions = [session("parent"), ...Array.from({ length: 9 }, (_, i) => session(`child-${i}`, "parent"))]
  const h = setup(sessions)

  assert.deepEqual(await h.delete(["parent"]), { success: true })

  assert.equal(h.maxCleanup, 4)
  assert.equal(h.activeCleanup, 0)
  assert.equal(h.starts("cleanup").length, 10)
  assert.equal(h.starts("read:parent-children").length, 0)
  assert.ok(lastIndex(h, "cleanup") < h.index("remove:attachments", "start"))
})

test("deleteRecords rejects unauthenticated and unauthorized requests before further reads", async () => {
  const cases = [
    { h: setup([session("a")], { anonymous: true }), ids: ["a"] },
    { h: setup([session("a")], { revoked: true }), ids: ["a"] },
    { h: setup([session("a"), session("b", null, "u2")]), ids: ["a", "b"] },
    {
      h: setup([session("a", null, "u2", "timber")], { adminTools: ["eudr"] }),
      ids: ["a"],
    },
    { h: setup([session("a")]), ids: ["a", "missing"] },
    { h: setup([]), ids: ["missing"] },
    { h: setup([session("a")], { fetchError: true }), ids: ["a"] },
  ]
  for (const { h, ids } of cases) {
    const result = await h.delete(ids)
    assert.equal(result.success, false)
    assertNoChanges(h)
    assert.equal(h.starts("read:children").length, 0)
    assert.equal(h.starts("read:parent-children").length, 0)
  }
})

test("deleteRecords allows an admin of the session's tool", async () => {
  const h = setup([session("a", null, "u2")], { adminTools: ["eudr"] })
  assert.deepEqual(await h.delete(["a"]), { success: true })
  assert.deepEqual(h.starts("cleanup").map((e) => e.detail), ["u2:a"])
})

test("deleteRecords falls back to the user storage client", async () => {
  const h = setup([session("a")], { serviceRoleUnavailable: true })
  assert.deepEqual(await h.delete(["a"]), { success: true })
  assert.equal(h.starts("cleanup").length, 1)
})

test("deleteRecords waits for running cleanup and keeps database rows when cleanup fails", async () => {
  const h = setup(
    [session("parent"), ...Array.from({ length: 6 }, (_, i) => session(`child-${i}`, "parent"))],
    { failCleanup: "parent" },
  )

  assert.deepEqual(await h.delete(["parent"]), { success: false, error: "cleanup failed" })
  assert.equal(h.activeCleanup, 0)
  assert.equal(h.starts("cleanup").length, 4)
  assert.equal(h.starts("remove:attachments").length, 0)
  assert.equal(h.starts("delete:children").length, 0)
  assert.equal(h.starts("delete:requested").length, 0)
})

test("deleteRecords stops when deleting child sessions fails", async () => {
  const h = setup([session("parent"), session("child", "parent")], { failDelete: "delete:children" })
  assert.deepEqual(await h.delete(["parent"]), { success: false, error: "delete:children failed" })
  assert.equal(h.starts("delete:requested").length, 0)
  assert.equal(h.events.some((e) => e.name === "revalidate"), false)
})

test("deleteRecords does nothing for an empty list", async () => {
  const h = setup([session("a")])
  assert.deepEqual(await h.delete([]), { success: true })
  assert.deepEqual(h.events, [])
})
