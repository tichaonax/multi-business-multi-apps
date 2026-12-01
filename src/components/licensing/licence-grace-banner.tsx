'use client'

/**
 * MBM-384 phase 4: a module's licence has ended or been suspended — it keeps
 * working for 14 days, then switches off (data kept). Everyone in the
 * organization sees this until then; it can be hidden for the browser session.
 */
import { useEffect, useState } from 'react'
import { useOrganizationLicences } from '@/hooks/use-organization-licences'

const KEY = 'mbm:licence-grace-hidden'

export function LicenceGraceBanner() {
  const { grace } = useOrganizationLicences()
  const [hidden, setHidden] = useState<string | null>(null)
  useEffect(() => { try { setHidden(sessionStorage.getItem(KEY)) } catch { /* storage unavailable */ } }, [])
  const signature = grace.map(g => `${g.key}:${g.graceEndsAt}`).join(',')
  if (!grace.length || hidden === signature) return null
  const hide = () => { try { sessionStorage.setItem(KEY, signature) } catch { /* storage unavailable */ } setHidden(signature) }
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return (
    <div className="w-full bg-amber-100 dark:bg-amber-900 text-amber-900 dark:text-amber-100 text-sm px-4 py-2 flex items-start gap-3 border-b border-amber-300 dark:border-amber-700">
      <span aria-hidden>⚠️</span>
      <div className="flex-1">
        {grace.map(g => (
          <div key={g.key}>
            <strong>{g.name}</strong>: the licence has ended. It keeps working until <strong>{day(g.graceEndsAt)}</strong>, then switches off (nothing is deleted). Ask your administrator to renew it.
          </div>
        ))}
      </div>
      <button onClick={hide} className="underline shrink-0">Hide</button>
    </div>
  )
}
