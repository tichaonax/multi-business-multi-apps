'use client'

/**
 * MBM-384 phase 4: the organization's licence states on the client (menu,
 * Find a page, grace warning). One request shared by every caller, renewed
 * every 5 minutes. Until it answers (or with no organizations yet) nothing is
 * hidden — the server refuses unlicensed calls anyway.
 */
import { useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import { missingModuleForPath } from '@/lib/licensing/modules'

export interface OrganizationLicences {
  enforced: boolean
  states: Record<string, 'ON' | 'GRACE' | 'OFF'>
  grace: { key: string; name: string; graceEndsAt: string }[]
}

const NONE: OrganizationLicences = { enforced: false, states: {}, grace: [] }
let shared: { at: number; data: OrganizationLicences; pending?: Promise<OrganizationLicences> } | null = null
const listeners = new Set<(d: OrganizationLicences) => void>()

function load(force = false): Promise<OrganizationLicences> {
  if (shared?.pending) return shared.pending
  if (!force && shared && Date.now() - shared.at < 5 * 60_000) return Promise.resolve(shared.data)
  const pending = fetch('/api/organization/licences')
    .then(r => (r.ok ? r.json() : NONE))
    .catch(() => NONE)
    .then((data: OrganizationLicences) => {
      shared = { at: Date.now(), data }
      listeners.forEach(l => l(data))
      return data
    })
  shared = { at: shared?.at ?? 0, data: shared?.data ?? NONE, pending }
  return pending
}

export function useOrganizationLicences(): OrganizationLicences & { pathLicensed: (path: string) => boolean } {
  const { status } = useSession()
  const [data, setData] = useState<OrganizationLicences>(shared?.data ?? NONE)
  useEffect(() => {
    if (status !== 'authenticated') return
    listeners.add(setData)
    load().then(setData)
    return () => { listeners.delete(setData) }
  }, [status])
  const pathLicensed = (path: string) => !data.enforced || !missingModuleForPath(path, data.states)
  return { ...data, pathLicensed }
}
