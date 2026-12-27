import test from "node:test"
import assert from "node:assert/strict"
import type { SupabaseClient } from "@supabase/supabase-js"
import {
  aoiGeoJsonPath,
  aoiGeoJsonSessionPath,
  aoiMapRenderSessionPath,
  ddReportJsonPath,
  ddReportJsonSessionPath,
  ddRunBasePath,
  ddSessionFolderPath,
  mapSnapshotPath,
  metadataJsonPath,
} from "./storage/paths"
import { removePreviousDueDiligenceRuns } from "./storage/cleanupSessionRuns"

const RUN = "123e4567-e89b-42d3-a456-426614174000"
const SECOND_RUN = "223e4567-e89b-42d3-a456-426614174001"
const base = ddSessionFolderPath("u1", "s1")

function createStorage(initial: string[], options?: {
  missingIds?: boolean
  errorList?: string
}) {
  const objects = new Set(initial)
  const lists: string[] = []
  const removals: string[][] = []
  const client = {
    storage: {
      from(bucket: string) {
        assert.equal(bucket, "user-uploads")
        return {
          async list(prefix: string, { limit }: { limit: number }) {
            lists.push(prefix)
            if (options?.errorList === prefix) return { data: null, error: { message: "list error" } }
            const entries = new Map<string, { name: string; id?: string | null }>()
            for (const object of [...objects].sort()) {
              if (!object.startsWith(`${prefix}/`)) continue
              const rest = object.slice(prefix.length + 1)
              const slash = rest.indexOf("/")
              if (slash >= 0) {
                const name = rest.slice(0, slash)
                entries.set(name, { name, id: null })
              } else {
                entries.set(rest, { name: rest, id: `id:${object}` })
              }
            }
            const data = [...entries.values()].slice(0, limit).map((entry) =>
              options?.missingIds ? { name: entry.name } : entry
            )
            return { data, error: null }
          },
          async remove(paths: string[]) {
            removals.push([...paths])
            for (const path of paths) objects.delete(path)
            return { data: [], error: null }
          },
        }
      },
    },
  }
  return { client: client as unknown as SupabaseClient, objects, lists, removals }
}

test("removes current flat files without listing each file", async () => {
  const files = [
    aoiGeoJsonSessionPath("u1", "s1"),
    ddReportJsonSessionPath("u1", "s1"),
    aoiMapRenderSessionPath("u1", "s1"),
    `${base}/aoi-upload-staging.geojson`,
  ]
  const other = ddReportJsonSessionPath("u1", "s2")
  const storage = createStorage([...files, other])

  await removePreviousDueDiligenceRuns(storage.client, "u1", "s1")

  assert.deepEqual(storage.lists, [base])
  assert.deepEqual(storage.removals.flat().sort(), [...files].sort())
  assert.deepEqual([...storage.objects], [other])
})

test("lists only legacy folders in mixed current and legacy storage", async () => {
  const legacy = [
    aoiGeoJsonPath("u1", "s1", RUN),
    metadataJsonPath("u1", "s1", RUN),
    ddReportJsonPath("u1", "s1", RUN),
    mapSnapshotPath("u1", "s1", RUN),
    ddReportJsonPath("u1", "s1", SECOND_RUN),
    `${base}/other-folder/file.json`,
  ]
  const current = ddReportJsonSessionPath("u1", "s1")
  const otherUser = ddReportJsonPath("u2", "s1", RUN)
  const storage = createStorage([current, ...legacy, otherUser])

  await removePreviousDueDiligenceRuns(storage.client, "u1", "s1")

  assert.deepEqual(storage.lists.sort(), [
    base,
    ddRunBasePath("u1", "s1", RUN),
    ddRunBasePath("u1", "s1", SECOND_RUN),
    `${base}/other-folder`,
  ].sort())
  assert.deepEqual(storage.removals.flat().sort(), [current, ...legacy].sort())
  assert.deepEqual([...storage.objects], [otherUser])
})

test("falls back to listing entries when storage omits id", async () => {
  const files = [ddReportJsonSessionPath("u1", "s1"), ddReportJsonPath("u1", "s1", RUN)]
  const storage = createStorage(files, { missingIds: true })

  await removePreviousDueDiligenceRuns(storage.client, "u1", "s1")

  assert.deepEqual(storage.lists.sort(), [
    base,
    ddReportJsonSessionPath("u1", "s1"),
    ddRunBasePath("u1", "s1", RUN),
  ].sort())
  assert.equal(storage.objects.size, 0)
})

test("removes files in chunks of 50", async () => {
  const files = Array.from({ length: 120 }, (_, i) => `${base}/file-${String(i).padStart(3, "0")}.json`)
  const storage = createStorage(files)

  await removePreviousDueDiligenceRuns(storage.client, "u1", "s1")

  assert.deepEqual(storage.removals.map((chunk) => chunk.length), [50, 50, 20])
  assert.equal(storage.objects.size, 0)
})

test("handles empty storage and listing errors", async () => {
  const empty = createStorage([])
  await removePreviousDueDiligenceRuns(empty.client, "u1", "s1")
  assert.deepEqual(empty.lists, [base])
  assert.deepEqual(empty.removals, [])

  const legacy = ddReportJsonPath("u1", "s1", RUN)
  const current = ddReportJsonSessionPath("u1", "s1")
  const rootError = createStorage([legacy, current], { errorList: base })
  await removePreviousDueDiligenceRuns(rootError.client, "u1", "s1")
  assert.deepEqual(rootError.removals, [])

  const folderError = createStorage([legacy, current], { errorList: ddRunBasePath("u1", "s1", RUN) })
  await removePreviousDueDiligenceRuns(folderError.client, "u1", "s1")
  assert.deepEqual([...folderError.objects], [legacy])
})
