import { createServiceRoleClient } from "@infra/supabase/admin"
import {
  getCachedEudrSections,
  getCachedEudrSessionResponses,
  touchEudrResponses,
  type EudrCachedResponse,
  type EudrCachedSection,
} from "./eudr-cache"

type AllowedLookupTable = "country" | "eu_products" | "documents" | "species" | "suppliers"

const ALLOWED_LOOKUP_TABLES: ReadonlySet<string> = new Set([
  "country",
  "eu_products",
  "documents",
  "species",
  "suppliers",
])

export type EudrResolvedOption = {
  label: string
  value: string
  extra?: Record<string, unknown>
}

export type EudrSectionListPayload = {
  sections: EudrCachedSection[]
  responses: EudrCachedResponse[]
  /** Selected async_select options keyed by question id (seed AsyncSelect; no UUID flash). */
  resolvedOptionsByQuestionId: Record<string, EudrResolvedOption[]>
  /** supplier id → name for supplier_manager fields. */
  resolvedSupplierNames: Record<string, string>
}

type DynamicTableClient = {
  from: (table: string) => {
    select: (columns: string) => {
      in: (
        column: string,
        values: string[]
      ) => Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>
    }
  }
}

function isValidColumn(col: string) {
  return /^[a-zA-Z0-9_]+$/.test(col)
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function parseAnswerIds(raw: string | null | undefined): string[] {
  if (!raw) return []
  return String(raw)
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
}

function buildLookupLabel(table: AllowedLookupTable, labelCol: string, row: Record<string, unknown>) {
  if (table === "species" && labelCol === "common_name") {
    const common = String(row.common_name ?? "").trim()
    const scientific = String(row.scientific_name ?? "").trim()
    if (common && scientific) return `${common} - ${scientific}`
    return common || scientific || ""
  }
  return String(row[labelCol] ?? "").trim()
}

async function loadFreshSessionResponses(sessionId: string): Promise<EudrCachedResponse[]> {
  const supabase = createServiceRoleClient()
  const { data, error } = await supabase
    .from("user_responses")
    .select("question_id, answer_text, answer_json, file_path")
    .eq("session_id", sessionId)
  if (error) throw error
  return data ?? []
}

type AsyncBucket = {
  table: AllowedLookupTable
  labelCol: string
  valueCol: string
  extraCols: string[]
  ids: Set<string>
  questionIds: Set<string>
}

function collectAsyncBuckets(
  sections: EudrCachedSection[],
  answersByQuestion: Map<string, string | null>
): AsyncBucket[] {
  const byKey = new Map<string, AsyncBucket>()

  for (const section of sections) {
    for (const question of section.questions) {
      if (question.type !== "async_select") continue
      const config = (question.config ?? {}) as {
        source_table?: string
        source_label_col?: string
        source_value_col?: string
        source_extra_cols?: string[]
      }
      const table = config.source_table
      if (!table || !ALLOWED_LOOKUP_TABLES.has(table)) continue

      const ids = parseAnswerIds(answersByQuestion.get(question.id) ?? null)
      if (ids.length === 0) continue

      const labelCol = config.source_label_col || "name"
      const valueCol = config.source_value_col || "id"
      if (!isValidColumn(labelCol) || !isValidColumn(valueCol)) continue

      const extraCols = (config.source_extra_cols || []).filter(isValidColumn)
      const key = `${table}|${labelCol}|${valueCol}|${extraCols.join(",")}`
      let bucket = byKey.get(key)
      if (!bucket) {
        bucket = {
          table: table as AllowedLookupTable,
          labelCol,
          valueCol,
          extraCols,
          ids: new Set(),
          questionIds: new Set(),
        }
        byKey.set(key, bucket)
      }
      for (const id of ids) bucket.ids.add(id)
      bucket.questionIds.add(question.id)
    }
  }

  return [...byKey.values()]
}

function collectSupplierIds(
  sections: EudrCachedSection[],
  answersByQuestion: Map<string, string | null>
): { ids: string[]; questionIds: string[] } {
  const ids = new Set<string>()
  const questionIds: string[] = []
  for (const section of sections) {
    for (const question of section.questions) {
      if (question.type !== "supplier_manager") continue
      const id = (answersByQuestion.get(question.id) ?? "").trim()
      if (!id) continue
      ids.add(id)
      questionIds.push(question.id)
    }
  }
  return { ids: [...ids], questionIds }
}

async function resolveAsyncBuckets(
  buckets: AsyncBucket[]
): Promise<Map<string, EudrResolvedOption>> {
  const supabase = createServiceRoleClient() as unknown as DynamicTableClient
  const byValueKey = new Map<string, EudrResolvedOption>()

  await Promise.all(
    buckets.map(async (bucket) => {
      const selectCols = new Set<string>([bucket.labelCol, bucket.valueCol, ...bucket.extraCols])
      if (bucket.table === "species") selectCols.add("scientific_name")

      for (const idsChunk of chunk([...bucket.ids], 500)) {
        const { data, error } = await supabase
          .from(bucket.table)
          .select([...selectCols].join(", "))
          .in(bucket.valueCol, idsChunk)
        if (error || !data) continue

        for (const row of data) {
          const value = String(row[bucket.valueCol] ?? "")
          if (!value) continue
          const extra: Record<string, unknown> = {}
          for (const col of bucket.extraCols) extra[col] = row[col]
          if (bucket.table === "species" && row.scientific_name != null) {
            extra.scientific_name = row.scientific_name
          }
          const option: EudrResolvedOption = {
            label: buildLookupLabel(bucket.table, bucket.labelCol, row),
            value,
            extra: Object.keys(extra).length > 0 ? extra : undefined,
          }
          byValueKey.set(`${bucket.table}|${bucket.valueCol}|${value}`, option)
        }
      }
    })
  )

  return byValueKey
}

function mapResolvedOptionsToQuestions(
  sections: EudrCachedSection[],
  answersByQuestion: Map<string, string | null>,
  optionsByValueKey: Map<string, EudrResolvedOption>
): Record<string, EudrResolvedOption[]> {
  const out: Record<string, EudrResolvedOption[]> = {}

  for (const section of sections) {
    for (const question of section.questions) {
      if (question.type !== "async_select") continue
      const config = (question.config ?? {}) as {
        source_table?: string
        source_value_col?: string
      }
      const table = config.source_table
      if (!table || !ALLOWED_LOOKUP_TABLES.has(table)) continue
      const valueCol = config.source_value_col || "id"
      const ids = parseAnswerIds(answersByQuestion.get(question.id) ?? null)
      if (ids.length === 0) continue

      const options: EudrResolvedOption[] = []
      for (const id of ids) {
        const option = optionsByValueKey.get(`${table}|${valueCol}|${id}`)
        if (option) options.push(option)
      }
      if (options.length > 0) out[question.id] = options
    }
  }

  return out
}

/**
 * One server payload for EUDR SectionList pages: catalog + answers + resolved
 * display labels for UUID-backed fields (async_select / supplier).
 */
export async function getEudrSectionListPayload(
  groups: readonly string[],
  sessionId: string,
  opts?: { freshResponses?: boolean }
): Promise<EudrSectionListPayload> {
  const sectionsPromise = getCachedEudrSections(groups)
  if (opts?.freshResponses) touchEudrResponses(sessionId)
  const responsesPromise = opts?.freshResponses
    ? loadFreshSessionResponses(sessionId)
    : getCachedEudrSessionResponses(sessionId)

  const [sections, responses] = await Promise.all([sectionsPromise, responsesPromise])

  const answersByQuestion = new Map<string, string | null>()
  for (const row of responses) {
    answersByQuestion.set(row.question_id, row.answer_text)
  }

  const asyncBuckets = collectAsyncBuckets(sections, answersByQuestion)
  const supplierCollect = collectSupplierIds(sections, answersByQuestion)

  const [optionsByValueKey, supplierRows] = await Promise.all([
    resolveAsyncBuckets(asyncBuckets),
    supplierCollect.ids.length > 0
      ? createServiceRoleClient()
          .from("suppliers")
          .select("id, name")
          .in("id", supplierCollect.ids)
      : Promise.resolve({ data: [] as { id: string; name: string | null }[] | null }),
  ])

  const resolvedSupplierNames: Record<string, string> = {}
  for (const row of supplierRows.data || []) {
    const name = String(row.name ?? "").trim()
    if (name) resolvedSupplierNames[row.id] = name
  }

  return {
    sections,
    responses,
    resolvedOptionsByQuestionId: mapResolvedOptionsToQuestions(
      sections,
      answersByQuestion,
      optionsByValueKey
    ),
    resolvedSupplierNames,
  }
}
