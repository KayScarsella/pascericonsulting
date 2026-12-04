import { TIMBER_TOOL_ID } from "@core/constants"
import { ToolAppShell } from "@/components/shared/ToolAppShell"
import type { NavItem } from "@/components/ui/topBar"

const TIMBER_NAV_ITEMS: NavItem[] = [
  { label: 'Home', href: '', iconName: 'Home', minRole: 'standard' },
  { label: 'Analisi Rischio', href: '/risk-analysis', iconName: 'ShieldAlert', minRole: 'premium' },
  { label: 'Cerca', href: '/search', iconName: 'Search', minRole: 'premium' },
  { label: 'Documentazione', href: '/documentation', iconName: 'FileText', minRole: 'standard' },
  { label: 'Impostazioni', href: '/impostazioni', iconName: 'Settings', minRole: 'standard' },
  { label: 'Master', href: '/master', iconName: 'Database', minRole: 'admin' },
]

export default function TimberLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <ToolAppShell
      toolId={TIMBER_TOOL_ID}
      toolName="Timber Regulation"
      basePath="/timberRegulation"
      navItems={TIMBER_NAV_ITEMS}
      bgClassName="bg-[#faf8f4]"
    >
      {children}
    </ToolAppShell>
  )
}
