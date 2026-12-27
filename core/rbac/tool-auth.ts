import { redirect } from "next/navigation"
import { cache } from "react"
import { err, ok, type ActionResult } from "@core/action-result"
import type { User } from "@supabase/supabase-js"
import {
  getServerVerifiedSession,
  getSessionContextForVerified,
  getVerifiedSession,
  type VerifiedSession,
} from "@core/session-context"

// Definiamo i ruoli possibili in ordine di "potere"
export type ToolRole = "admin" | "premium" | "tool" | "standard"

export type ToolAccess = {
  role: ToolRole
  userId: string
  isToolActive: boolean
}

type ToolAccessDenial = {
  ok: false
  redirectTo: "/login" | "/auth/reset-password" | "/onboarding" | "/landingPage"
  error: string
}

type ToolAccessLookup =
  | { ok: true; access: ToolAccess; user: User }
  | ToolAccessDenial

/** Start a lazy query now; surface its error only when the caller awaits it. */
function startRead<T>(read: () => PromiseLike<T>): Promise<T> {
  let promise: Promise<T>
  try {
    promise = Promise.resolve(read())
  } catch (error) {
    promise = Promise.reject(error)
  }
  void promise.catch(() => undefined)
  return promise
}

async function lookupToolAccessForSession(
  toolId: string,
  verified: VerifiedSession | null
): Promise<ToolAccessLookup> {
  if (!verified) {
    return {
      ok: false,
      redirectTo: "/login",
      error: "Non autenticato",
    }
  }

  const { user, supabase } = verified

  // Both reads depend only on the verified user. Decisions below keep their
  // original order, including password reset and onboarding precedence.
  const accessRead = startRead(() =>
    supabase
      .from("tool_access")
      .select(
        `
      role,
      tools!inner (
        is_active
      )
    `
      )
      .eq("user_id", user.id)
      .eq("tool_id", toolId)
      .single()
  )
  const session = await getSessionContextForVerified(verified)

  // Enforced here so proxy can skip the profiles round-trip on tool routes.
  if (session.profile?.must_reset_password) {
    return {
      ok: false,
      redirectTo: "/auth/reset-password",
      error: "Devi reimpostare la password",
    }
  }

  if (!session.profile?.onboarding_completed) {
    return {
      ok: false,
      redirectTo: "/onboarding",
      error: "Completa l'onboarding per continuare",
    }
  }

  const { data: access, error } = await accessRead

  if (error || !access) {
    return {
      ok: false,
      redirectTo: "/landingPage",
      error: "Accesso non autorizzato a questo tool",
    }
  }

  const tool = access.tools as { is_active: boolean | null } | null
  const isToolActive = tool?.is_active === true
  const role = access.role as ToolRole

  return {
    ok: true,
    access: {
      role,
      userId: user.id,
      isToolActive,
    },
    user,
  }
}

/**
 * Shared session + tool_access lookup. No redirect — callers decide
 * (RSC → redirect via getToolAccess; actions → ActionResult via assert*).
 */
const lookupToolAccess = cache(async (toolId: string): Promise<ToolAccessLookup> => {
  return lookupToolAccessForSession(toolId, await getVerifiedSession())
})

/**
 * RSC layouts/pages: cached access check with redirect on denial.
 * Do not use inside server actions that should return `{ error }` / ActionResult.
 */
export const getToolAccess = cache(async (toolId: string): Promise<ToolAccess> => {
  const result = await lookupToolAccess(toolId)
  if (!result.ok) {
    redirect(result.redirectTo)
  }
  return result.access
})

/**
 * Same checks and redirects as getToolAccess, reusing an identity verified
 * earlier in this server action.
 */
export async function getToolAccessForVerifiedSession(
  toolId: string,
  verified: VerifiedSession
): Promise<ToolAccess> {
  const result = await lookupToolAccessForSession(toolId, verified)
  if (!result.ok) {
    redirect(result.redirectTo)
  }
  return result.access
}

/**
 * Action access check that verifies the user with Supabase Auth and returns it.
 */
export async function assertToolAccessWithUser(
  toolId: string
): Promise<
  | { ok: true; data: ToolAccess; user: User }
  | { ok: false; error: string; unauthenticated: boolean }
> {
  const result = await lookupToolAccessForSession(
    toolId,
    await getServerVerifiedSession()
  )
  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      unauthenticated: result.redirectTo === "/login",
    }
  }
  return { ok: true, data: result.access, user: result.user }
}

/**
 * Pure access check for server actions — never redirects.
 */
export async function assertToolAccess(
  toolId: string
): Promise<ActionResult<ToolAccess>> {
  const result = await lookupToolAccess(toolId)
  if (!result.ok) return err(result.error)
  return ok(result.access)
}

/**
 * Pure admin check for server actions — never redirects.
 */
export async function assertToolAdmin(
  toolId: string
): Promise<ActionResult<ToolAccess>> {
  const access = await assertToolAccess(toolId)
  if (!access.ok) return access
  if (access.data.role !== "admin") {
    return err("Non autorizzato: servono permessi admin")
  }
  return access
}

/**
 * Throws if user is not admin for the tool.
 * Prefer `assertToolAdmin` when the action returns ActionResult / `{ error }`.
 * Does not redirect (unlike getToolAccess).
 */
export async function requireToolAdmin(toolId: string): Promise<ToolAccess> {
  const result = await assertToolAdmin(toolId)
  if (!result.ok) {
    throw new Error(result.error)
  }
  return result.data
}
