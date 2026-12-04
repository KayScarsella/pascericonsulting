"use client"

import dynamic from "next/dynamic"
import type { ComponentProps } from "react"
import { Button } from "@/components/ui/button"

const ExportAnalysisPdfButton = dynamic(
  () =>
    import("@/components/ExportAnalysisPdfButton").then((mod) => ({
      default: mod.ExportAnalysisPdfButton,
    })),
  {
    ssr: false,
    loading: () => (
      <Button type="button" variant="outline" disabled className="gap-2">
        Caricamento export PDF…
      </Button>
    ),
  }
)

export type RisultatoPdfButtonProps = ComponentProps<typeof ExportAnalysisPdfButton>

/** Shared lazy wrapper around ExportAnalysisPdfButton (EUDR + Timber). */
export function RisultatoPdfButton(props: RisultatoPdfButtonProps) {
  return <ExportAnalysisPdfButton {...props} />
}
