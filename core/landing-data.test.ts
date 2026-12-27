import test, { before, after, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { NextRequest } from "next/server"

const BASE = "http://127.0.0.1:54321"
const COOKIE = "sb-127-auth-token"
const USER_ID = "11111111-1111-4111-8111-111111111111"
const originalFetch = globalThis.fetch
const originalError = console.error

let jar = new Map<string, string>()
let calls: string[] = []
let mode = "success"
let role: string | null = "standard"

const user = {
  id: USER_ID,
  aud: "authenticated",
  role: "authenticated",
  email: "user@example.com",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-01-01T00:00:00Z",
}

function session(expiresIn = 3600, token = "test-access-token") {
  return {
    access_token: token,
    refresh_token: "test-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user,
  }
}

function encode(value: unknown) {
  return "base64-" + Buffer.from(JSON.stringify(value)).toString("base64url")
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const cookieStore = {
  getAll() {
    return [...jar].map(([name, value]) => ({ name, value }))
  },
  set() {
    throw new Error("Cookies are read-only in Server Components")
  },
}

const moduleApi = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown
}
const originalLoad = moduleApi._load

let updateSession: typeof import("@infra/supabase/proxy").updateSession
let fetchLandingToolItems: typeof import("./landing-data").fetchLandingToolItems

before(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = BASE
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key"
  moduleApi._load = function (request, parent, isMain) {
    if (request === "next/headers") return { cookies: async () => cookieStore }
    return originalLoad.call(this, request, parent, isMain)
  }
  ;({ updateSession } = await import("@infra/supabase/proxy"))
  ;({ fetchLandingToolItems } = await import("./landing-data"))
})

after(() => {
  moduleApi._load = originalLoad
})

beforeEach(() => {
  jar = new Map([[COOKIE, encode(session())]])
  calls = []
  mode = "success"
  role = "standard"
  console.error = () => {}

  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    )
    calls.push(url.pathname)
    if (url.pathname === "/auth/v1/token") {
      if (mode === "refresh-revoked") {
        return json({ code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, 400)
      }
      return json(session(3600, "refreshed-access-token"))
    }
    if (url.pathname === "/auth/v1/user") {
      if (mode === "revoked") {
        return json({ code: "session_not_found", msg: "Session not found" }, 403)
      }
      if (mode === "auth-error") {
        return json({ code: "bad_jwt", msg: "Invalid JWT" }, 401)
      }
      if (mode === "expect-refreshed") {
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer refreshed-access-token")
      }
      return json(user)
    }
    if (url.pathname === "/rest/v1/profiles") {
      if (url.searchParams.has("id")) {
        assert.equal(url.searchParams.get("id"), `eq.${USER_ID}`)
      }
      if (mode === "profile-error") return json({ code: "XX000", message: "Database error" }, 400)
      if (mode === "missing-profile") return json([])
      return json([{
        onboarding_completed: mode !== "onboarding",
        must_reset_password: mode === "reset",
        tool_access: role ? [{ role, tool_id: "tool-1" }] : [],
      }])
    }
    if (url.pathname === "/rest/v1/tools") {
      return json([
        { id: "tool-1", name: "First", description: null, is_active: true, base_path: "/EUDR" },
        { id: "tool-2", name: "Second", description: null, is_active: true, base_path: "/boscolog" },
      ])
    }
    throw new Error(`Unexpected request: ${url.pathname}`)
  }
})

afterEach(() => {
  globalThis.fetch = originalFetch
  console.error = originalError
})

function request(path = "/landingPage", method = "GET") {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    },
  })
}

async function loadLanding() {
  const req = request()
  const response = await updateSession(req)
  // Next forwards the proxy's modified request cookies to the page.
  jar = new Map(req.cookies.getAll().map(({ name, value }) => [name, value]))
  return { response, items: await fetchLandingToolItems() }
}

async function assertRedirect(promise: Promise<unknown>, destination: string) {
  await assert.rejects(promise, (error: unknown) => {
    const digest = (error as { digest?: string }).digest
    return typeof digest === "string" &&
      digest.startsWith("NEXT_REDIRECT;") &&
      digest.includes(`;${destination};`)
  })
}

for (const testRole of ["standard", "premium", "admin", null]) {
  test(`landing verifies once and preserves ${testRole ?? "no"} tool access`, async () => {
    role = testRole
    const { items } = await loadLanding()
    assert.deepEqual(calls.sort(), ["/auth/v1/user", "/rest/v1/profiles", "/rest/v1/tools"])
    const first = items.find((item) => item.toolId === "tool-1")!
    const second = items.find((item) => item.toolId === "tool-2")!
    assert.equal(first.hasAccess, testRole !== null)
    assert.equal(first.role, testRole)
    assert.equal(second.hasAccess, false)
  })
}

for (const failure of ["revoked", "auth-error", "anonymous"]) {
  test(`landing redirects to login for ${failure} session`, async () => {
    mode = failure
    if (failure === "anonymous") jar.clear()
    await assertRedirect(loadLanding(), "/login")
    assert.equal(calls.filter((call) => call.startsWith("/rest/")).length, 0)
    if (failure === "revoked" || failure === "auth-error") {
      assert.deepEqual(calls, ["/auth/v1/user"])
    }
  })
}

for (const [failure, destination] of [
  ["reset", "/auth/reset-password"],
  ["onboarding", "/onboarding"],
  ["missing-profile", "/onboarding"],
]) {
  test(`landing preserves ${failure} redirect`, async () => {
    mode = failure
    await assertRedirect(loadLanding(), destination)
  })
}

test("landing fails closed when the profile cannot be read", async () => {
  mode = "profile-error"
  await assert.rejects(loadLanding(), /profile_fetch_failed/)
})

for (const expiresIn of [-60, 30]) {
  test(`landing persists a refreshed session expiring in ${expiresIn} seconds`, async () => {
    jar.set(COOKIE, encode(session(expiresIn)))
    mode = "expect-refreshed"
    const { response, items } = await loadLanding()
    assert.equal(items.length, 2)
    assert.deepEqual(calls.sort(), [
      "/auth/v1/token",
      "/auth/v1/user",
      "/rest/v1/profiles",
      "/rest/v1/tools",
    ])
    const saved = response.cookies.get(COOKIE)?.value
    assert.ok(saved)
    const decoded = JSON.parse(Buffer.from(saved.slice("base64-".length), "base64url").toString())
    assert.equal(decoded.access_token, "refreshed-access-token")
  })
}

test("landing refreshes and forwards chunked session cookies", async () => {
  const value = encode({ ...session(-60), user: { ...user, user_metadata: { padding: "x".repeat(5000) } } })
  jar = new Map([
    [`${COOKIE}.0`, value.slice(0, 3000)],
    [`${COOKIE}.1`, value.slice(3000)],
  ])
  mode = "expect-refreshed"
  const { response, items } = await loadLanding()
  assert.equal(items.length, 2)
  assert.ok(response.cookies.getAll().length > 0)
  assert.equal(calls.filter((call) => call === "/auth/v1/user").length, 1)
})

test("landing clears and rejects an expired session whose refresh is revoked", async () => {
  jar.set(COOKIE, encode(session(-60)))
  await assert.doesNotReject(async () => {
    mode = "refresh-revoked"
    const req = request()
    const response = await updateSession(req)
    assert.equal(response.cookies.get(COOKIE)?.value, "")
    jar = new Map(req.cookies.getAll().filter((cookie) => cookie.value).map(({ name, value }) => [name, value]))
  })
  await assertRedirect(fetchLandingToolItems(), "/login")
  assert.deepEqual(calls, ["/auth/v1/token"])
})

test("other routes and landing server actions retain proxy verification", async () => {
  for (const [path, method] of [
    ["/EUDR", "GET"],
    ["/landingPage/other", "GET"],
    ["/landingPage", "POST"],
  ]) {
    calls = []
    await updateSession(request(path, method))
    assert.deepEqual(
      calls,
      path === "/landingPage/other" ? ["/auth/v1/user", "/rest/v1/profiles"] : ["/auth/v1/user"]
    )
  }
  calls = []
  mode = "reset"
  const response = await updateSession(request("/settings"))
  assert.equal(response.status, 307)
  assert.equal(new URL(response.headers.get("location")!).pathname, "/auth/reset-password")
})
