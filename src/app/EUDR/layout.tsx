import { EUDR_TOOL_ID } from "@core/constants"
import { ToolAppShell } from "@/components/shared/ToolAppShell"
import type { NavItem } from "@/components/ui/topBar"

const EUDR_NAV_ITEMS: NavItem[] = [
  { label: 'Home', href: '', iconName: 'Home', minRole: 'standard' },
  { label: 'Documentazione', href: '/documentation', iconName: 'FileText', minRole: 'standard' },
  { label: 'Analisi Rischio', href: '/risk-analysis', iconName: 'ShieldAlert', minRole: 'premium' },
  { label: 'Cerca', href: '/search', iconName: 'Search', minRole: 'premium' },
  { label: 'Impostazioni', href: '/impostazioni', iconName: 'Settings', minRole: 'standard' },
  { label: 'Master', href: '/master', iconName: 'Database', minRole: 'admin' },
]

export default function EudrLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <ToolAppShell
      toolId={EUDR_TOOL_ID}
      toolName="EUDR"
      basePath="/EUDR"
      navItems={EUDR_NAV_ITEMS}
      bgClassName="bg-slate-50"
      suspenseChrome
    >
      {children}
    </ToolAppShell>
  )
}
