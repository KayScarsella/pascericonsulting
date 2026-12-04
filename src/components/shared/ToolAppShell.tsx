import { Suspense, type ReactNode } from "react"
import { getToolAccess } from "@core/rbac/tool-auth"
import { getToolImpersonation } from "@core/rbac/tool-impersonation"
import { ToolImpersonationBanner } from "@/components/admin/ToolImpersonationBanner"
import { ToolNavbar, type NavItem } from "@/components/ui/topBar"

export type ToolAppShellProps = {
  toolId: string
  toolName: string
  basePath: string
  navItems: NavItem[]
  /** Outer shell background, e.g. `bg-slate-50` or `bg-[#faf8f4]`. */
  bgClassName?: string
  children: ReactNode
  /**
   * When true, wraps navbar + impersonation banner in Suspense
   * (preserves EUDR streaming skeleton behavior).
   */
  suspenseChrome?: boolean
}

function ToolNavSkeleton() {
  return (
    <div
      className="sticky top-0 z-40 h-16 w-full border-b border-slate-200 bg-white"
      aria-hidden
    />
  )
}

async function loadToolChrome(toolId: string) {
  const [{ role }, impersonation] = await Promise.all([
    getToolAccess(toolId),
    getToolImpersonation(toolId),
  ])
  const targetLabel =
    impersonation?.targetFullName?.trim() ||
    impersonation?.targetEmail?.trim() ||
    "utente selezionato"
  return { role, impersonation, targetLabel }
}

function ToolChromeView({
  toolId,
  toolName,
  basePath,
  navItems,
  role,
  impersonation,
  targetLabel,
}: {
  toolId: string
  toolName: string
  basePath: string
  navItems: NavItem[]
  role: string
  impersonation: Awaited<ReturnType<typeof getToolImpersonation>>
  targetLabel: string
}) {
  return (
    <>
      <ToolNavbar
        toolName={toolName}
        basePath={basePath}
        userRole={role}
        items={navItems}
      />
      {impersonation ? (
        <ToolImpersonationBanner toolId={toolId} targetLabel={targetLabel} />
      ) : null}
    </>
  )
}

async function ToolChromeAsync({
  toolId,
  toolName,
  basePath,
  navItems,
}: Pick<ToolAppShellProps, "toolId" | "toolName" | "basePath" | "navItems">) {
  const chrome = await loadToolChrome(toolId)
  return (
    <ToolChromeView
      toolId={toolId}
      toolName={toolName}
      basePath={basePath}
      navItems={navItems}
      {...chrome}
    />
  )
}

/**
 * Shared chrome for assessment tools (EUDR / Timber): navbar, optional
 * impersonation banner, and main content frame. Tool-specific nav/copy stay
 * in the route layouts — do not force BoscoLog/FSC into this without a real fit.
 */
export async function ToolAppShell({
  toolId,
  toolName,
  basePath,
  navItems,
  bgClassName = "bg-slate-50",
  children,
  suspenseChrome = false,
}: ToolAppShellProps) {
  let chrome: ReactNode
  if (suspenseChrome) {
    chrome = (
      <Suspense fallback={<ToolNavSkeleton />}>
        <ToolChromeAsync
          toolId={toolId}
          toolName={toolName}
          basePath={basePath}
          navItems={navItems}
        />
      </Suspense>
    )
  } else {
    const data = await loadToolChrome(toolId)
    chrome = (
      <ToolChromeView
        toolId={toolId}
        toolName={toolName}
        basePath={basePath}
        navItems={navItems}
        {...data}
      />
    )
  }

  return (
    <div className={`flex min-h-screen flex-col ${bgClassName}`}>
      {chrome}
      <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8">
        {children}
      </main>
    </div>
  )
}
