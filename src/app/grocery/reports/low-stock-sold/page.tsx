'use client'

// MBM-365: Low Stock Sold — the items that sold in a period and are now
// running low by how fast they sold (days of stock left), with a suggested
// order. Built on the Item Sales data (/api/universal/daily-sales?includeItems=1)
// so the two reports always agree. Shared by every business type (re-exported
// like the Item Sales page).
export const dynamic = 'force-dynamic'

import { useEffect, useMemo, useState } from 'react'
import { BackLink } from '@/components/ui/back-link' // MBM-368
import { usePathname, useRouter } from 'next/navigation'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { getLocalDateString } from '@/lib/utils'
import { YmdRangePicker } from '@/components/ui/date-range-picker'
import { Pagination } from '@/components/ui/pagination'
import '@/styles/print-report.css'

interface ItemRow {
  key: string
  name: string
  sku: string | null
  quantity: number
  total: number
  remainingStock: number | null
  reorderLevel: number | null
  restockNeeded: boolean
  imageUrl?: string | null
  inventoryId?: string | null
}
interface LowRow extends ItemRow { perDay: number; daysLeft: number; level: 'red' | 'orange' | 'yellow'; suggested: number }

const DAYS_OPTIONS = [3, 7, 14, 30]
const TARGET_OPTIONS = [14, 30, 60]
const PAGE_SIZE = 25
const INVENTORY_PAGES = ['clothing', 'grocery', 'hardware', 'restaurant']
const ymdMinus = (days: number) => { const d = new Date(); d.setDate(d.getDate() - days); return getLocalDateString(d) }
const dayCount = (from: string, to: string) => {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10))
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1)
}
const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
const URGENCY = {
  red: { label: '🔴 Urgent', cls: 'text-red-600 dark:text-red-400' },
  orange: { label: '🟠 Soon', cls: 'text-orange-600 dark:text-orange-400' },
  yellow: { label: '🟡 Low', cls: 'text-yellow-600 dark:text-yellow-400' },
}

export default function LowStockSoldPage() {
  const { currentBusiness, currentBusinessId } = useBusinessPermissionsContext()
  const router = useRouter()
  const pathname = usePathname() || ''
  const businessPath = pathname.split('/')[1]

  // the settings are kept in the address, so coming back from an item's
  // View Details shows the same list, page and search
  const [range, setRange] = useState(() => ({ from: ymdMinus(6), to: getLocalDateString() }))
  const [label, setLabel] = useState('Last 7 days')
  const [daysLimit, setDaysLimit] = useState(7)
  const [target, setTarget] = useState(30)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const f = q.get('from'), t = q.get('to')
    if (f && t && /^\d{4}-\d{2}-\d{2}$/.test(f) && /^\d{4}-\d{2}-\d{2}$/.test(t)) { setRange({ from: f, to: t }); setLabel(q.get('label') || `${f} to ${t}`) }
    const d = Number(q.get('days')); if (DAYS_OPTIONS.includes(d)) setDaysLimit(d)
    const tg = Number(q.get('target')); if (TARGET_OPTIONS.includes(tg)) setTarget(tg)
    setSearch(q.get('q') || '')
    setPage(Math.max(1, Number(q.get('page')) || 1))
    setReady(true)
  }, [])
  useEffect(() => {
    if (!ready) return
    const q = new URLSearchParams({ from: range.from, to: range.to, label, days: String(daysLimit), target: String(target), page: String(page) })
    if (search) q.set('q', search)
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${q.toString()}`)
  }, [ready, range, label, daysLimit, target, page, search])

  const [rows, setRows] = useState<ItemRow[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!ready || !currentBusinessId) return
    let live = true
    setLoading(true); setError(null)
    const q = new URLSearchParams({ businessId: currentBusinessId, includeItems: '1', ...(range.from === range.to ? { date: range.from } : { startDate: range.from, endDate: range.to }) })
    fetch(`/api/universal/daily-sales?${q}`)
      .then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => { if (!live) return; if (!ok) throw new Error(j?.error || 'Could not load the items sold'); setRows(j?.data?.itemSales || []) })
      .catch(e => { if (live) setError(e.message) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [ready, currentBusinessId, range])

  const days = dayCount(range.from, range.to)
  // sold in the range, stock-tracked, and low: out of stock, at / below its
  // reorder level, or fewer than `daysLimit` days left at this rate
  const low: LowRow[] = useMemo(() => (rows || [])
    .filter(r => r.remainingStock !== null && r.quantity > 0)
    .map(r => {
      const stock = r.remainingStock as number
      const perDay = r.quantity / days
      const daysLeft = stock <= 0 ? 0 : stock / perDay
      const level: LowRow['level'] = stock <= 0 || daysLeft < 3 ? 'red' : daysLeft < 7 ? 'orange' : 'yellow'
      return { ...r, perDay, daysLeft, level, suggested: Math.max(0, Math.ceil(perDay * target - Math.max(0, stock))) }
    })
    .filter(r => (r.remainingStock as number) <= 0 || r.restockNeeded || r.daysLeft < daysLimit)
    .sort((a, b) => a.daysLeft - b.daysLeft || b.quantity - a.quantity), [rows, days, daysLimit, target])

  const q = search.trim().toLowerCase()
  const shown = low.filter(r => !q || r.name.toLowerCase().includes(q) || (r.sku || '').toLowerCase().includes(q))
  const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const onPage = (i: number) => i >= (currentPage - 1) * PAGE_SIZE && i < currentPage * PAGE_SIZE
  const outCount = low.filter(r => (r.remainingStock as number) <= 0).length

  const viewHref = (r: ItemRow) =>
    r.inventoryId && INVENTORY_PAGES.includes(businessPath)
      ? `/${businessPath}/inventory?viewItem=${encodeURIComponent(r.inventoryId)}&returnTo=${encodeURIComponent(pathname + window.location.search)}`
      : null
  const businessType = currentBusiness?.businessType || 'grocery'
  const reportsHref = `/${businessType === 'vehicle_service' ? 'vehicle-service' : businessType}/reports`
  const selectCls = 'border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100'
  const optCls = 'bg-white text-gray-900 dark:bg-gray-800 dark:text-gray-100'

  return (
    <div className="max-w-6xl mx-auto px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4 print:hidden">
        <div>
          <BackLink fallbackHref={reportsHref} fallbackLabel="Back to Reports" className="text-sm text-blue-600 dark:text-blue-400 hover:underline" />
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">⚠️ Low Stock Sold</h1>
          <p className="text-sm text-gray-600 dark:text-gray-400">{currentBusiness?.businessName}: items that sold in the period and are running low at the rate they sold</p>
        </div>
        <div className="flex items-end gap-2">
          <YmdRangePicker from={range.from} to={range.to} title="Sold in"
            onChange={(f, t, change) => { if (f && t) { setRange({ from: f, to: t }); setLabel(change.label); setPage(1) } }} />
          <button onClick={() => window.print()} className="px-3 py-1.5 rounded bg-gray-700 text-white text-sm hover:bg-gray-800">🖨 Print</button>
        </div>
      </div>
      <h2 className="hidden print:block text-xl font-bold mb-2">
        {currentBusiness?.businessName}: low stock sold, {range.from} to {range.to} ({label}) · under {daysLimit} days left · order for {target} days
      </h2>

      <section className="card p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <label className="text-sm text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
            Low when under
            <select value={daysLimit} onChange={e => { setDaysLimit(Number(e.target.value)); setPage(1) }} className={selectCls}>
              {DAYS_OPTIONS.map(d => <option key={d} value={d} className={optCls}>{d} days</option>)}
            </select>
            of stock left
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
            Order enough for
            <select value={target} onChange={e => setTarget(Number(e.target.value))} className={selectCls}>
              {TARGET_OPTIONS.map(d => <option key={d} value={d} className={optCls}>{d} days</option>)}
            </select>
          </label>
          <input type="search" value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} placeholder="Search item or SKU…"
            className="w-full sm:w-56 sm:ml-auto border border-gray-300 dark:border-gray-600 rounded-md px-3 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder-gray-400" />
        </div>
        {rows && (
          <p className="mt-3 text-sm text-gray-700 dark:text-gray-300">
            <strong>{low.length}</strong> item{low.length === 1 ? '' : 's'} running low
            {outCount > 0 && <> · <strong className="text-red-600 dark:text-red-400">{outCount} out of stock</strong></>}
            <span className="text-gray-500 dark:text-gray-400"> · sales over {days} day{days === 1 ? '' : 's'}; stock is the stock now</span>
          </p>
        )}

        <div className="mt-4">
          {loading && <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>}
          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          {rows && !loading && low.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">Nothing that sold in this period is running low. 👍</p>}
          {low.length > 0 && (<>
            {/* phones: a list */}
            <ul className="sm:hidden print:hidden divide-y divide-gray-100 dark:divide-gray-700">
              {shown.length === 0 && <li className="py-4 text-center text-sm text-gray-500 dark:text-gray-400">No items match.</li>}
              {shown.map((r, i) => onPage(i) && (
                <li key={r.key} onClick={() => { const h = viewHref(r); if (h) router.push(h) }} className="py-2 flex items-start gap-3 cursor-pointer">
                  {r.imageUrl
                    ? <img src={r.imageUrl} alt="" loading="lazy" className="w-12 h-12 rounded object-cover shrink-0 border border-gray-200 dark:border-gray-600" />
                    : <span className="w-12 h-12 shrink-0 rounded bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-gray-400">📦</span>}
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-gray-900 dark:text-gray-100 break-words min-w-0">{r.name}</span>
                      <span className={`font-semibold whitespace-nowrap ${URGENCY[r.level].cls}`}>{URGENCY[r.level].label}</span>
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      Sold {r.quantity} ({fmtNum(r.perDay)}/day) · stock {r.remainingStock} · {(r.remainingStock as number) <= 0 ? 'out' : `${fmtNum(r.daysLeft)} days left`}
                    </div>
                    <div className="text-xs font-semibold text-blue-700 dark:text-blue-300">Order {r.suggested}</div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden sm:block print:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-300 dark:border-gray-600 text-left text-gray-600 dark:text-gray-300">
                    <th className="py-2 pr-3">Item</th>
                    <th className="py-2 px-3 text-right">Qty sold</th>
                    <th className="py-2 px-3 text-right">Sold / day</th>
                    <th className="py-2 px-3 text-right">Stock now</th>
                    <th className="py-2 px-3 text-right">Days left</th>
                    <th className="py-2 px-3">Urgency</th>
                    <th className="py-2 pl-3 text-right">Suggested order</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && <tr><td colSpan={7} className="py-4 text-center text-gray-500 dark:text-gray-400">No items match.</td></tr>}
                  {shown.map((r, i) => {
                    const href = viewHref(r)
                    return (
                      <tr key={r.key} onClick={() => { if (href) router.push(href) }} title={href ? 'View details' : undefined}
                        className={`border-b border-gray-100 dark:border-gray-700 ${onPage(i) ? '' : 'hidden print:table-row'} ${href ? 'cursor-pointer hover:bg-blue-50 dark:hover:bg-gray-700/50' : ''}`}>
                        <td className="py-1.5 pr-3 text-gray-900 dark:text-gray-100">
                          <div className="flex items-center gap-2">
                            {r.imageUrl
                              ? <img src={r.imageUrl} alt="" loading="lazy" className="w-12 h-12 rounded object-cover shrink-0 border border-gray-200 dark:border-gray-600" />
                              : <span className="w-12 h-12 shrink-0 rounded bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-gray-400 print:hidden">📦</span>}
                            <div className="min-w-0">
                              {r.name}
                              {r.sku && <span className="block text-xs text-gray-500 dark:text-gray-400">{r.sku}</span>}
                            </div>
                          </div>
                        </td>
                        <td className="py-1.5 px-3 text-right">{r.quantity}</td>
                        <td className="py-1.5 px-3 text-right">{fmtNum(r.perDay)}</td>
                        <td className={`py-1.5 px-3 text-right ${(r.remainingStock as number) <= 0 ? 'text-red-600 dark:text-red-400 font-semibold' : ''}`}>{r.remainingStock}</td>
                        <td className="py-1.5 px-3 text-right font-medium">{(r.remainingStock as number) <= 0 ? 'Out' : fmtNum(r.daysLeft)}</td>
                        <td className={`py-1.5 px-3 font-semibold whitespace-nowrap ${URGENCY[r.level].cls}`}>{URGENCY[r.level].label}</td>
                        <td className="py-1.5 pl-3 text-right font-bold text-blue-700 dark:text-blue-300">{r.suggested}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="mt-3 print:hidden">
                <Pagination currentPage={currentPage} totalPages={totalPages} totalItems={shown.length} pageSize={PAGE_SIZE} onPageChange={setPage} />
              </div>
            )}
          </>)}
        </div>
      </section>
    </div>
  )
}
