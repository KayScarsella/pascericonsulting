'use server'

import { CLOUD_FSC_TOOL_ID } from '@core/constants'
import { createFscFileService } from '@/lib/fsc/file-service'
import { assertToolAdmin } from '@core/rbac/tool-auth'
import { createClient } from '@infra/supabase/server'

/** Manually triggers FSC storage reconciliation (admin or cron via service_role). */
export async function processFscStorageReconciliation(): Promise<{
  success: boolean
  result?: Record<string, unknown>
  outboxProcessed?: number
  error?: string
}> {
  const auth = await assertToolAdmin(CLOUD_FSC_TOOL_ID)
  if (!auth.ok) {
    return {
      success: false,
      error:
        auth.error === 'Non autorizzato: servono permessi admin'
          ? 'Non autorizzato'
          : auth.error,
    }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('fsc_process_storage_reconciliation')

  if (error) {
    console.error('processFscStorageReconciliation:', error)
    return { success: false, error: error.message }
  }

  const fileService = createFscFileService(supabase)
  const outboxProcessed = await fileService.processDeleteOutbox()

  return {
    success: true,
    result: (data ?? {}) as Record<string, unknown>,
    outboxProcessed,
  }
}
