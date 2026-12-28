'use client'

// MBM-403 Phase 2: money still owed between the business's own accounts.
// Hidden when nothing is owed; amber after 7 days, red after 14.

import { useEffect, useState } from 'react'
import Link from 'next/link'

interface Summary { totalOutstanding: number; openCount: number; oldestDays: number; level: string }

export function InternalLoansCard({ businessId }: { businessId: string }) {
  const [s, setS] = useState<Summary | null>(null)

  useEffect(() => {
    let alive = true
    fetch(`/api/internal-loans?businessId=${encodeURIComponent(businessId)}&status=open`, { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (alive) setS(j?.data?.summary ?? null) })
      .catch(() => {})
    return () => { alive = false }
  }, [businessId])

  if (!s || s.openCount === 0) return null

  const cls = s.level === 'red'
    ? 'border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800'
    : s.level === 'amber'
      ? 'border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800'
      : 'border-blue-200 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-800'
  const fmt = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)

  return (
    <Link href="/expense-accounts/reports/internal-loans" className={`block rounded-lg border p-4 hover:shadow ${cls}`}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">🔁 Owed between this business&apos;s accounts</p>
          <p className="text-xs text-gray-600 dark:text-gray-400">
            {s.openCount} open loan{s.openCount === 1 ? '' : 's'} · oldest {s.oldestDays === 0 ? 'from today' : `${s.oldestDays} day${s.oldestDays === 1 ? '' : 's'}`}
            {s.level === 'red' ? ' — over 14 days' : s.level === 'amber' ? ' — over 7 days' : ''}
          </p>
        </div>
        <p className="text-xl font-bold text-gray-900 dark:text-gray-100">{fmt(s.totalOutstanding)}</p>
      </div>
    </Link>
  )
}
