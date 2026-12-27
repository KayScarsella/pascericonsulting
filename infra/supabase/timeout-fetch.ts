import { AuthRetryableFetchError, type AuthError } from '@supabase/supabase-js'

export const SUPABASE_TIMEOUT_MS = 10_000
export const SUPABASE_LONG_TIMEOUT_MS = 120_000

const TIMEOUT_MESSAGE = 'Supabase request timed out'

function parseUrl(input: RequestInfo | URL): URL | null {
  try {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    return new URL(raw)
  } catch {
    return null
  }
}

function isAuthRequest(url: URL | null): boolean {
  return Boolean(url && /\/auth\/v1(\/|$)/.test(url.pathname))
}

function isRefreshRequest(url: URL | null): boolean {
  return Boolean(
    url &&
      url.pathname.endsWith('/auth/v1/token') &&
      url.searchParams.get('grant_type') === 'refresh_token'
  )
}

function errorRecord(error: unknown): Record<string, unknown> | null {
  return error !== null && typeof error === 'object'
    ? (error as Record<string, unknown>)
    : null
}

function isLocalTimeout(error: unknown): boolean {
  const e = errorRecord(error)
  return e?.name === 'TimeoutError' && e?.message === TIMEOUT_MESSAGE
}

/** Recognizes local timeouts and timeout errors returned by Supabase. */
export function isSupabaseTimeout(error: unknown): boolean {
  const e = errorRecord(error)
  if (!e) return false
  return (
    e.name === 'TimeoutError' ||
    (typeof e.message === 'string' && e.message.includes(TIMEOUT_MESSAGE)) ||
    e.status === 408 ||
    e.status === 504 ||
    e.code === '57014'
  )
}

function copyResponse(response: Response, body: BodyInit | null): Response {
  const wrapped = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
  Object.defineProperties(wrapped, {
    url: { value: response.url },
    redirected: { value: response.redirected },
    type: { value: response.type },
  })
  return wrapped
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) {
      promise.catch(() => {})
      reject(signal.reason)
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function createSupabaseFetch(options?: {
  timeoutMs?: number
  longTimeoutMs?: number
}): typeof fetch {
  const defaultTimeout = options?.timeoutMs ?? SUPABASE_TIMEOUT_MS
  const longTimeout = options?.longTimeoutMs ?? SUPABASE_LONG_TIMEOUT_MS

  return async (input, init) => {
    const url = parseUrl(input)
    const request =
      typeof input === 'object' && !(input instanceof URL) ? input : null
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    const auth = isAuthRequest(url)
    const path = url?.pathname ?? ''
    const restIndex = path.indexOf('/rest/v1/')
    const resource = restIndex >= 0 ? path.slice(restIndex + '/rest/v1/'.length) : null
    const normalRead =
      resource !== null &&
      resource !== 'rpc' &&
      !resource.startsWith('rpc/') &&
      (method === 'GET' || method === 'HEAD')
    const timeoutMs = auth || normalRead ? defaultTimeout : longTimeout

    const callerSignal = init?.signal !== undefined ? init.signal : request?.signal
    if (callerSignal?.aborted) throw callerSignal.reason

    const controller = new AbortController()
    const onCallerAbort = () => controller.abort(callerSignal?.reason)
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true })

    const timer = setTimeout(() => {
      controller.abort(new DOMException(TIMEOUT_MESSAGE, 'TimeoutError'))
    }, timeoutMs)

    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    }

    try {
      const pending = globalThis.fetch(input, { ...init, signal: controller.signal })
      // Release a response that arrives after the request was already aborted.
      pending.then(
        (late) => {
          if (controller.signal.aborted) void late.body?.cancel().catch(() => {})
        },
        () => {}
      )
      const response = await abortable(pending, controller.signal)

      if (!response.body || method === 'HEAD') {
        cleanup()
        return response
      }

      // Auth must receive body timeouts as fetch errors so that an expired
      // session is treated as a transient failure and its cookies are retained.
      if (auth) {
        const body = await abortable(response.arrayBuffer(), controller.signal)
        cleanup()
        return copyResponse(response, body)
      }

      if (response.status < 200 || response.status > 599) {
        cleanup()
        return response
      }

      const reader = response.body.getReader()
      let finishStream = cleanup
      const body = new ReadableStream<Uint8Array>(
        {
          start(stream) {
            const onAbort = () => {
              stream.error(controller.signal.reason)
              void reader.cancel(controller.signal.reason).catch(() => {})
              finishStream()
            }
            controller.signal.addEventListener('abort', onAbort, { once: true })
            finishStream = () => {
              controller.signal.removeEventListener('abort', onAbort)
              cleanup()
            }
          },
          async pull(stream) {
            try {
              const { done, value } = await reader.read()
              if (controller.signal.aborted) return
              if (done) {
                finishStream()
                stream.close()
              } else {
                stream.enqueue(value)
              }
            } catch (error) {
              finishStream()
              if (!controller.signal.aborted) stream.error(error)
            }
          },
          async cancel(reason) {
            finishStream()
            await reader.cancel(reason)
          },
        },
        { highWaterMark: 0 }
      )

      return copyResponse(response, body)
    } catch (error) {
      cleanup()
      throw controller.signal.aborted ? controller.signal.reason : error
    }
  }
}

export const supabaseFetch = createSupabaseFetch()

type RefreshResult = {
  data: { session: null; user: null } | Record<string, unknown>
  error: AuthError | null
}

interface AuthWithRefresh {
  fetch: typeof fetch
  _refreshAccessToken: (refreshToken: string) => Promise<RefreshResult>
  throwOnError?: boolean
}

/**
 * Supabase retries refresh requests for up to 30 seconds. Stop after a local
 * timeout while returning a retryable error, which keeps the stored session.
 */
export function withSupabaseRefreshTimeout<T extends { auth: object }>(client: T): T {
  const auth = client.auth as unknown as AuthWithRefresh
  if (
    typeof auth._refreshAccessToken !== 'function' ||
    typeof auth.fetch !== 'function'
  ) {
    return client
  }

  const originalFetch = auth.fetch
  const originalRefresh = auth._refreshAccessToken
  let current: { timedOut: boolean } | null = null

  const timeoutResponse = () =>
    new Response(JSON.stringify({ code: 'supabase_timeout', msg: TIMEOUT_MESSAGE }), {
      status: 408,
      headers: { 'Content-Type': 'application/json' },
    })

  auth.fetch = async (input, init) => {
    const state = current
    if (!state || !isRefreshRequest(parseUrl(input))) {
      return originalFetch(input, init)
    }
    if (state.timedOut) return timeoutResponse()
    try {
      return await originalFetch(input, init)
    } catch (error) {
      if (isLocalTimeout(error)) {
        state.timedOut = true
        return timeoutResponse()
      }
      throw error
    }
  }

  auth._refreshAccessToken = async (refreshToken) => {
    const state = { timedOut: false }
    current = state
    try {
      const result = await originalRefresh.call(auth, refreshToken)
      if (!state.timedOut) return result
      const error = new AuthRetryableFetchError(TIMEOUT_MESSAGE, 0)
      if (auth.throwOnError) throw error
      return { data: { session: null, user: null }, error }
    } catch (error) {
      if (state.timedOut && !(error instanceof AuthRetryableFetchError)) {
        throw new AuthRetryableFetchError(TIMEOUT_MESSAGE, 0)
      }
      throw error
    } finally {
      if (current === state) current = null
    }
  }

  return client
}
