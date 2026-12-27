import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '@core/types/supabase'
import { EUDR_TOOL_ID } from '@core/constants'
import {
  EUDR_DDS_REQUIRED_QUESTION_IDS,
} from '@/lib/eudr-question-ids'
import {
  buildEudrOutcomeDescription,
  determineEudrDdsType,
  parseEudrChainComplexity,
  type EudrDdsDeterminationInput,
} from '@/lib/eudr-dds-determination'
import type { EudrDdsType } from '@core/types/session'
import type { RiskCalculationResult } from '@/lib/eudr-risk-calculator'
import type { DdLastRunSnapshot } from '@/features/eudr-due-diligence/aoiRiskGate'

export type EudrDdsResponseMaps = {
  answersMap: Record<string, string | null>
  answersJsonMap: Record<string, unknown>
}

function distinctPaeseIdsFromGrid(answerJson: unknown): string[] {
  if (!Array.isArray(answerJson)) return []
  const ids = new Set<string>()
  for (const item of answerJson) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const paesiStr = String((item as Record<string, Json>).paesi_id || '')
    paesiStr
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .forEach((id) => ids.add(id))
  }
  return [...ids]
}

/**
 * Collect DDS inputs from the root/parent verifica session.
 * Country count/risks come only from the Specie–Paesi grid (the standalone
 * "numero paesi" question was deleted; do not resurrect it via text search).
 */
export async function collectEudrDdsInputs(
  supabase: SupabaseClient<Database>,
  parentSessionId: string,
  opts: {
    isRiskTrascurabile: boolean
    aoiGateTriggered?: boolean
    /** Answers already loaded for this request. Skips the user_responses read. */
    responses?: EudrDdsResponseMaps
  }
): Promise<Pick<
  EudrDdsDeterminationInput,
  'chainComplexity' | 'countryCount' | 'countryRiskCodes' | 'isRiskTrascurabile' | 'aoiGateTriggered'
>> {
  const questionIds = [
    EUDR_DDS_REQUIRED_QUESTION_IDS.SPEC_PAESE_GRID,
    EUDR_DDS_REQUIRED_QUESTION_IDS.CHAIN_COMPLEXITY,
  ]

  const responses = opts.responses
    ? questionIds.map((questionId) => ({
        question_id: questionId,
        answer_text: opts.responses?.answersMap[questionId] ?? null,
        answer_json: opts.responses?.answersJsonMap[questionId] ?? null,
      }))
    : (
        await supabase
          .from('user_responses')
          .select('question_id, answer_text, answer_json')
          .eq('session_id', parentSessionId)
          .in('question_id', questionIds)
      ).data

  const gridRow = responses?.find(
    (r) => r.question_id === EUDR_DDS_REQUIRED_QUESTION_IDS.SPEC_PAESE_GRID
  )
  const gridPaeseIds = distinctPaeseIdsFromGrid(gridRow?.answer_json)
  const countryCount = gridPaeseIds.length

  const chainRow = responses?.find(
    (r) => r.question_id === EUDR_DDS_REQUIRED_QUESTION_IDS.CHAIN_COMPLEXITY
  )
  const chainComplexity = parseEudrChainComplexity(chainRow?.answer_text)

  let countryRiskCodes: string[] = []
  if (gridPaeseIds.length > 0) {
    const { data: countries } = await supabase
      .from('country')
      .select('id, country_risk')
      .in('id', gridPaeseIds)

    countryRiskCodes = (countries || [])
      .map((c) => (c.country_risk ? String(c.country_risk) : ''))
      .filter(Boolean)
  }

  return {
    chainComplexity,
    countryCount,
    countryRiskCodes,
    isRiskTrascurabile: opts.isRiskTrascurabile,
    aoiGateTriggered: opts.aoiGateTriggered,
  }
}

/** Resolve parent session id for an analisi_finale child (falls back to self). */
export async function resolveEudrParentSessionId(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  parentSessionId: string | null
): Promise<string> {
  if (parentSessionId) return parentSessionId
  const { data } = await supabase
    .from('assessment_sessions')
    .select('id')
    .eq('id', sessionId)
    .eq('tool_id', EUDR_TOOL_ID)
    .maybeSingle()
  return data?.id ?? sessionId
}

export type EudrDdsOutcome = {
  ddsType: EudrDdsType
  outcomeDescription: string
  ddsInputs: Pick<
    EudrDdsDeterminationInput,
    'chainComplexity' | 'countryCount' | 'countryRiskCodes'
  >
}

/** Load DDS inputs that depend only on the session and its answers. */
export async function loadEudrDdsInputs(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  parentSessionId: string | null,
  responses: EudrDdsResponseMaps
): Promise<EudrDdsOutcome['ddsInputs']> {
  const rootId = await resolveEudrParentSessionId(supabase, sessionId, parentSessionId)
  const { chainComplexity, countryCount, countryRiskCodes } = await collectEudrDdsInputs(
    supabase,
    rootId,
    { isRiskTrascurabile: false, responses }
  )
  return { chainComplexity, countryCount, countryRiskCodes }
}

export async function computeEudrDdsOutcome(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  parentSessionId: string | null,
  riskResult: RiskCalculationResult,
  ddLastRun?: DdLastRunSnapshot,
  options?: {
    aoiMitigated?: boolean
    responses?: EudrDdsResponseMaps
    preloadedInputs?: EudrDdsOutcome['ddsInputs']
  }
): Promise<EudrDdsOutcome> {
  const isRiskTrascurabile = riskResult.outcome === 'accettabile'
  const aoiGateTriggered =
    Boolean(ddLastRun?.triggers_non_accettabile) && options?.aoiMitigated !== true
  let ddsInputs: EudrDdsDeterminationInput
  if (options?.preloadedInputs) {
    ddsInputs = { ...options.preloadedInputs, isRiskTrascurabile, aoiGateTriggered }
  } else {
    const rootId = await resolveEudrParentSessionId(supabase, sessionId, parentSessionId)
    ddsInputs = await collectEudrDdsInputs(supabase, rootId, {
      isRiskTrascurabile,
      aoiGateTriggered,
      responses: options?.responses,
    })
  }
  const ddsType = determineEudrDdsType(ddsInputs)
  const outcomeDescription = buildEudrOutcomeDescription(
    riskResult.outcomeDescription,
    ddsType,
    isRiskTrascurabile
  )
  return {
    ddsType,
    outcomeDescription,
    ddsInputs: {
      chainComplexity: ddsInputs.chainComplexity,
      countryCount: ddsInputs.countryCount,
      countryRiskCodes: ddsInputs.countryRiskCodes,
    },
  }
}
