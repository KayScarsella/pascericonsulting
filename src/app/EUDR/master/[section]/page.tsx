import { getToolAccess } from '@core/rbac/tool-auth'
import { EUDR_TOOL_ID } from '@core/constants'
import { redirect, notFound } from 'next/navigation'
import { getToolUsersForAdminPaginated } from '@/actions/users'
import { listSpeciesPaginated, listCountriesPaginated } from '@/actions/master-data'
import { listNotificationsPaginated } from '@/actions/notifications'
import { getEmailSupervisionForTool } from '@/actions/email-supervision'
import { EmailSupervisionSection } from '@/components/admin/EmailSupervisionSection'
import type { MasterSection } from '@/components/admin/MasterSectionClient'
import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { parsePageParam, parseSearchParam, parseSortDirParam } from '@core/table-query'

const VALID_SECTIONS: readonly MasterSection[] = [
  'users',
  'email-supervision',
  'species',
  'countries',
  'notifications',
]
const PAGE_SIZE = 25
const SPECIES_SORT_FIELDS = ['scientific_name', 'common_name', 'cites'] as const
const COUNTRY_SORT_FIELDS = [
  'country_name',
  'extra_eu',
  'conflicts',
  'sanction',
  'corruption_code',
  'country_risk',
  'fao',
  'cpi_23',
  'cpi_24',
  'cpi_25',
] as const
const NOTIFICATION_SORT_FIELDS = ['created_at', 'title', 'expires_at', 'is_active'] as const

function isOneOf<T extends readonly string[]>(value: string | undefined, options: T): value is T[number] {
  return Boolean(value && options.includes(value as T[number]))
}

export default async function MasterSectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { section } = await params
  if (!VALID_SECTIONS.includes(section as MasterSection)) {
    notFound()
  }
  const { role } = await getToolAccess(EUDR_TOOL_ID)
  if (role !== 'admin') redirect('/landingPage')

  const sp = await searchParams
  const page = parsePageParam(sp.page, 1)
  const q = parseSearchParam(sp.q)
  const sort = (sp.sort as string) || undefined
  const dir = parseSortDirParam(sp.dir)

  let usersRes: Awaited<ReturnType<typeof getToolUsersForAdminPaginated>> | null = null
  let speciesRes: Awaited<ReturnType<typeof listSpeciesPaginated>> | null = null
  let countriesRes: Awaited<ReturnType<typeof listCountriesPaginated>> | null = null
  let notificationsRes: Awaited<ReturnType<typeof listNotificationsPaginated>> | null = null
  let emailSupervisionRes: Awaited<ReturnType<typeof getEmailSupervisionForTool>> | null = null

  if (section === 'users') {
    usersRes = await getToolUsersForAdminPaginated(EUDR_TOOL_ID, page, PAGE_SIZE, { q })
  } else if (section === 'species') {
    speciesRes = await listSpeciesPaginated(EUDR_TOOL_ID, page, PAGE_SIZE, {
      q,
      sort: isOneOf(sort, SPECIES_SORT_FIELDS) ? sort : undefined,
      dir,
    })
  } else if (section === 'countries') {
    countriesRes = await listCountriesPaginated(EUDR_TOOL_ID, page, PAGE_SIZE, {
      q,
      sort: isOneOf(sort, COUNTRY_SORT_FIELDS) ? sort : undefined,
      dir,
    })
  } else if (section === 'notifications') {
    notificationsRes = await listNotificationsPaginated(EUDR_TOOL_ID, page, PAGE_SIZE, {
      q,
      sort: isOneOf(sort, NOTIFICATION_SORT_FIELDS) ? sort : undefined,
      dir,
    })
  } else if (section === 'email-supervision') {
    emailSupervisionRes = await getEmailSupervisionForTool(EUDR_TOOL_ID, page, PAGE_SIZE, { q })
  }

  const error =
    usersRes?.error ??
    speciesRes?.error ??
    countriesRes?.error ??
    notificationsRes?.error ??
    emailSupervisionRes?.error
  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">
        Errore: {error}
      </div>
    )
  }

  const totalCount =
    usersRes?.totalCount ??
    speciesRes?.totalCount ??
    countriesRes?.totalCount ??
    notificationsRes?.totalCount ??
    emailSupervisionRes?.totalCount ??
    0
  const totalPages = Math.ceil(totalCount / PAGE_SIZE) || 1
  const basePath = `/EUDR/master/${section}`

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" asChild>
        <Link href="/EUDR/master" className="gap-1">
          <ChevronLeft className="h-4 w-4" /> Master
        </Link>
      </Button>
      {section === 'email-supervision' ? (
        <EmailSupervisionSection
          data={emailSupervisionRes?.data ?? []}
          page={page}
          totalPages={totalPages}
          basePath={basePath}
          resendConfigured={emailSupervisionRes?.resendConfigured ?? false}
          toolId={EUDR_TOOL_ID}
          needsResendTotalCount={emailSupervisionRes?.needsResendTotalCount ?? 0}
          totalUserCount={emailSupervisionRes?.totalCount ?? 0}
        />
      ) : (
        <MasterSectionLoader
          section={section as MasterSection}
          usersData={section === 'users' ? (usersRes?.data ?? null) : undefined}
          speciesData={section === 'species' ? (speciesRes?.data ?? null) : undefined}
          countriesData={section === 'countries' ? (countriesRes?.data ?? null) : undefined}
          notificationsData={section === 'notifications' ? (notificationsRes?.data ?? null) : undefined}
          page={page}
          totalPages={totalPages}
          basePath={basePath}
        />
      )}
    </div>
  )
}

async function MasterSectionLoader({
  section,
  usersData,
  speciesData,
  countriesData,
  notificationsData,
  page,
  totalPages,
  basePath,
}: {
  section: MasterSection
  usersData?: Awaited<ReturnType<typeof getToolUsersForAdminPaginated>>['data']
  speciesData?: Awaited<ReturnType<typeof listSpeciesPaginated>>['data']
  countriesData?: Awaited<ReturnType<typeof listCountriesPaginated>>['data']
  notificationsData?: Awaited<ReturnType<typeof listNotificationsPaginated>>['data']
  page: number
  totalPages: number
  basePath: string
}) {
  const { MasterSectionClient } = await import('@/components/admin/MasterSectionClient')
  return (
    <MasterSectionClient
      section={section}
      toolId={EUDR_TOOL_ID}
      usersData={usersData}
      speciesData={speciesData}
      countriesData={countriesData}
      notificationsData={notificationsData}
      page={page}
      totalPages={totalPages}
      basePath={basePath}
    />
  )
}
