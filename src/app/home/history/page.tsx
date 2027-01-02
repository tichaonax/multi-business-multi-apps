'use client'

// MBM-408: In & Out History — everything added, taken out, put back, thrown away, counted or moved.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import { useHomeBusiness, NotHome, inputCls, filterCls, btnGhost, when, MOVE_LABEL } from '@/components/home-stock/shared'

interface Row { id: string; at: string; type: string; moved: boolean; quantity: number; unit: string; itemId: string | null; itemName: string; person: string | null; by: string | null; reason: string | null; reference: string | null; fromPlace: string | null; toPlace: string | null }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export default function HomeHistoryPage() {
  const { businessId, isHome, loading } = useHomeBusiness()
  const [rows, setRows] = useState<Row[]>([])
  const [truncated, setTruncated] = useState(false)
  const [from, setFrom] = useState(() => iso(new Date(Date.now() - 29 * 86400000)))
  const [to, setTo] = useState(() => iso(new Date()))
  const [kind, setKind] = useState('all')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!businessId) return
    setBusy(true)
    const r = await fetch(`/api/home-stock/history?${new URLSearchParams({ businessId, from, to, kind, search })}`)
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (r.ok) { setRows(j.rows || []); setTruncated(!!j.truncated) }
  }, [businessId, from, to, kind, search])
  useEffect(() => { const t = setTimeout(load, search ? 300 : 0); return () => clearTimeout(t) }, [load, search])

  const csv = () => {
    const esc = (v: any) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const lines = [['When', 'What', 'Item', 'How many', 'Unit', 'Who', 'Entered by', 'Note', 'From place', 'To place'].join(',')]
    for (const r of rows) lines.push([when(r.at), r.moved ? 'Moved' : (MOVE_LABEL[r.type] || r.type).replace(/^\S+\s/, ''), r.itemName, r.quantity, r.unit, r.person || '', r.by || '', r.reason || '', r.fromPlace || '', r.toPlace || ''].map(esc).join(','))
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `home-stock-history-${from}-to-${to}.csv`; a.click(); URL.revokeObjectURL(a.href)
  }

  if (!isHome) return <ContentLayout title="📜 In & Out History"><NotHome loading={loading} /></ContentLayout>

  return (
    <ContentLayout title="📜 In & Out History" subtitle="What was added, taken out, put back, thrown away or moved" breadcrumb={[{ label: 'Home Stock', href: '/home' }, { label: 'History', isActive: true }]}
      headerActions={<button className={btnGhost} onClick={csv} disabled={!rows.length}>⬇️ CSV</button>}>
      <div className="flex flex-wrap gap-2 items-center">
        <input type="date" className={`${filterCls}`} value={from} onChange={e => setFrom(e.target.value)} aria-label="From" />
        <span className="text-secondary text-sm">to</span>
        <input type="date" className={`${filterCls}`} value={to} onChange={e => setTo(e.target.value)} aria-label="To" />
        <select className={`${filterCls}`} value={kind} onChange={e => setKind(e.target.value)} aria-label="What">
          <option value="all">Everything</option><option value="out">Taken out</option><option value="in">Added</option><option value="back">Put back</option><option value="thrown">Thrown away</option><option value="other">Counted / moved</option>
        </select>
        <input className={`${filterCls}`} value={search} onChange={e => setSearch(e.target.value)} placeholder="Item, person or note" aria-label="Search" />
        {busy && <span className="text-sm text-secondary">Loading…</span>}
      </div>
      {truncated && <p className="text-sm text-amber-600">Showing the latest 2,000. Pick a shorter date range to see the rest.</p>}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-secondary border-b border-gray-200 dark:border-gray-700"><th className="p-2">When</th><th className="p-2">What</th><th className="p-2">Item</th><th className="p-2">How many</th><th className="p-2">Who</th><th className="p-2">Note</th></tr></thead>
          <tbody>
            {rows.length === 0 && !busy && <tr><td colSpan={6} className="p-4 text-secondary">Nothing in these dates.</td></tr>}
            {rows.map(r => (
              <tr key={r.id} className="border-t border-gray-100 dark:border-gray-700 align-top">
                <td className="p-2 whitespace-nowrap text-secondary">{when(r.at)}</td>
                <td className="p-2 whitespace-nowrap">{r.moved ? '📍 Moved' : MOVE_LABEL[r.type] || r.type}</td>
                <td className="p-2">{r.itemId ? <Link href={`/home/items/${r.itemId}`} className="text-blue-600 hover:underline">{r.itemName}</Link> : r.itemName}</td>
                <td className="p-2 whitespace-nowrap">{r.moved ? `${r.fromPlace || 'no place'} → ${r.toPlace || 'no place'}` : `${r.quantity > 0 ? '+' : ''}${r.quantity} ${r.unit}`}</td>
                <td className="p-2">{r.person || r.by || ''}{r.person && r.by && r.person !== r.by ? <span className="text-secondary"> (by {r.by})</span> : ''}</td>
                <td className="p-2 text-secondary">{r.reason || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ContentLayout>
  )
}
