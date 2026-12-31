'use client'

// MBM-406: WiFi tokens given with purchases (complimentary and paid): the purchase each token came with, the package,
// duration, network and access point, and what happened to the token. View WiFi Reports. PDF / CSV export.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'

interface Order { id: string; orderNumber: string; total: number; paymentMethod: string | null; createdAt: string; status: string; customer: string | null; items: string[] }
interface Row {
  id: string; system: 'R710' | 'ESP32'; businessId: string; business: string; soldAt: string; soldBy: string
  amount: number; paymentMethod: string; packageName: string; duration: string; deviceLimit: number | null
  ssid: string; accessPoint: string; code: string; status: string; firstUsedAt: string | null; expiresAt: string | null
  devices: string[]; given: string; complimentary: boolean; match: 'linked' | 'order-line' | 'time' | null; order: Order | null
}
interface Summary { tokens: number; complimentary: number; paid: number; wifiRevenue: number; purchases: number; purchasesValue: number; matchedByTime: number; truncated: boolean }

const when = (d: string | null) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const money = (n: number) => `$${n.toFixed(2)}`
const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const STATUS_TEXT: Record<string, string> = { USED: 'Used', EXPIRED: 'Expired', SOLD: 'Not used yet', UNUSED: 'Not used yet', ACTIVE: 'Active', AVAILABLE: 'Not used yet', INVALIDATED: 'Cancelled' }
const STATUS_CLASS: Record<string, string> = {
  USED: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  ACTIVE: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  EXPIRED: 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
  INVALIDATED: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
}
const statusText = (s: string) => STATUS_TEXT[s] || s
const matchText = (m: Row['match']) => (m === 'time' ? 'matched by time' : '')

export default function WifiTokenPurchasesPage() {
  const { currentBusiness } = useBusinessPermissionsContext()
  const businessId = currentBusiness?.businessId
  const [scope, setScope] = useState<'this' | 'all'>('this')
  const [from, setFrom] = useState(() => isoDate(new Date(Date.now() - 29 * 86400000)))
  const [to, setTo] = useState(() => isoDate(new Date()))
  const [kind, setKind] = useState('all')
  const [linked, setLinked] = useState('purchase')
  const [pkg, setPkg] = useState('')
  const [ap, setAp] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [packages, setPackages] = useState<string[]>([])
  const [accessPoints, setAccessPoints] = useState<string[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    if (!businessId) return
    setLoading(true); setError('')
    const q = new URLSearchParams({ businessId: scope === 'all' ? 'all' : businessId, kind, linked })
    if (from) q.set('from', from)
    if (to) q.set('to', to)
    if (pkg) q.set('package', pkg)
    if (ap) q.set('accessPoint', ap)
    try {
      const r = await fetch(`/api/wifi-token-purchases?${q}`)
      const j = await r.json()
      if (!r.ok) { setError(j.error || 'Could not load the report'); setRows([]); setSummary(null); return }
      setRows(j.data); setSummary(j.summary); setPackages(j.packages || []); setAccessPoints(j.accessPoints || [])
    } catch { setError('Could not load the report') } finally { setLoading(false) }
  }, [businessId, scope, from, to, kind, linked, pkg, ap])
  useEffect(() => { load() }, [load])

  const title = `WiFi Tokens With Purchases — ${scope === 'all' ? 'all businesses' : currentBusiness?.businessName ?? ''}`
  const filterText = [from || to ? `${from || '…'} to ${to || '…'}` : 'all dates',
    kind === 'complimentary' ? 'complimentary only' : kind === 'paid' ? 'paid only' : 'complimentary and paid',
    linked === 'all' ? 'all tokens' : 'with a purchase', pkg && `package: ${pkg}`, ap && `access point: ${ap}`].filter(Boolean).join(' · ')
  const purchaseText = (r: Row) => r.order ? `${r.order.orderNumber} ${money(r.order.total)}${r.order.items.length ? ': ' + r.order.items.join(', ') : ''}` : ''

  function exportCsv() {
    const esc = (v: any) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const head = ['Given at', 'Business', 'Order', 'Order total', 'Items bought', 'Customer', 'Payment', 'Cashier', 'How given', 'WiFi price',
      'Package', 'Duration', 'Device limit', 'WiFi network', 'Access point', 'Code', 'Status', 'First used', 'Expires', 'Devices', 'Order match']
    const lines = rows.map(r => [when(r.soldAt), r.business, r.order?.orderNumber, r.order ? r.order.total.toFixed(2) : '', r.order?.items.join('; '),
      r.order?.customer, r.order?.paymentMethod || r.paymentMethod, r.soldBy, r.given, r.amount.toFixed(2), r.packageName, r.duration, r.deviceLimit,
      r.ssid, r.accessPoint, r.code, statusText(r.status), when(r.firstUsedAt), when(r.expiresAt), r.devices.join(' '), matchText(r.match)].map(esc).join(','))
    const blob = new Blob(['﻿' + [head.join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `wifi-tokens-with-purchases-${isoDate(new Date())}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  async function exportPdf() {
    const { jsPDF } = await import('jspdf')
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 10
    const cols = [
      { h: 'Given at', w: 26 }, { h: 'Business', w: 24 }, { h: 'Purchase', w: 58 }, { h: 'How given', w: 26 }, { h: 'Package', w: 34 },
      { h: 'WiFi / access point', w: 44 }, { h: 'Code', w: 24 }, { h: 'Status', w: 20 }, { h: 'Cashier', w: W - 2 * M - 256 },
    ]
    let y = M
    const header = () => {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8)
      let x = M
      for (const c of cols) { doc.text(c.h, x, y); x += c.w }
      doc.line(M, y + 1.5, W - M, y + 1.5); y += 5
      doc.setFont('helvetica', 'normal')
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(title, M, y); y += 5
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
    doc.text(`${filterText} · printed ${new Date().toLocaleString('en-GB')}`, M, y); y += 4
    if (summary) { doc.text(`${summary.tokens} tokens (${summary.complimentary} complimentary, ${summary.paid} paid, WiFi ${money(summary.wifiRevenue)}) · ${summary.purchases} purchases worth ${money(summary.purchasesValue)}`, M, y) }
    y += 7
    header()
    for (const r of rows) {
      const cells = [when(r.soldAt), r.business, purchaseText(r) + (r.order?.customer ? ` · ${r.order.customer}` : '') + (r.match === 'time' ? ' (matched by time)' : ''),
        r.given + (r.amount > 0 ? ` ${money(r.amount)}` : ''), [r.packageName, r.duration, r.deviceLimit ? `${r.deviceLimit} device${r.deviceLimit === 1 ? '' : 's'}` : ''].filter(Boolean).join(', '),
        [r.ssid, r.accessPoint].filter(Boolean).join(' · '), r.code, statusText(r.status), r.soldBy]
      // The PDF font has no emoji (product names often start with them): leave them out so the text lines up
      const plain = (t: string) => (t || '').replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').replace(/ {2,}/g, ' ').trim()
      const wrapped = cells.map((t, i) => doc.splitTextToSize(plain(t), cols[i].w - 2) as string[])
      const lineCount = Math.max(...wrapped.map(w => w.length))
      const rowBottom = y + (lineCount - 1) * 3.6 + 1.6
      if (rowBottom > H - M) { doc.addPage(); y = M; header() }
      let x = M
      wrapped.forEach((lines, i) => { doc.text(lines, x, y); x += cols[i].w })
      const bottom = y + (lineCount - 1) * 3.6 + 1.6
      doc.setDrawColor(220); doc.line(M, bottom, W - M, bottom); doc.setDrawColor(0)
      y = bottom + 4
    }
    if (!rows.length) doc.text('No WiFi tokens match these filters.', M, y)
    doc.save(`wifi-tokens-with-purchases-${isoDate(new Date())}.pdf`)
  }

  const field = 'px-2 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-primary'
  const lab = 'text-xs text-secondary block'
  const card = 'rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3'

  return (
    <ContentLayout title="📶 WiFi Tokens With Purchases" subtitle="Each WiFi token given out, with the purchase it came with">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3">
          <label className={lab}>Businesses
            <select value={scope} onChange={e => setScope(e.target.value as any)} className={`${field} block mt-1`}>
              <option value="this">{currentBusiness?.businessName ?? 'This business'}</option>
              <option value="all">All businesses</option>
            </select>
          </label>
          <label className={lab}>From<input type="date" value={from} onChange={e => setFrom(e.target.value)} className={`${field} block mt-1`} /></label>
          <label className={lab}>to<input type="date" value={to} onChange={e => setTo(e.target.value)} className={`${field} block mt-1`} /></label>
          <label className={lab}>WiFi
            <select value={kind} onChange={e => setKind(e.target.value)} className={`${field} block mt-1`}>
              <option value="all">Complimentary and paid</option><option value="complimentary">Complimentary only</option><option value="paid">Paid only</option>
            </select>
          </label>
          <label className={lab}>Show
            <select value={linked} onChange={e => setLinked(e.target.value)} className={`${field} block mt-1`}>
              <option value="purchase">Given with a purchase</option><option value="all">All tokens given out</option>
            </select>
          </label>
          <label className={lab}>Package
            <select value={pkg} onChange={e => setPkg(e.target.value)} className={`${field} block mt-1`}>
              <option value="">All packages</option>{packages.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className={lab}>Access point
            <select value={ap} onChange={e => setAp(e.target.value)} className={`${field} block mt-1`}>
              <option value="">All</option>{accessPoints.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <div className="ml-auto flex gap-2">
            <button onClick={exportPdf} disabled={loading} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary disabled:opacity-50">⬇ PDF</button>
            <button onClick={exportCsv} disabled={loading} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary disabled:opacity-50">⬇ CSV</button>
          </div>
        </div>

        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        {summary && !loading && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className={card}><div className="text-xs text-secondary">WiFi tokens</div><div className="text-xl font-semibold text-primary">{summary.tokens}</div></div>
            <div className={card}><div className="text-xs text-secondary">Complimentary</div><div className="text-xl font-semibold text-primary">{summary.complimentary}</div></div>
            <div className={card}><div className="text-xs text-secondary">Paid</div><div className="text-xl font-semibold text-primary">{summary.paid} <span className="text-sm font-normal text-secondary">({money(summary.wifiRevenue)})</span></div></div>
            <div className={card}><div className="text-xs text-secondary">Purchases they came with</div><div className="text-xl font-semibold text-primary">{summary.purchases} <span className="text-sm font-normal text-secondary">({money(summary.purchasesValue)})</span></div></div>
          </div>
        )}
        {summary && !loading && summary.matchedByTime > 0 && (
          <p className="text-xs text-secondary">ⓘ {summary.matchedByTime} older token{summary.matchedByTime === 1 ? ' was' : 's were'} given before purchases were recorded with the token; the purchase shown is the same cashier&apos;s sale at that moment (marked <em>matched by time</em>).</p>
        )}
        {summary?.truncated && <p className="text-xs text-amber-700 dark:text-amber-400">Only the latest 5000 tokens are shown; narrow the dates to see the rest.</p>}

        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-900 text-xs uppercase text-secondary"><tr>
              <th className="px-3 py-2 text-left">Given</th>
              {scope === 'all' && <th className="px-3 py-2 text-left">Business</th>}
              <th className="px-3 py-2 text-left">Purchase</th><th className="px-3 py-2 text-left">How given</th>
              <th className="px-3 py-2 text-left">Package</th><th className="px-3 py-2 text-left">WiFi / access point</th>
              <th className="px-3 py-2 text-left">Code</th><th className="px-3 py-2 text-left">Status</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {loading ? <tr><td colSpan={8} className="px-3 py-6 text-center text-secondary">Loading…</td></tr>
                : rows.length === 0 ? <tr><td colSpan={8} className="px-3 py-6 text-center text-secondary">No WiFi tokens match these filters.</td></tr>
                : rows.map(r => (
                  <tr key={r.id} className="align-top hover:bg-gray-50 dark:hover:bg-gray-700/50">
                    <td className="px-3 py-2 text-primary whitespace-nowrap">{when(r.soldAt)}<div className="text-xs text-secondary">{r.soldBy}</div></td>
                    {scope === 'all' && <td className="px-3 py-2 text-primary">{r.business}</td>}
                    <td className="px-3 py-2 max-w-xs">
                      {r.order ? (<>
                        <Link href={`/universal/receipts?businessId=${r.businessId}&receiptId=${r.order.id}`} className="font-medium text-blue-600 dark:text-blue-400 hover:underline">{r.order.orderNumber}</Link>
                        <span className="text-primary"> · {money(r.order.total)}</span>
                        {r.order.items.length > 0 && <div className="text-xs text-secondary">{r.order.items.join(', ')}</div>}
                        {r.order.customer && <div className="text-xs text-secondary">👤 {r.order.customer}</div>}
                        {r.match === 'time' && <div className="text-xs text-amber-700 dark:text-amber-400">matched by time</div>}
                      </>) : <span className="text-secondary">—</span>}
                    </td>
                    <td className="px-3 py-2 text-primary">{r.given}{r.amount > 0 && <div className="text-xs text-secondary">{money(r.amount)}</div>}</td>
                    <td className="px-3 py-2 text-primary">{r.packageName}<div className="text-xs text-secondary">{[r.duration, r.deviceLimit ? `${r.deviceLimit} device${r.deviceLimit === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</div></td>
                    <td className="px-3 py-2 text-primary">{r.ssid || '—'}<div className="text-xs text-secondary">{r.accessPoint}</div></td>
                    <td className="px-3 py-2 font-mono text-primary">{r.code}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_CLASS[r.status] || 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'}`}>{statusText(r.status)}</span>
                      {r.firstUsedAt && <div className="text-xs text-secondary mt-1">used {when(r.firstUsedAt)}</div>}
                      {r.expiresAt && <div className="text-xs text-secondary">expires {when(r.expiresAt)}</div>}
                      {r.devices.length > 0 && <div className="text-xs text-secondary font-mono">{r.devices.join(', ')}</div>}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </ContentLayout>
  )
}
