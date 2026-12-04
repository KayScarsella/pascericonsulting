import { redirect } from "next/navigation"
import { cache } from "react"
import { err, ok, type ActionResult } from "@core/action-result"
import { getSessionContext } from "@core/session-context"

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

type ToolAccessLookup = { ok: true; access: ToolAccess } | ToolAccessDenial

/**
 * Shared session + tool_access lookup. No redirect — callers decide
 * (RSC → redirect via getToolAccess; actions → ActionResult via assert*).
 */
const lookupToolAccess = cache(async (toolId: string): Promise<ToolAccessLookup> => {
  const session = await getSessionContext()
  if (!session) {
    return {
      ok: false,
      redirectTo: "/login",
      error: "Non autenticato",
    }
  }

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

  const { user, supabase } = session

  const { data: access, error } = await supabase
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
  }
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
