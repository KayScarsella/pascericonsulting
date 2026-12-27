/**
 * Internal session authorization and response writes.
 * No 'use server': these helpers must not be callable directly by clients.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database, TablesInsert, Json } from "@core/types/supabase"
import { assertToolAccessWithUser } from "@core/rbac/tool-auth"
import { touchEudrResponses } from "@/lib/eudr-cache"

async function requirePremiumUser(toolId: string) {
  const auth = await assertToolAccessWithUser(toolId)
  if (!auth.ok) {
    if (auth.unauthenticated) throw new Error("Non autenticato")
    throw new Error("Accesso negato: Utente non autorizzato")
  }
  if (auth.data.role === 'standard') {
    throw new Error("Accesso negato: Questa funzionalità richiede un piano Premium")
  }
  return auth
}

export async function validateSessionAccessInternal(
  supabase: SupabaseClient<Database>,
  toolId: string,
  sessionId: string
) {
  const auth = await requirePremiumUser(toolId)
  const user = auth.user

  const { data: session, error } = await supabase
    .from('assessment_sessions')
    .select('user_id')
    .eq('id', sessionId)
    .eq('tool_id', toolId)
    .single()

  if (error || !session) throw new Error("Sessione non trovata o non valida")

  if (session.user_id !== user.id && auth.data.role !== 'admin') {
    throw new Error("Accesso negato: Non hai i permessi per modificare questa sessione")
  }

  return { user, sessionOwnerId: session.user_id }
}

export async function validateSessionAccessWithDetails(
  supabase: SupabaseClient<Database>,
  toolId: string,
  sessionId: string
) {
  const auth = await requirePremiumUser(toolId)
  const user = auth.user

  const { data: session, error } = await supabase
    .from('assessment_sessions')
    .select('id, user_id, tool_id, session_type, parent_session_id, metadata, created_at')
    .eq('id', sessionId)
    .eq('tool_id', toolId)
    .single()

  if (error || !session) throw new Error("Sessione non trovata o non valida")

  if (session.user_id !== user.id && auth.data.role !== 'admin') {
    throw new Error("Accesso negato: Non hai i permessi per modificare questa sessione")
  }

  return { user, sessionOwnerId: session.user_id, session }
}

export type BulkResponse = {
  questionId: string
  value: string | number | null | unknown
  inputType: 'text' | 'json'
}

export async function writeResponsesBulk(
  supabase: SupabaseClient<Database>,
  toolId: string,
  sessionId: string,
  sessionOwnerId: string,
  responses: BulkResponse[]
): Promise<{ success?: boolean; error?: string }> {
  if (!responses.length) return { success: true }
  try {
    const payloads: TablesInsert<'user_responses'>[] = responses.map(res => ({
      user_id: sessionOwnerId,
      tool_id: toolId,
      session_id: sessionId,
      question_id: res.questionId,
      updated_at: new Date().toISOString(),
      answer_text: res.inputType !== 'json' ? String(res.value ?? '') : null,
      answer_json: res.inputType === 'json' ? (res.value as unknown as Json) : null,
    }))

    const { error } = await supabase
      .from('user_responses')
      .upsert(payloads, { onConflict: 'session_id, question_id' })

    if (error) throw new Error(error.message)
    touchEudrResponses(sessionId)
    return { success: true }
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : "Errore sconosciuto durante il salvataggio massivo"
    return { error: errorMessage }
  }
}

export async function removeResponsesBulk(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  questionIds: string[]
): Promise<{ success?: boolean; error?: string }> {
  if (!questionIds.length) return { success: true }
  try {
    const { data: rowsWithFiles } = await supabase
      .from('user_responses')
      .select('file_path')
      .eq('session_id', sessionId)
      .in('question_id', questionIds)
      .not('file_path', 'is', null)

    const filePaths = rowsWithFiles?.map(row => row.file_path).filter(Boolean) as string[]

    if (filePaths && filePaths.length > 0) {
      await supabase.storage.from('user-uploads').remove(filePaths)
    }

    const { error: dbError } = await supabase
      .from('user_responses')
      .delete()
      .eq('session_id', sessionId)
      .in('question_id', questionIds)

    if (dbError) throw new Error(dbError.message)
    touchEudrResponses(sessionId)
    return { success: true }
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : "Errore sconosciuto durante l'eliminazione massiva"
    return { error: errorMessage }
  }
}
