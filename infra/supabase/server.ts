import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import type { Database } from '@core/types/supabase'
import { supabaseFetch, withSupabaseRefreshTimeout } from '@infra/supabase/timeout-fetch'

/**
 * Single typed Supabase server client for Server Actions / Server Components.
 * Uses full cookie setAll (SSR-safe try/catch) so session refresh works when needed.
 */
export async function createClient() {
  const cookieStore = await cookies()

  return withSupabaseRefreshTimeout(createServerClient<Database>(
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
            // Called from Server Component without mutable cookies — middleware refresh applies.
          }
        },
      },
    }
  ))
}
