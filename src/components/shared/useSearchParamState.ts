"use client"

import { useRouter, useSearchParams } from "next/navigation"

export type SearchParamUpdates = Record<string, string | null | undefined>

/**
 * Shared URL search-param updater used by EUDR/Timber search tables/views.
 * Keeps tool components separate while deduping the pushParams boilerplate.
 */
export function useSearchParamState(pathname: string) {
  const router = useRouter()
  const searchParams = useSearchParams()

  const pushParams = (next: SearchParamUpdates) => {
    const sp = new URLSearchParams(searchParams.toString())
    for (const [key, value] of Object.entries(next)) {
      if (value == null || value === "") sp.delete(key)
      else sp.set(key, value)
    }
    const qs = sp.toString()
    router.push(qs ? `${pathname}?${qs}` : pathname)
  }

  return { searchParams, pushParams, router }
}
