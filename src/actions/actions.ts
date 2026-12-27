'use server'

import { createServerClient } from "@supabase/ssr"
import { supabaseFetch, withSupabaseRefreshTimeout } from '@infra/supabase/timeout-fetch'
import { cookies } from "next/headers"
import { Database } from "@core/types/supabase"
import { revalidatePath } from "next/cache"
import { getToolAccessForVerifiedSession, type ToolAccess } from "@core/rbac/tool-auth"
import { getServerVerifiedSession } from "@core/session-context"
import { removePreviousDueDiligenceRuns } from "@/features/eudr-due-diligence/storage/cleanupSessionRuns"

/**
 * Delete assessment sessions and clean up orphaned storage files.
 * Only the session owner or a tool admin can delete (per session's tool).
 * DB cascade will delete user_responses and mitigation_history, but storage
 * files (user-uploads bucket) are NOT cascade-deleted — we must remove them
 * explicitly before deleting sessions to avoid ghost/orphaned files.
 *
 * DB trigger delete_orphaned_parent_session: when we delete a child (analisi_finale)
 * that was the parent's only child, the trigger deletes the parent (verifica) too.
 * We must include such parents in our file cleanup.
 */
export async function deleteRecords(ids: string[]) {
  const cookieStore = await cookies()
  const supabase = withSupabaseRefreshTimeout(createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { global: { fetch: supabaseFetch }, cookies: { getAll: () => cookieStore.getAll(), setAll: () => {} } }
  ))

  try {
    if (ids.length === 0) return { success: true }

    const verified = await getServerVerifiedSession()
    if (!verified) return { success: false, error: "Non autenticato" }

    const { data: sessions, error: fetchErr } = await supabase
      .from('assessment_sessions')
      .select('id, user_id, tool_id, parent_session_id')
      .in('id', ids)

    if (fetchErr || !sessions?.length) return { success: false, error: "Sessione non trovata" }

    const toolIds = [...new Set(sessions.map((s) => s.tool_id))]
    const accessByTool = new Map<string, ToolAccess>()
    for (const toolId of toolIds) {
      accessByTool.set(toolId, await getToolAccessForVerifiedSession(toolId, verified))
    }

    const allowedIds = new Set<string>()
    for (const s of sessions) {
      const access = accessByTool.get(s.tool_id)
      const isOwner = access !== undefined && s.user_id === access.userId
      const isAdmin = access?.role === 'admin'
      if (isOwner || isAdmin) allowedIds.add(s.id)
    }

    if (allowedIds.size !== ids.length) {
      return { success: false, error: "Non autorizzato a eliminare una o più analisi o verifiche." }
    }

    const idsToDelete = [...allowedIds]

    const candidateParentIds = [...new Set(
      sessions
        .filter(s => allowedIds.has(s.id))
        .map(s => s.parent_session_id)
        .filter((p): p is string => Boolean(p))
    )];

    // 1a. Children: when deleting parent (verifica), get analisi_finale children
    const childrenQuery = supabase
      .from('assessment_sessions')
      .select('id')
      .in('parent_session_id', idsToDelete)
      .not('parent_session_id', 'is', null);

    // 1b. Parents orphaned by trigger: when we delete a child (analisi_finale) that is the
    //     parent's only child, delete_orphaned_parent_session deletes the parent too.
    const parentChildrenQuery = candidateParentIds.length > 0
      ? supabase
        .from('assessment_sessions')
        .select('id, parent_session_id')
        .in('parent_session_id', candidateParentIds)
      : Promise.resolve({ data: null });

    const [{ data: children }, { data: allChildrenOfCandidates }] = await Promise.all([
      childrenQuery,
      parentChildrenQuery,
    ]);

    const parentIdsToClean: string[] = [];
    if (candidateParentIds.length > 0) {
      const childrenByParent = new Map<string, string[]>();
      for (const row of allChildrenOfCandidates ?? []) {
        const pid = row.parent_session_id;
        if (pid == null) continue;
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid)!.push(row.id);
      }
      const idsSet = new Set(idsToDelete);
      for (const parentId of candidateParentIds) {
        const children = childrenByParent.get(parentId) ?? [];
        const weAreDeletingAll = children.every(cid => idsSet.has(cid));
        if (weAreDeletingAll && children.length > 0) parentIdsToClean.push(parentId);
      }
    }

    const allSessionIds = [...new Set([
      ...idsToDelete,
      ...(children?.map(c => c.id) ?? []),
      ...parentIdsToClean,
    ])];

    // 2–3b. Collect question attachments, mitigation attachments and the owners of
    // EUDR due-diligence AOI artifacts (same user-uploads bucket as mitigations).
    const [
      { data: responseFiles },
      { data: mitigationFiles },
      { data: sessionsForDd },
    ] = await Promise.all([
      supabase
        .from('user_responses')
        .select('file_path')
        .in('session_id', allSessionIds)
        .not('file_path', 'is', null),
      supabase
        .from('mitigation_history')
        .select('file_path')
        .in('session_id', allSessionIds)
        .not('file_path', 'is', null),
      supabase
        .from('assessment_sessions')
        .select('id, user_id')
        .in('id', allSessionIds),
    ]);

    const filePaths = [
      ...(responseFiles?.map(r => r.file_path).filter((p): p is string => Boolean(p)) ?? []),
      ...(mitigationFiles?.map(m => m.file_path).filter((p): p is string => Boolean(p)) ?? []),
    ];

    if (sessionsForDd?.length) {
      let storageClient = supabase
      try {
        const { createServiceRoleClient } = await import('@infra/supabase/admin')
        storageClient = createServiceRoleClient()
      } catch {
        /* fallback: user client may fail RLS on eudr-due-diligence folders */
      }
      const seen = new Set<string>()
      const uniqueSessions = sessionsForDd.filter(row => {
        const key = `${row.user_id}:${row.id}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })

      let nextIndex = 0
      let failed = false
      let failure: unknown
      const worker = async () => {
        while (!failed && nextIndex < uniqueSessions.length) {
          const row = uniqueSessions[nextIndex++]
          try {
            await removePreviousDueDiligenceRuns(storageClient, row.user_id, row.id)
          } catch (error: unknown) {
            if (!failed) {
              failed = true
              failure = error
            }
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, uniqueSessions.length) }, () => worker())
      )
      // Wait for every running cleanup before returning or deleting database rows.
      if (failed) throw failure
    }

    // 4. Remove files from storage (ignore errors for missing files)
    if (filePaths.length > 0) {
      await supabase.storage.from('user-uploads').remove(filePaths);
    }

    // 5. Delete assessment sessions: children first (to avoid FK violations), then requested ids
    const childIds = (children?.map(c => c.id) ?? []).filter(id => !idsToDelete.includes(id));
    if (childIds.length > 0) {
      const { error: childErr } = await supabase.from('assessment_sessions').delete().in('id', childIds);
      if (childErr) throw childErr;
    }
    const { error } = await supabase.from('assessment_sessions').delete().in('id', idsToDelete);
    if (error) throw error;

    revalidatePath('/timberRegulation/search');
    revalidatePath('/EUDR/search');
    revalidatePath('/search');
    return { success: true };
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Errore sconosciuto durante l'eliminazione";
    return { success: false, error: errorMessage };
  }
}