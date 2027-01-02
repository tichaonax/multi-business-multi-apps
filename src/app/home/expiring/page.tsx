'use client'

// MBM-408: Expiring — medicine (and anything else with an expiry date) that has expired or expires soon, with where it is kept.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import { useHomeBusiness, NotHome, inputCls, filterCls, day } from '@/components/home-stock/shared'

interface Row { batchId: string; itemId: string; name: string; category: string | null; unit: string; quantity: number; expiryDate: string; daysLeft: number; status: 'EXPIRED' | 'SOON' | 'LATER'; placePath: string | null; photoUrl: string | null }

export default function HomeExpiringPage() {
  const { businessId, isHome, loading } = useHomeBusiness()
  const [rows, setRows] = useState<Row[]>([])
  const [canManage, setCanManage] = useState(false)
  const [days, setDays] = useState('30')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const load = useCallback(async () => {
    if (!businessId) return
    setBusy(true)
    const q = new URLSearchParams({ businessId, ...(days === 'all' ? { all: '1' } : { days }) })
    const r = await fetch(`/api/home-stock/expiring?${q}`)
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (r.ok) { setRows(j.rows || []); setCanManage(!!j.canManage) }
  }, [businessId, days])
  useEffect(() => { load() }, [load])

  const throwAway = async (row: Row) => {
    if (!confirm(`Throw away ${row.quantity} ${row.unit} of ${row.name} (expiry ${day(row.expiryDate)})?`)) return
    const r = await fetch(`/api/home-stock/items/${row.itemId}/stock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'throw', batchId: row.batchId }) })
    const j = await r.json().catch(() => ({}))
    setMessage(r.ok ? `${row.name} thrown away: ${j.quantity} ${row.unit} left` : j.error || 'Could not save')
    load()
  }

  if (!isHome) return <ContentLayout title="💊 Expiring"><NotHome loading={loading} /></ContentLayout>
  const expired = rows.filter(r => r.status === 'EXPIRED')
  const soon = rows.filter(r => r.status !== 'EXPIRED')

  const Table = ({ list, title, tone }: { list: Row[]; title: string; tone: string }) => (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
      <h2 className={`px-3 pt-3 font-semibold ${tone}`}>{title} ({list.length})</h2>
      {list.length === 0 ? <p className="p-3 text-sm text-secondary">None.</p> : (
        <div className="divide-y divide-gray-100 dark:divide-gray-700">
          {list.map(r => (
            <div key={r.batchId} className="flex flex-wrap sm:flex-nowrap items-center gap-3 p-3">
              {r.photoUrl ? <img src={r.photoUrl} alt="" className="w-10 h-10 rounded object-cover" /> : <div className="w-10 h-10 rounded bg-gray-100 dark:bg-gray-700 flex items-center justify-center">💊</div>}
              <Link href={`/home/items/${r.itemId}`} className="flex-1 min-w-[12rem]">
                <p className="font-medium text-primary">{r.name} <span className="text-secondary font-normal">· {r.quantity} {r.unit}</span></p>
                <p className="text-xs text-blue-700 dark:text-blue-300">{r.placePath ? `📍 ${r.placePath}` : '📍 No place yet'}</p>
              </Link>
              <div className={`text-right shrink-0 ${tone}`}>
                <p className="font-semibold">{day(r.expiryDate)}</p>
                <p className="text-xs">{r.daysLeft < 0 ? `${-r.daysLeft} day${r.daysLeft === -1 ? '' : 's'} ago` : r.daysLeft === 0 ? 'today' : `in ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}`}</p>
              </div>
              {canManage && r.status === 'EXPIRED' && <button className="text-sm text-red-600 hover:underline shrink-0" onClick={() => throwAway(r)}>🗑️ Throw away</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  )

  return (
    <ContentLayout title="💊 Expiring" subtitle="Medicine and other things past or near their expiry date" breadcrumb={[{ label: 'Home Stock', href: '/home' }, { label: 'Expiring', isActive: true }]}>
      <div className="flex gap-2 items-center">
        <span className="text-sm text-secondary">Expiring within</span>
        <select className={`${filterCls}`} value={days} onChange={e => setDays(e.target.value)} aria-label="Expiring within">
          <option value="7">7 days</option><option value="30">30 days</option><option value="90">3 months</option><option value="180">6 months</option><option value="all">Show all dates</option>
        </select>
        {busy && <span className="text-sm text-secondary">Loading…</span>}
      </div>
      {message && <p className="text-sm text-green-700 dark:text-green-400">✓ {message}</p>}
      <Table list={expired} title="⛔ Expired" tone="text-red-600" />
      <Table list={soon} title={days === 'all' ? '📅 Not expired yet' : '⚠️ Expiring soon'} tone="text-amber-600" />
    </ContentLayout>
  )
}
