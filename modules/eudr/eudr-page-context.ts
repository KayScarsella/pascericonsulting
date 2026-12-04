import { redirect } from "next/navigation"
import { getToolAccess } from "@core/rbac/tool-auth"
import { getSessionContext } from "@core/session-context"
import { EUDR_TOOL_ID } from "@core/constants"

/** One session client per request: getToolAccess already loaded it via getSessionContext. */
export async function getEudrPageContext() {
  const { role, userId } = await getToolAccess(EUDR_TOOL_ID)
  const session = await getSessionContext()
  if (!session) redirect("/login")
  return { role, userId, supabase: session.supabase }
}
