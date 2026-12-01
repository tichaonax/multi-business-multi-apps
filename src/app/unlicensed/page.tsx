'use client'

/**
 * MBM-384 phase 4: where server.ts sends a page request for a module the
 * organization isn't licensed for (/unlicensed?module=<key>).
 */
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { MODULES } from '@/lib/licensing/modules'

function Message() {
  const key = useSearchParams()?.get('module') || ''
  const mod = MODULES.find(m => m.key === key)
  const system = key === 'system'
  return (
    <div className="max-w-xl mx-auto mt-16 p-6 card text-center space-y-3">
      <div className="text-4xl">🔒</div>
      <h1 className="text-xl font-semibold text-primary">
        {system ? 'For the system administrator only' : `${mod?.name ?? 'This module'} isn't part of your organization's licence`}
      </h1>
      <p className="text-secondary text-sm">
        {system
          ? 'This page is part of the system tools and is not available inside an organization.'
          : `${mod?.description ? mod.description + '. ' : ''}Ask your administrator if your organization needs it. Nothing has been deleted: if the licence is renewed, everything is back as it was.`}
      </p>
      <Link href="/dashboard" className="btn-primary inline-block">Back to the dashboard</Link>
    </div>
  )
}

export default function UnlicensedPage() {
  return <Suspense fallback={null}><Message /></Suspense>
}
