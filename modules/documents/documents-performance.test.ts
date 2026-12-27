import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import * as jsxRuntime from "react/jsx-runtime"
import * as roleAccess from "@core/rbac/tool-role-access"

// Load the actual TSX components with isolated dependencies.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

function loadComponent(file: string, mocks: Record<string, unknown>): Any {
  const filename = path.resolve(process.cwd(), file)
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2017,
    },
    fileName: filename,
  })
  const mod = { exports: {} as Any }
  const req = (name: string) => {
    if (name === "react/jsx-runtime") return jsxRuntime
    if (name in mocks) return mocks[name]
    throw new Error(`Unexpected import: ${name}`)
  }
  new Function("require", "module", "exports", outputText)(req, mod, mod.exports)
  return mod.exports
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function FileExplorer() { return null }
function PremiumFolderUpsell() { return null }
function MockLink() { return null }

function findElements(node: Any, predicate: (el: Any) => boolean): Any[] {
  if (Array.isArray(node)) return node.flatMap((child) => findElements(child, predicate))
  if (!node || typeof node !== "object" || !node.props) return []
  return [
    ...(predicate(node) ? [node] : []),
    ...findElements(node.props.children, predicate),
  ]
}

function textOf(node: Any): string {
  if (Array.isArray(node)) return node.map(textOf).join(" ")
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (!node || typeof node !== "object" || !node.props) return ""
  return textOf(node.props.children)
}

const folder = {
  id: "folder-1",
  name: "Folder",
  type: "folder",
  parent_id: "parent-1",
  allowed_roles: ["standard", "premium", "admin"],
}
const listing = [
  { id: "public", name: "Public", type: "file", allowed_roles: ["standard"] },
  { id: "private", name: "Private", type: "file", allowed_roles: ["premium"] },
  { id: "locked", name: "Locked", type: "folder", allowed_roles: ["premium"] },
]

let access: ReturnType<typeof deferred<{ role: string | null }>>
let folderRead: ReturnType<typeof deferred<{ data: Any; error: Any }>>
let listingRead: ReturnType<typeof deferred<Any[]>>
let calls: string[]
let filters: unknown[][]

beforeEach(() => {
  access = deferred()
  folderRead = deferred()
  listingRead = deferred()
  calls = []
  filters = []
})

function renderDocuments(folderId?: string, basePath = "/EUDR/documentation"): Promise<Any> {
  const query: Any = {
    select: () => query,
    eq: (column: string, value: unknown) => {
      filters.push([column, value])
      return query
    },
    // Supabase builders are lazy: the request starts when then() is called.
    maybeSingle: () => ({
      then: (resolve: Any, reject: Any) => {
        calls.push("folder")
        return folderRead.promise.then(resolve, reject)
      },
    }),
  }
  const { ToolDocumentsView } = loadComponent("src/components/documentsView.tsx", {
    "@core/rbac/tool-auth": {
      getToolAccess: () => {
        calls.push("access")
        return access.promise
      },
    },
    "@core/rbac/tool-role-access": roleAccess,
    "@/components/ui/fileExplorer": { FileExplorer },
    "@modules/documents/documents-cache": {
      getCachedDocumentsListing: (toolId: string, id: string | null) => {
        calls.push(`listing:${toolId}:${id}`)
        return listingRead.promise
      },
    },
    "@core/perf-debug": { logRoutePerf: () => {} },
    "@infra/supabase/admin": {
      createServiceRoleClient: () => ({
        from: (table: string) => {
          assert.equal(table, "documents")
          return query
        },
      }),
    },
    "@/components/documents/PremiumFolderUpsell": { PremiumFolderUpsell },
  })
  return ToolDocumentsView({
    toolId: "tool-1",
    searchParams: Promise.resolve(folderId ? { folderId } : {}),
    basePath,
  })
}

for (const basePath of ["/EUDR/documentation", "/timberRegulation/documentation"]) {
  test(`${basePath}: loads folder and listing together after tool access`, async () => {
    let settled = false
    const result = renderDocuments("folder-1", basePath).then((value) => {
      settled = true
      return value
    })
    await tick()
    assert.deepEqual(calls, ["access"])

    access.resolve({ role: "standard" })
    await tick()
    assert.equal(calls[0], "access")
    assert.deepEqual(calls.slice(1).sort(), ["folder", "listing:tool-1:folder-1"])
    assert.deepEqual(filters, [["id", "folder-1"], ["tool_id", "tool-1"]])

    listingRead.resolve(listing)
    await tick()
    assert.equal(settled, false, "listing must wait for the folder permission check")

    folderRead.resolve({ data: folder, error: null })
    const [explorer] = findElements(await result, (el) => el.type === FileExplorer)
    assert.ok(explorer)
    assert.deepEqual(explorer.props.items.map((item: Any) => item.id), ["public", "locked"])
    assert.equal(explorer.props.parentFolderId, "parent-1")
  })
}

test("denied tool access starts no document reads", async () => {
  const result = renderDocuments("folder-1")
  access.resolve({ role: null })
  assert.match(textOf(await result), /Accesso negato al tool/)
  assert.deepEqual(calls, ["access"])
})

test("failed tool access starts no document reads", async () => {
  const result = renderDocuments("folder-1")
  access.reject(new Error("access failed"))
  await assert.rejects(result, /access failed/)
  assert.deepEqual(calls, ["access"])
})

test("root loads only the root listing", async () => {
  const result = renderDocuments()
  access.resolve({ role: "admin" })
  await tick()
  assert.deepEqual(calls, ["access", "listing:tool-1:null"])
  listingRead.resolve(listing)
  const [explorer] = findElements(await result, (el) => el.type === FileExplorer)
  assert.equal(explorer.props.items.length, 3)
  assert.equal(explorer.props.currentFolderId, null)
  assert.equal(explorer.props.isAdmin, true)
})

const blockedCases = [
  {
    name: "locked folder",
    folder: { data: { ...folder, allowed_roles: ["premium"] }, error: null },
    expected: "upsell",
  },
  {
    name: "missing folder",
    folder: { data: null, error: null },
    expected: "Cartella non trovata.",
  },
  {
    name: "non-folder document",
    folder: { data: { ...folder, type: "file" }, error: null },
    expected: "Cartella non trovata.",
  },
  {
    name: "folder lookup error",
    folder: { data: null, error: { message: "database error" } },
    expected: "Impossibile aprire la cartella.",
  },
]

for (const scenario of blockedCases) {
  for (const listingFails of [false, true]) {
    test(`${scenario.name} hides listing when listing ${listingFails ? "fails" : "succeeds"}`, async (t) => {
      t.mock.method(console, "error", () => {})
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => unhandled.push(reason)
      process.on("unhandledRejection", onUnhandled)
      try {
        const result = renderDocuments("folder-1")
        access.resolve({ role: "standard" })
        await tick()
        if (listingFails) listingRead.reject(new Error("listing failed"))
        await tick()
        folderRead.resolve(scenario.folder)
        const view = await result
        assert.equal(findElements(view, (el) => el.type === FileExplorer).length, 0)
        if (scenario.expected === "upsell") {
          assert.equal(findElements(view, (el) => el.type === PremiumFolderUpsell).length, 1)
        } else {
          assert.ok(textOf(view).includes(scenario.expected))
        }
        if (!listingFails) listingRead.resolve(listing)
        await tick()
        assert.deepEqual(unhandled, [])
      } finally {
        process.off("unhandledRejection", onUnhandled)
      }
    })
  }
}

test("admin can open a restricted folder", async () => {
  const result = renderDocuments("folder-1")
  access.resolve({ role: "admin" })
  folderRead.resolve({ data: { ...folder, allowed_roles: ["premium"] }, error: null })
  listingRead.resolve(listing)
  const [explorer] = findElements(await result, (el) => el.type === FileExplorer)
  assert.equal(explorer.props.items.length, 3)
})

test("listing failure is propagated for an authorized folder", async () => {
  const result = renderDocuments("folder-1")
  access.resolve({ role: "premium" })
  await tick()
  listingRead.reject(new Error("listing failed"))
  await tick()
  folderRead.resolve({ data: folder, error: null })
  await assert.rejects(result, /listing failed/)
})

const navItems = [
  { label: "Home", href: "", iconName: "Home", minRole: "standard" },
  { label: "Documentazione", href: "/documentation", iconName: "FileText", minRole: "standard" },
  { label: "Analisi Rischio", href: "/risk-analysis", iconName: "ShieldAlert", minRole: "premium" },
  { label: "Cerca", href: "/search", iconName: "Search", minRole: "premium" },
  { label: "Impostazioni", href: "/impostazioni", iconName: "Settings", minRole: "standard" },
  { label: "Master", href: "/master", iconName: "Database", minRole: "admin" },
]

function renderNav(userRole: string) {
  const prefetched: string[] = []
  const { ToolNavbar } = loadComponent("src/components/ui/topBar.tsx", {
    "next/link": { __esModule: true, default: MockLink },
    "next/image": { __esModule: true, default: () => null },
    "next/navigation": {
      usePathname: () => "/EUDR",
      useRouter: () => ({ prefetch: (href: string) => prefetched.push(href) }),
    },
    react: { useState: () => [true, () => {}] },
    "lucide-react": {},
    "@core/utils": { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") },
    "@/components/ui/button": { Button: () => null },
  })
  const view = ToolNavbar({ toolName: "EUDR", basePath: "/EUDR", items: navItems, userRole })
  const links = findElements(view, (el) => el.type === MockLink)
  return { links, prefetched }
}

test("desktop and mobile menus prefetch rare items only on user intent", () => {
  const { links, prefetched } = renderNav("admin")
  assert.deepEqual(prefetched, [])

  for (const href of ["/EUDR/impostazioni", "/EUDR/master"]) {
    const matches = links.filter((link) => link.props.href === href)
    assert.equal(matches.length, 2)
    for (const link of matches) {
      assert.equal(link.props.prefetch, false)
      link.props.onMouseEnter()
      assert.equal(prefetched.pop(), href)
      link.props.onFocus()
      assert.equal(prefetched.pop(), href)
    }
  }

  for (const href of ["/EUDR", "/EUDR/documentation", "/EUDR/risk-analysis", "/EUDR/search"]) {
    const matches = links.filter((link) => link.props.href === href)
    assert.equal(matches.length, 2)
    for (const link of matches) {
      assert.equal(link.props.prefetch, undefined)
      assert.equal(link.props.onMouseEnter, undefined)
    }
  }
})

test("menu still hides items unavailable to the user's role", () => {
  const standard = renderNav("standard").links.map((link) => link.props.href)
  assert.ok(!standard.includes("/EUDR/master"))
  assert.ok(!standard.includes("/EUDR/search"))
  const premium = renderNav("premium").links.map((link) => link.props.href)
  assert.ok(!premium.includes("/EUDR/master"))
  assert.ok(premium.includes("/EUDR/search"))
})
