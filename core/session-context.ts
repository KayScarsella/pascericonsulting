import { createServerClient } from "@supabase/ssr"
import { supabaseFetch, withSupabaseRefreshTimeout } from '@infra/supabase/timeout-fetch'
import { cookies } from "next/headers"
import { cache } from "react"
import type { JwtPayload, User } from "@supabase/supabase-js"
import type { Database } from "@core/types/supabase"

export type SessionProfile = {
  full_name: string | null
  onboarding_completed: boolean | null
  must_reset_password: boolean | null
}

export type SessionContext = {
  user: User
  profile: SessionProfile | null
  supabase: ReturnType<typeof createServerClient<Database>>
}

/**
 * Access-token claims are not a GoTrue `User`. `getToolAccess` reads `id`;
 * email, role, and metadata are copied so the `User` object stays usable.
 * Account timestamps are not in the JWT; `created_at` stays empty unless a
 * custom claim provides it.
 */
function userFromClaims(claims: JwtPayload): User | null {
  if (!claims.sub) return null

  const aud = Array.isArray(claims.aud) ? claims.aud[0] : claims.aud
  if (!aud) return null

  const createdAt = claims.created_at

  return {
    id: claims.sub,
    aud,
    role: claims.role,
    email: claims.email,
    phone: claims.phone,
    app_metadata: claims.app_metadata ?? {},
    user_metadata: claims.user_metadata ?? {},
    is_anonymous: claims.is_anonymous,
    created_at: typeof createdAt === "string" ? createdAt : "",
  }
}

export type VerifiedSession = Pick<SessionContext, "user" | "supabase">

async function createSessionClient() {
  const cookieStore = await cookies()

  const supabase = withSupabaseRefreshTimeout(createServerClient<Database>(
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
            // no-op in RSC contexts where cookies are read-only
          }
        },
      },
    }
  ))

  return supabase
}

/**
 * Per-request verified identity shared by tool-auth / onboarding.
 * The proxy already calls getUser() on non-prefetch navigations, so this
 * reads verified JWT claims instead of a second Auth round trip.
 */
export const getVerifiedSession = cache(async (): Promise<VerifiedSession | null> => {
  const supabase = await createSessionClient()

  const { data, error: claimsError } = await supabase.auth.getClaims()

  let user: User | null = null
  if (!claimsError && data?.claims) {
    user = userFromClaims(data.claims)
    if (!user) return null
  } else {
    // No verified claims to map. Keep the network getUser only here.
    const {
      data: { user: networkUser },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !networkUser) return null
    user = networkUser
  }

  return { user, supabase }
})

/**
 * Verify the user with Supabase Auth on every call. Used by actions that
 * must reject revoked sessions even when the access token has not expired.
 */
export async function getServerVerifiedSession(): Promise<VerifiedSession | null> {
  const supabase = await createSessionClient()
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()
  if (error || !user) return null
  return { user, supabase }
}

// Keyed by the verified session object, so profile reads are shared even when
// React's request cache is unavailable (for example during server actions).
const sessionContexts = new WeakMap<VerifiedSession, Promise<SessionContext>>()

/** Load the profile for an identity that has already been verified. */
export function getSessionContextForVerified(
  verified: VerifiedSession
): Promise<SessionContext> {
  const existing = sessionContexts.get(verified)
  if (existing) return existing

  const pending = (async (): Promise<SessionContext> => {
    const { user, supabase } = verified
    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, onboarding_completed, must_reset_password")
      .eq("id", user.id)
      .maybeSingle()

    return {
      user,
      profile: (profile as SessionProfile | null) ?? null,
      supabase,
    }
  })()
  sessionContexts.set(verified, pending)
  return pending
}

/** Per-request session shared by tool-auth / onboarding. */
export const getSessionContext = cache(async (): Promise<SessionContext | null> => {
  const verified = await getVerifiedSession()
  if (!verified) return null
  return getSessionContextForVerified(verified)
})
