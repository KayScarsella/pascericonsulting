import test, { before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import Module from 'node:module'
import { NextRequest } from 'next/server'
import {
  createSupabaseFetch,
  supabaseFetch,
  SUPABASE_TIMEOUT_MS,
  SUPABASE_LONG_TIMEOUT_MS,
} from '@infra/supabase/timeout-fetch'

type Cookie = { name: string; value: string }

const BASE = 'http://127.0.0.1:54321'
const COOKIE = 'sb-127-auth-token'
const originalFetch = globalThis.fetch
const originalSetTimeout = globalThis.setTimeout
const originalError = console.error

let jar = new Map<string, string>()
let mode = 'success'
let calls: string[] = []
let aborted = 0
let largeUser = false

const user = () => ({
  id: '11111111-1111-4111-8111-111111111111',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'user@example.com',
  app_metadata: {},
  user_metadata: largeUser ? { padding: 'x'.repeat(5000) } : {},
  created_at: '2026-01-01T00:00:00Z',
})

function session(expired = false) {
  const expiresAt = Math.floor(Date.now() / 1000) + (expired ? -60 : 3600)
  return {
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: user(),
  }
}

function encodeSession(expired = false) {
  return 'base64-' + Buffer.from(JSON.stringify(session(expired))).toString('base64url')
}

const cookieStore = {
  getAll(): Cookie[] {
    return [...jar].map(([name, value]) => ({ name, value }))
  },
  get(name: string) {
    return jar.has(name) ? { name, value: jar.get(name)! } : undefined
  },
  set(name: string, value: string, options?: { maxAge?: number }) {
    if (options?.maxAge === 0 || value === '') jar.delete(name)
    else jar.set(name, value)
  },
  delete(name: string) {
    jar.delete(name)
  },
}

const moduleApi = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown
}
const originalLoad = moduleApi._load

let loginAction: typeof import('./auth').loginAction
let updateSession: typeof import('@infra/supabase/proxy').updateSession
let createClient: typeof import('@infra/supabase/server').createClient
let createServiceRoleClient: typeof import('@infra/supabase/admin').createServiceRoleClient

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function hang(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener(
      'abort',
      () => {
        aborted++
        reject(signal.reason)
      },
      { once: true }
    )
  })
}

function stalledBody(signal?: AbortSignal | null) {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'))
        signal?.addEventListener(
          'abort',
          () => {
            aborted++
            try {
              controller.error(signal.reason)
            } catch {
              // The wrapper may already have cancelled the stream.
            }
          },
          { once: true }
        )
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  )
}

before(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = BASE
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'

  moduleApi._load = function (request, parent, isMain) {
    if (request === 'next/headers') {
      return { cookies: async () => cookieStore }
    }
    return originalLoad.call(this, request, parent, isMain)
  }

  ;({ loginAction } = await import('./auth'))
  ;({ updateSession } = await import('@infra/supabase/proxy'))
  ;({ createClient } = await import('@infra/supabase/server'))
  ;({ createServiceRoleClient } = await import('@infra/supabase/admin'))
})

after(() => {
  moduleApi._load = originalLoad
})

beforeEach(() => {
  jar = new Map()
  mode = 'success'
  calls = []
  aborted = 0
  largeUser = false
  console.error = () => {}

  // Shorten application timeouts while keeping the SDK and test timers intact.
  globalThis.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    const shortened =
      delay === SUPABASE_TIMEOUT_MS ? 40 : delay === SUPABASE_LONG_TIMEOUT_MS ? 400 : delay
    return originalSetTimeout(handler as () => void, shortened, ...args)
  }) as typeof setTimeout

  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    )
    const route = url.pathname + url.search
    calls.push(route)
    const signal = init?.signal

    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        if (mode === 'refresh-timeout') return hang(signal)
        if (mode === 'refresh-body-timeout') return stalledBody(signal)
        return json(session())
      }
      if (mode === 'auth-timeout') return hang(signal)
      if (mode === 'auth-body-timeout') return stalledBody(signal)
      if (mode === 'auth-gateway-timeout') return json({ message: 'Gateway Timeout' }, 504)
      if (mode === 'invalid') {
        return json({ code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400)
      }
      return json(session())
    }
    if (url.pathname === '/auth/v1/user') {
      if (mode === 'user-timeout') return hang(signal)
      if (mode === 'invalid-user') return json({ code: 'bad_jwt', msg: 'Invalid JWT' }, 401)
      return json(user())
    }
    if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 })
    if (url.pathname === '/rest/v1/profiles') {
      if (mode === 'profile-timeout') return hang(signal)
      if (mode === 'profile-body-timeout') return stalledBody(signal)
      if (mode === 'profile-error') return json({ code: 'XX000', message: 'Database error' }, 500)
      if (mode === 'missing-profile') return json([])
      return json([{ must_reset_password: mode === 'reset' }])
    }
    if (url.pathname.startsWith('/storage/v1/')) return json({ ok: true })
    return json([])
  }
})

afterEach(() => {
  globalThis.fetch = originalFetch
  globalThis.setTimeout = originalSetTimeout
  console.error = originalError
})

function form() {
  const data = new FormData()
  data.set('email', 'user@example.com')
  data.set('password', 'test-password')
  return data
}

async function assertRedirect(promise: Promise<unknown>, destination: string) {
  await assert.rejects(promise, (error: unknown) => {
    const digest = (error as { digest?: string }).digest
    return typeof digest === 'string' && digest.startsWith(`NEXT_REDIRECT;`) && digest.includes(`;${destination};`)
  })
}

const timeoutMessage = 'Il servizio non ha risposto in tempo. Riprova tra qualche istante.'

test('successful login preserves the redirect and session', async () => {
  await assertRedirect(loginAction(form()), '/landingPage')
  assert.ok(jar.has(COOKIE))
})

test('invalid credentials preserve the Supabase error', async () => {
  mode = 'invalid'
  assert.deepEqual(await loginAction(form()), { error: 'Invalid login credentials' })
  assert.equal(jar.size, 0)
})

test('required password reset still signs the user out', async () => {
  mode = 'reset'
  const result = await loginAction(form())
  assert.match(result?.error ?? '', /reset password/)
  assert.equal(jar.size, 0)
})

test('a missing profile retains the existing onboarding flow', async () => {
  mode = 'missing-profile'
  await assertRedirect(loginAction(form()), '/landingPage')
})

for (const failure of ['auth-timeout', 'auth-body-timeout', 'auth-gateway-timeout']) {
  test(`login reports a retryable timeout for ${failure}`, async () => {
    mode = failure
    assert.deepEqual(await loginAction(form()), { error: timeoutMessage })
    assert.equal(jar.size, 0)
    if (failure !== 'auth-gateway-timeout') assert.equal(aborted, 1)
  })
}

for (const failure of ['profile-timeout', 'profile-body-timeout', 'profile-error']) {
  test(`login stops and clears the session for ${failure}`, async () => {
    mode = failure
    largeUser = true
    jar.set('unrelated', 'keep')
    const result = await loginAction(form())
    assert.deepEqual(result, {
      error:
        failure === 'profile-error'
          ? 'Impossibile verificare il profilo utente. Riprova tra qualche istante.'
          : timeoutMessage,
    })
    assert.deepEqual([...jar], [['unrelated', 'keep']])
  })
}

function request(path: string, expired = false, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { cookie: `${COOKIE}=${encodeSession(expired)}`, ...headers },
  })
}

test('proxy continues to verify users with getUser and enforces password resets', async () => {
  mode = 'reset'
  const response = await updateSession(request('/settings'))
  assert.equal(response.status, 307)
  assert.equal(new URL(response.headers.get('location')!).pathname, '/auth/reset-password')
  assert.ok(calls.includes('/auth/v1/user'))
})

test('proxy blocks access when the password-reset check times out', async () => {
  mode = 'profile-timeout'
  const response = await updateSession(request('/settings', true))
  assert.equal(response.status, 503)
  assert.ok(response.cookies.get(COOKIE)?.value)
})

test('proxy does not authenticate a user when verification times out', async () => {
  mode = 'user-timeout'
  await updateSession(request('/settings'))
  assert.deepEqual(calls, ['/auth/v1/user'])
  assert.equal(aborted, 1)
})

test('public login and prefetch requests still skip proxy verification', async () => {
  await updateSession(request('/login'))
  await updateSession(request('/settings', false, { 'next-router-prefetch': '1' }))
  assert.deepEqual(calls, [])
})

for (const failure of ['refresh-timeout', 'refresh-body-timeout']) {
  test(`proxy retains the session after ${failure} without repeated requests`, async () => {
    mode = failure
    const response = await updateSession(request('/settings', true))
    assert.equal(calls.filter((call) => call.includes('grant_type=refresh_token')).length, 1)
    assert.equal(response.cookies.get(COOKIE), undefined)
    assert.ok(!calls.includes('/auth/v1/user'))
  })
}

test('proxy refreshes an expired session successfully', async () => {
  const response = await updateSession(request('/settings', true))
  assert.equal(response.status, 200)
  assert.ok(response.cookies.get(COOKIE)?.value)
  assert.ok(calls.includes('/auth/v1/user'))
})

test('server and service-role clients abort stalled reads', async () => {
  mode = 'profile-timeout'
  for (const client of [await createClient(), createServiceRoleClient()]) {
    const { data, error } = await client.from('profiles').select('id')
    assert.equal(data, null)
    assert.match(error?.message ?? '', /Supabase request timed out/)
  }
  assert.equal(aborted, 2)
})

test('requests use longer limits for storage, writes, RPC and functions', async () => {
  const delays: number[] = []
  globalThis.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (delay !== undefined) delays.push(delay)
    return originalSetTimeout(handler as () => void, delay, ...args)
  }) as typeof setTimeout
  globalThis.fetch = async () => json({ ok: true })

  const cases: [string, string, number][] = [
    ['/auth/v1/token?grant_type=password', 'POST', 10_000],
    ['/auth/v1/user', 'GET', 10_000],
    ['/rest/v1/profiles', 'GET', 10_000],
    ['/rest/v1/profiles', 'HEAD', 10_000],
    ['/rest/v1/profiles', 'POST', 120_000],
    ['/rest/v1/rpc/analysis', 'POST', 120_000],
    ['/storage/v1/object/documents/file.pdf', 'GET', 120_000],
    ['/storage/v1/object/documents/file.pdf', 'POST', 120_000],
    ['/functions/v1/analysis', 'POST', 120_000],
  ]
  for (const [path, method, expected] of cases) {
    delays.length = 0
    const response = await supabaseFetch(BASE + path, { method })
    await response.text()
    assert.equal(delays[0], expected, `${method} ${path}`)
  }
})

test('caller cancellation and request details are preserved', async () => {
  const controller = new AbortController()
  let received: RequestInit | undefined
  globalThis.fetch = async (_input, init) => {
    received = init
    return hang(init?.signal)
  }
  const reason = new Error('cancelled by caller')
  const pending = supabaseFetch(BASE + '/rest/v1/profiles', {
    method: 'GET',
    headers: { Authorization: 'Bearer test' },
    signal: controller.signal,
  })
  controller.abort(reason)
  await assert.rejects(pending, (error) => error === reason)
  assert.equal(new Headers(received?.headers).get('Authorization'), 'Bearer test')

  let called = false
  globalThis.fetch = async () => {
    called = true
    return json({})
  }
  await assert.rejects(
    supabaseFetch(new Request(BASE + '/rest/v1/profiles', { signal: controller.signal })),
    (error) => error === reason
  )
  assert.equal(called, false)
})

test('successful responses and network errors are preserved', async () => {
  const shortFetch = createSupabaseFetch({ timeoutMs: 20, longTimeoutMs: 40 })
  globalThis.fetch = async () => new Response(null, { status: 204 })
  assert.equal((await shortFetch(BASE + '/auth/v1/logout', { method: 'POST' })).status, 204)

  globalThis.fetch = async () => json({ value: 42 }, 201)
  const response = await shortFetch(BASE + '/storage/v1/object/file')
  assert.equal(response.status, 201)
  assert.deepEqual(await response.json(), { value: 42 })

  const networkError = new TypeError('fetch failed')
  globalThis.fetch = async () => {
    throw networkError
  }
  await assert.rejects(shortFetch(BASE + '/rest/v1/profiles'), (error) => error === networkError)
})
