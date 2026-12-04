import { FscSuppliersListView } from '@/components/cloud-fsc/partners/FscSuppliersListView'
import { getToolAccess } from '@core/rbac/tool-auth'
import { CLOUD_FSC_TOOL_ID } from '@core/constants'

type PageProps = {
  searchParams: Promise<{ q?: string; status?: string }>
}

export default async function FornitoriPage({ searchParams }: PageProps) {
  await getToolAccess(CLOUD_FSC_TOOL_ID)
  const params = await searchParams
  return <FscSuppliersListView searchParams={params} />
}
