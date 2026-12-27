-- Remove three redundant indexes after verifying that their replacements exist.
-- Apply only after approval, separately from the diverged migration history.
-- The affected tables are small; a short transaction keeps the checks and drops atomic.

DO $migration$
DECLARE
  pair record;
  candidate oid;
  replacement oid;
  previous_lock_timeout text := current_setting('lock_timeout');
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  LOCK TABLE public.mitigation_history, public.tool_access, public.user_responses
    IN ACCESS EXCLUSIVE MODE;

  FOR pair IN
    SELECT *
    FROM (VALUES
      (
        'idx_mitigation_history_session',
        'CREATE INDEX idx_mitigation_history_session ON public.mitigation_history USING btree (session_id)',
        'idx_mitigation_history_session_mitigated',
        'CREATE INDEX idx_mitigation_history_session_mitigated ON public.mitigation_history USING btree (session_id, mitigated_at DESC)'
      ),
      (
        'idx_tool_access_user_tool',
        'CREATE INDEX idx_tool_access_user_tool ON public.tool_access USING btree (user_id, tool_id)',
        'tool_access_pkey',
        'CREATE UNIQUE INDEX tool_access_pkey ON public.tool_access USING btree (user_id, tool_id)'
      ),
      (
        'idx_user_responses_session_question',
        'CREATE INDEX idx_user_responses_session_question ON public.user_responses USING btree (session_id, question_id)',
        'user_responses_session_question_key',
        'CREATE UNIQUE INDEX user_responses_session_question_key ON public.user_responses USING btree (session_id, question_id)'
      )
    ) AS pairs(candidate_name, candidate_def, replacement_name, replacement_def)
  LOOP
    candidate := to_regclass(format('public.%I', pair.candidate_name));
    replacement := to_regclass(format('public.%I', pair.replacement_name));

    IF replacement IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indexrelid = replacement
        AND i.indisvalid AND i.indisready AND i.indislive
        AND pg_get_indexdef(i.indexrelid) = pair.replacement_def
    ) THEN
      RAISE EXCEPTION 'Required replacement index public.% is missing or unexpected', pair.replacement_name;
    END IF;

    IF candidate IS NULL THEN
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indexrelid = candidate
        AND NOT i.indisunique AND NOT i.indisprimary
        AND NOT i.indisclustered AND NOT i.indisreplident
        AND pg_get_indexdef(i.indexrelid) = pair.candidate_def
    ) OR EXISTS (
      SELECT 1 FROM pg_constraint c WHERE c.conindid = candidate
    ) THEN
      RAISE EXCEPTION 'Index public.% is unexpected or supports a constraint', pair.candidate_name;
    END IF;

    EXECUTE format('DROP INDEX public.%I RESTRICT', pair.candidate_name);
  END LOOP;

  PERFORM set_config('lock_timeout', previous_lock_timeout, true);
END
$migration$;

-- Rollback, if needed:
-- CREATE INDEX idx_mitigation_history_session ON public.mitigation_history USING btree (session_id);
-- CREATE INDEX idx_tool_access_user_tool ON public.tool_access USING btree (user_id, tool_id);
-- CREATE INDEX idx_user_responses_session_question ON public.user_responses USING btree (session_id, question_id);
