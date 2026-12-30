'use client'

// MBM-405: items customers asked for that the business doesn't stock, ranked by demand.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { CustomerRequestModal } from '@/components/pos/customer-request-modal'
import { REQUEST_STATUSES, STATUS_LABELS, STATUS_STYLE, type RequestStatus } from '@/lib/customer-requests-shared'

interface Row {
  id: string; description: string; details: string | null; status: RequestStatus
  customers: number; totalQuantity: number; timesAsked: number; waiting: number
  soonestExpected: string | null; lastRequested: string | null; firstRequested: string | null
  expiresAt: string | null; product: { id: string; name: string } | null
}

const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

export default function CustomerRequestsPage() {
  const { currentBusiness } = useBusinessPermissionsContext()
  const businessId = currentBusiness?.businessId
  const [rows, setRows] = useState<Row[]>([])
  const [canManage, setCanManage] = useState(false)
  const [status, setStatus] = useState('active')
  const [sort, setSort] = useState('customers')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    if (!businessId) return
    setLoading(true); setError('')
    try {
      const r = await fetch(`/api/customer-requests?businessId=${businessId}&status=${status}&sort=${sort}`)
      const j = await r.json()
      if (!r.ok) { setError(j.error || 'Could not load the requests'); setRows([]); return }
      setRows(j.data); setCanManage(!!j.canManage)
    } catch { setError('Could not load the requests') } finally { setLoading(false) }
  }, [businessId, status, sort])
  useEffect(() => { load() }, [load])

  const sel = 'px-2 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-primary'

  return (
    <ContentLayout title="🙋 Customer Requests" subtitle={`Items customers asked for that ${currentBusiness?.businessName ?? 'the business'} doesn't stock, most wanted first`}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm text-secondary">Show
            <select value={status} onChange={e => setStatus(e.target.value)} className={`${sel} ml-1`}>
              <option value="active">Still open</option>
              <option value="all">All</option>
              {REQUEST_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </select>
          </label>
          <label className="text-sm text-secondary">Sort by
            <select value={sort} onChange={e => setSort(e.target.value)} className={`${sel} ml-1`}>
              <option value="customers">Most customers</option>
              <option value="quantity">Total quantity</option>
              <option value="expected">Soonest they'd buy</option>
              <option value="recent">Most recently asked</option>
              <option value="status">Status</option>
            </select>
          </label>
          <div className="ml-auto flex gap-2">
            {canManage && <Link href="/customer-requests/report" className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary hover:bg-gray-50 dark:hover:bg-gray-800">📊 Report</Link>}
            {businessId && <button onClick={() => setAdding(true)} className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium">+ New request</button>}
          </div>
        </div>

        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-900 text-xs uppercase text-secondary">
              <tr>
                <th className="px-3 py-2 text-left">Item</th>
                <th className="px-3 py-2 text-right">Customers</th>
                <th className="px-3 py-2 text-right">Quantity</th>
                <th className="px-3 py-2 text-left">Soonest they&apos;d buy</th>
                <th className="px-3 py-2 text-left">Last asked</th>
                <th className="px-3 py-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {loading ? (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-secondary">Loading…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-secondary">No requests here yet. On the POS, press 🙋 Customer Request when someone asks for an item we don&apos;t have.</td></tr>
              ) : rows.map(r => (
                <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                  <td className="px-3 py-2">
                    <Link href={`/customer-requests/${r.id}`} className="font-medium text-blue-700 dark:text-blue-300 hover:underline">{r.description}</Link>
                    {r.details && <span className="text-secondary"> · {r.details}</span>}
                    {r.product && <div className="text-xs text-green-700 dark:text-green-400">📦 {r.product.name}</div>}
                    {r.expiresAt && <div className="text-[11px] text-secondary">expires {day(r.expiresAt)} unless ordered or asked for again</div>}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold text-primary">{r.customers}{r.timesAsked > r.customers && <span className="text-xs font-normal text-secondary"> ({r.timesAsked}×)</span>}</td>
                  <td className="px-3 py-2 text-right text-primary">{r.totalQuantity}</td>
                  <td className="px-3 py-2 text-primary">{day(r.soonestExpected)}</td>
                  <td className="px-3 py-2 text-primary">{day(r.lastRequested)}</td>
                  <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLE[r.status]}`}>{STATUS_LABELS[r.status]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!canManage && rows.length > 0 && <p className="text-xs text-secondary">Customer names and phone numbers are shown to managers (Manage Customer Requests).</p>}
      </div>
      {adding && businessId && <CustomerRequestModal businessId={businessId} onClose={() => { setAdding(false); load() }} />}
    </ContentLayout>
  )
}
