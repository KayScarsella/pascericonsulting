'use server'

import { assertToolAdmin } from '@core/rbac/tool-auth'
import { createClient } from '@infra/supabase/server'
import type { Database } from '@core/types/supabase'

type ProfileRow = Database['public']['Tables']['profiles']['Row']

const DEFAULT_PAGE_SIZE = 25

async function getSupabase() {
  return createClient()
}

export async function listProfilesPaginated(
  toolId: string,
  page: number,
  limit: number = DEFAULT_PAGE_SIZE
): Promise<{ data: ProfileRow[] | null; totalCount: number; error: string | null }> {
  const auth = await assertToolAdmin(toolId)
  if (!auth.ok) {
    return { data: null, totalCount: 0, error: auth.error }
  }

  const supabase = await getSupabase()
  const from = (page - 1) * limit
  const to = from + limit - 1

  const { data, error, count } = await supabase
    .from('profiles')
    .select('*, tool_access!inner(tool_id)', { count: 'exact' })
    .eq('tool_access.tool_id', toolId)
    .order('updated_at', { ascending: false, nullsFirst: false })
    .range(from, to)

  if (error) return { data: null, totalCount: 0, error: error.message }
  return { data, totalCount: count ?? 0, error: null }
}

export async function updateProfileAdmin(
  toolId: string,
  profileId: string,
  payload: Partial<
    Pick<
      ProfileRow,
      | 'full_name'
      | 'username'
      | 'ragione_sociale'
      | 'cf_partita_iva'
      | 'recapito_telefonico'
      | 'indirizzo'
      | 'citta'
      | 'provincia'
      | 'cap'
      | 'settore_merceologico'
      | 'attivita'
      | 'sito_internet'
      | 'avatar_url'
    >
  >
): Promise<{ data: ProfileRow | null; error: string | null }> {
  const auth = await assertToolAdmin(toolId)
  if (!auth.ok) {
    return { data: null, error: auth.error }
  }

  const supabase = await getSupabase()

  const { error } = await supabase
    .from('profiles')
    .update({
      ...payload,
      updated_at: new Date().toISOString(),
    })
    .eq('id', profileId)

  if (error) return { data: null, error: error.message }
  return { data: null, error: null }
}

