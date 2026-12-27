"use client"

import { createContext, useContext, type ComponentProps, type ReactNode } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Card } from "@/components/ui/card"

type Prefetch = () => void

const PrefetchContext = createContext<Prefetch | null>(null)

function usePrefetch(href: string | null): Prefetch {
  const router = useRouter()
  return () => {
    if (href && href.startsWith("/") && !href.startsWith("//")) {
      router.prefetch(href)
    }
  }
}

export function LandingPrefetchCard({
  href,
  className,
  children,
}: {
  href: string | null
  className?: string
  children: ReactNode
}) {
  const prefetch = usePrefetch(href)
  return (
    <PrefetchContext.Provider value={prefetch}>
      <Card className={className} onMouseEnter={prefetch}>
        {children}
      </Card>
    </PrefetchContext.Provider>
  )
}

type LandingToolLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  href: string
}

export function LandingToolLink({
  href,
  onFocus,
  ...props
}: LandingToolLinkProps) {
  const prefetch = useContext(PrefetchContext)

  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onFocus={(event) => {
        onFocus?.(event)
        prefetch?.()
      }}
    />
  )
}
