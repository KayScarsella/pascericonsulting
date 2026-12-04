'use server'

import { createClient } from '@infra/supabase/server'
// Assicurati che il percorso di importazione corrisponda a dove hai salvato supabase.ts
import { Tables, TablesInsert } from '@core/types/supabase' 

// Tipo per i dati provenienti dal form (escludiamo id, user_id, tool_id e date generate dal DB)
export type SupplierFormData = Omit<TablesInsert<'suppliers'>, 'id' | 'tool_id' | 'user_id' | 'created_at' | 'updated_at'>;

export async function getSuppliers(toolId: string): Promise<Tables<'suppliers'>[]> {
  const supabase = await createClient()

  const { getEffectiveToolUserId, getToolImpersonation, isImpersonationAllowedTool } =
    await import('@core/rbac/tool-impersonation')

  let query = supabase
    .from('suppliers')
    .select('*')
    .eq('tool_id', toolId)

  if (isImpersonationAllowedTool(toolId)) {
    const impersonation = await getToolImpersonation(toolId)
    if (impersonation) {
      const ownerUserId = await getEffectiveToolUserId(toolId)
      query = query.eq('user_id', ownerUserId)
    }
  }

  const { data, error } = await query.order('name', { ascending: true })

  if (error) {
    console.error("Errore recupero fornitori:", error)
    return []
  }

  return data
}

export async function createSupplier(
  supplierData: SupplierFormData, 
  toolId: string
): Promise<{ success: boolean; data?: Tables<'suppliers'>; error?: string }> {
  const supabase = await createClient()
  
  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (userError || !userData.user) {
    return { success: false, error: "Utente non autenticato" }
  }

  const { getEffectiveToolUserId, isImpersonationAllowedTool } = await import('@core/rbac/tool-impersonation')
  const ownerUserId = isImpersonationAllowedTool(toolId)
    ? await getEffectiveToolUserId(toolId)
    : userData.user.id

  const { data, error } = await supabase
    .from('suppliers')
    .insert({
      ...supplierData,
      tool_id: toolId,
      user_id: ownerUserId
    })
    .select()
    .single()

  if (error) {
    console.error("Errore creazione fornitore:", error)
    return { success: false, error: error.message }
  }

  return { success: true, data }
}