import { createServerClient } from "@supabase/ssr"
import { supabaseFetch, withSupabaseRefreshTimeout } from '@infra/supabase/timeout-fetch'
import { cookies } from "next/headers"
import { NextResponse } from "next/server"

/** Only same-origin relative paths; blocks open redirects (e.g. //evil.com). */
function safeNextPath(raw: string | null): string {
  const fallback = "/landingPage"
  if (raw == null || raw === "") return fallback
  const decoded = decodeURIComponent(raw)
  if (
    !decoded.startsWith("/") ||
    decoded.startsWith("//") ||
    decoded.includes("\\") ||
    decoded.includes("..")
  ) {
    return fallback
  }
  return decoded
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get("code")
  const next = safeNextPath(searchParams.get("next"))

  if (code) {
    const cookieStore = await cookies()
    const supabase = withSupabaseRefreshTimeout(createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        global: { fetch: supabaseFetch },
        cookies: {
          getAll() {
            return cookieStore.getAll()
          },
          setAll(cookiesToSet) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options)
              )
            } catch {
              // The `setAll` method was called from a Server Component.
              // This can be ignored if you have middleware refreshing
              // user sessions.
            }
          },
        },
      }
    ))
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      const response = NextResponse.redirect(`${origin}${next}`)
      if (next === "/landingPage" || next.startsWith("/landingPage?")) {
        response.headers.set("Link", '</landingPage>; rel=prefetch')
      }
      return response
    }
    console.warn("[auth/callback] exchangeCodeForSession failed", {
      message: error.message,
      next,
    })
    await supabase.auth.signOut()
  }

  const failPath =
    next.includes('reset-password') || next.includes('recovery')
      ? '/auth/recupero-non-valido'
      : '/auth/invito-non-valido'

  const failQuery = code ? '?from=pkce_exchange_failed' : ''
  return NextResponse.redirect(`${origin}${failPath}${failQuery}`)
}
