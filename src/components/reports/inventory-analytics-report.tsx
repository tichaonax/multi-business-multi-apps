'use client'

// MBM-375 (from MBM-370): Inventory → Analytics report page, shared by every
// business section (/<section>/reports/analytics/<report>). Data from
// /api/inventory/[businessId]/analytics. Groups with stock and sales in the
// date range; "Not set" shows how much has no such detail yet. Shrinkage shows
// stock lost by reason instead of sales.

import { Fragment, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { BackLink } from '@/components/ui/back-link'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { getLocalDateString } from '@/lib/utils'
import { YmdRangePicker } from '@/components/ui/date-range-picker'
import { Pagination } from '@/components/ui/pagination'
import { ANALYTICS_REPORTS, analyticsReportsFor, type AnalyticsReport } from '@/lib/inventory-analytics-reports'
import '@/styles/print-report.css'

interface Item { key: string; name: string; sku: string | null; kind: string; thumbnailUrl: string | null; unitsSold: number; revenue: number; stock: number; price: number; markdownPct: number }
interface Group { label: string; isNotSet: boolean; stockUnits: number; stockValue: number; unitsSold: number; revenue: number; discountGiven: number; salesShare: number; stockShare: number; itemCount: number; items: Item[] }
interface Summary { groups: number; unitsSold: number; revenue: number; stockUnits: number; stockValue: number; notSetSalesShare: number; notSetStockShare: number; otherSalesUnits: number; otherSalesRevenue: number; tillDiscountLines: number; priceDrops?: number; salesRevenue: number; lossLines: number }

const PAGE_SIZE = 25
const ymdMinus = (days: number) => { const d = new Date(); d.setDate(d.getDate() - days); return getLocalDateString(d) }
const localStart = (ymd: string) => new Date(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10))
const localEnd = (ymd: string) => new Date(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10), 23, 59, 59, 999)
const money = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = (n: number) => `${Math.round(n * 100)}%`
const fmtNum = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1))

function Thumb({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false)
  if (!url || broken) return <span className="w-10 h-10 shrink-0 rounded bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-gray-400">📦</span>
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} className="w-10 h-10 shrink-0 rounded object-cover bg-gray-100 dark:bg-gray-700" />
}

/** section: the app section and business type, e.g. "grocery" (/grocery/...) */
export function InventoryAnalyticsReport({ section }: { section: string }) {
  const { report: reportParam = '' } = useParams<{ report: string }>()
  const available = analyticsReportsFor(section)
  const report = (available as string[]).includes(reportParam) ? reportParam as AnalyticsReport : null
  const meta = report ? ANALYTICS_REPORTS[report] : null
  const { currentBusiness, currentBusinessId } = useBusinessPermissionsContext()
  const [range, setRange] = useState(() => ({ from: ymdMinus(29), to: getLocalDateString() }))
  const [label, setLabel] = useState('Last 30 days')
  const [data, setData] = useState<{ groups: Group[]; summary: Summary } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    if (!currentBusinessId || !report) return
    let cancelled = false
    setLoading(true); setError(null); setData(null)
    const q = new URLSearchParams({ report, start: localStart(range.from).toISOString(), end: localEnd(range.to).toISOString() })
    fetch(`/api/inventory/${currentBusinessId}/analytics?${q}`)
      .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Failed to load'); return d })
      .then(d => { if (!cancelled) { setData({ groups: d.groups, summary: d.summary }); setOpen(null) } })
      .catch(e => { if (!cancelled) setError(e.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [currentBusinessId, report, range])
  useEffect(() => { setPage(1) }, [search, range, report])

  // search finds a group by name, or a group holding a matching item
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const groups = data?.groups || []
    if (!q) return groups
    return groups.filter(g => g.label.toLowerCase().includes(q) || g.items.some(i => i.name.toLowerCase().includes(q) || (i.sku || '').toLowerCase().includes(q)))
  }, [data, search])
  const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageGroups = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const maxShare = Math.max(0.0001, ...shown.map(g => Math.max(g.salesShare, g.stockShare)))
  const itemMatches = (i: Item) => { const q = search.trim().toLowerCase(); return !q || i.name.toLowerCase().includes(q) || (i.sku || '').toLowerCase().includes(q) }

  if (!meta || !report) {
    return <div className="max-w-6xl mx-auto px-4 py-6"><p>Unknown report. <Link href={`/${section}/inventory`} className="text-blue-600 hover:underline">Back to Inventory</Link></p></div>
  }
  const s = data?.summary
  const isMarkdown = report === 'markdown'
  const isLoss = report === 'shrinkage'
  const soldLabel = isLoss ? 'Units lost' : 'Units sold'
  const valueLabel = isLoss ? 'Value lost' : 'Sales'
  const cols = 5 + (isMarkdown ? 1 : 0)

  return (
    <div className="max-w-6xl mx-auto px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4 print:hidden">
        <div>
          <BackLink fallbackHref={`/${section}/inventory`} fallbackLabel="Back to Inventory" className="text-sm text-blue-600 dark:text-blue-400 hover:underline" />
          <h1 className="text-2xl font-bold text-primary mt-1">{meta.icon} {meta.title}</h1>
          <p className="text-sm text-secondary">{currentBusiness?.businessName}: {meta.about}</p>
        </div>
        <div className="flex items-center gap-2">
          <YmdRangePicker from={range.from} to={range.to} title={meta.title}
            onChange={(f, t, change) => { if (f && t) { setRange({ from: f, to: t }); setLabel(change?.label || `${f} – ${t}`) } }} />
          <button onClick={() => window.print()} className="px-3 py-1.5 rounded bg-gray-700 text-white text-sm hover:bg-gray-800">🖨 Print</button>
        </div>
      </div>
      <div className="hidden print:block mb-3">
        <h1 className="text-xl font-bold">{meta.title} — {currentBusiness?.businessName}</h1>
        <p className="text-sm">{label} ({range.from} to {range.to})</p>
      </div>

      {/* other reports */}
      <div className="flex flex-wrap gap-1.5 mb-4 print:hidden">
        {available.map(k => (
          <Link key={k} href={`/${section}/reports/analytics/${k}`}
            className={`px-2.5 py-1 rounded-full text-xs font-medium border ${k === report
              ? 'bg-blue-600 text-white border-blue-600'
              : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
            {ANALYTICS_REPORTS[k].icon} {ANALYTICS_REPORTS[k].title}
          </Link>
        ))}
      </div>

      {error && <div className="card p-4 text-red-600">{error}</div>}
      {loading && !data && <div className="card p-8 text-center text-secondary">Loading…</div>}

      {s && (<>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          {isLoss ? (<>
            <div className="card p-3"><div className="text-xs text-secondary">Value lost ({label})</div><div className={`text-xl font-bold ${s.revenue > 0 ? 'text-red-600' : 'text-primary'}`}>{money(s.revenue)}</div><div className="text-xs text-secondary">{fmtNum(s.unitsSold)} units</div></div>
            <div className="card p-3"><div className="text-xs text-secondary">Against sales</div><div className="text-xl font-bold text-primary">{s.salesRevenue > 0 ? `${((s.revenue / s.salesRevenue) * 100).toFixed(1)}%` : '—'}</div><div className="text-xs text-secondary">of {money(s.salesRevenue)} sold</div></div>
            <div className="card p-3"><div className="text-xs text-secondary">Reasons</div><div className="text-xl font-bold text-primary">{s.groups}</div></div>
            <div className="card p-3"><div className="text-xs text-secondary">Loss records</div><div className="text-xl font-bold text-primary">{s.lossLines}</div></div>
          </>) : (<>
            <div className="card p-3"><div className="text-xs text-secondary">Sales ({label})</div><div className="text-xl font-bold text-primary">{money(s.revenue)}</div><div className="text-xs text-secondary">{fmtNum(s.unitsSold)} units</div></div>
            <div className="card p-3"><div className="text-xs text-secondary">Stock now</div><div className="text-xl font-bold text-primary">{money(s.stockValue)}</div><div className="text-xs text-secondary">{fmtNum(s.stockUnits)} units</div></div>
            <div className="card p-3"><div className="text-xs text-secondary">{meta.group} groups</div><div className="text-xl font-bold text-primary">{s.groups}</div></div>
            {isMarkdown
              ? <div className="card p-3"><div className="text-xs text-secondary">Price drops in period</div><div className="text-xl font-bold text-primary">{s.priceDrops ?? 0}</div><div className="text-xs text-secondary">{s.tillDiscountLines} sale lines discounted at the till</div></div>
              : <div className="card p-3"><div className="text-xs text-secondary">Not set</div><div className={`text-xl font-bold ${s.notSetSalesShare > 0.5 ? 'text-orange-600' : 'text-primary'}`}>{pct(s.notSetSalesShare)} of sales</div><div className="text-xs text-secondary">{pct(s.notSetStockShare)} of stock value</div></div>}
          </>)}
        </div>

        {!isMarkdown && !isLoss && s.notSetSalesShare + s.notSetStockShare > 0 && meta.notSetHelp && (
          <div className="mb-4 p-3 rounded-lg border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-950 text-sm text-orange-900 dark:text-orange-200 print:hidden">
            <strong>Not set</strong> is stock and sales without a {meta.group.toLowerCase()}. {meta.notSetHelp} The more items have it, the more this report shows.
          </div>
        )}
        {isLoss && (
          <p className="text-xs text-secondary mb-2">Losses come from stock records marked Damaged, Theft or Expired, and stock counts that came up short. Value is at cost where known, else the selling price.</p>
        )}
        {!isLoss && s.otherSalesUnits > 0 && (
          <p className="text-xs text-secondary mb-2">{fmtNum(s.otherSalesUnits)} units ({money(s.otherSalesRevenue)}) sold in the period are no longer linked to an item and aren&apos;t counted.</p>
        )}

        <div className="card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3 print:hidden">
            <span className="text-sm text-secondary">{shown.length} {shown.length === 1 ? 'group' : 'groups'} · click one to see its items</span>
            <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={`🔍 Search ${meta.group.toLowerCase()} or item...`} className="input-field text-sm w-full sm:w-64" />
          </div>

          {shown.length === 0 ? (
            <p className="text-secondary py-6 text-center">
              {search ? `Nothing matches “${search}”.` : isLoss ? 'No stock losses recorded in this period.' : 'No stock or sales in this period.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 dark:bg-gray-800 text-secondary">
                  <tr>
                    <th className="text-left p-2">{meta.group}</th>
                    <th className="text-right p-2">{soldLabel}</th>
                    <th className="text-right p-2">{valueLabel}</th>
                    <th className="text-left p-2 w-48 hidden md:table-cell">{isLoss ? 'Share of loss' : 'Share (sales / stock)'}</th>
                    {isMarkdown && <th className="text-right p-2 hidden sm:table-cell">Till discounts</th>}
                    <th className="text-right p-2 hidden sm:table-cell">Stock units</th>
                    <th className="text-right p-2">Stock value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                  {pageGroups.map(g => (<Fragment key={g.label}>
                    <tr onClick={() => setOpen(open === g.label ? null : g.label)}
                      className={`cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800 ${g.isNotSet ? 'text-secondary italic' : ''}`}>
                      <td className="p-2 font-medium">
                        <span className="print:hidden">{open === g.label ? '▾' : '▸'} </span>{g.label}
                        <span className="text-xs text-secondary font-normal not-italic"> · {g.itemCount} items</span>
                      </td>
                      <td className="p-2 text-right">{fmtNum(g.unitsSold)}</td>
                      <td className="p-2 text-right">{money(g.revenue)}</td>
                      <td className="p-2 hidden md:table-cell">
                        <div className={`h-2 rounded ${isLoss ? 'bg-red-500' : 'bg-blue-500'}`} style={{ width: `${(g.salesShare / maxShare) * 100}%` }} title={`${pct(g.salesShare)} of ${isLoss ? 'loss' : 'sales'}`} />
                        {!isLoss && <div className="h-2 mt-0.5 rounded bg-gray-400 dark:bg-gray-500" style={{ width: `${(g.stockShare / maxShare) * 100}%` }} title={`${pct(g.stockShare)} of stock value`} />}
                        <div className="text-[10px] text-secondary">{isLoss ? pct(g.salesShare) : `${pct(g.salesShare)} / ${pct(g.stockShare)}`}</div>
                      </td>
                      {isMarkdown && <td className="p-2 text-right hidden sm:table-cell">{money(g.discountGiven)}</td>}
                      <td className="p-2 text-right hidden sm:table-cell">{fmtNum(g.stockUnits)}</td>
                      <td className="p-2 text-right">{money(g.stockValue)}</td>
                    </tr>
                    {open === g.label && (
                      <tr>
                        <td colSpan={cols + 1} className="p-0 bg-gray-50 dark:bg-gray-900">
                          <ul className="divide-y divide-gray-100 dark:divide-gray-800 max-h-[28rem] overflow-y-auto">
                            {g.items.filter(itemMatches).map(i => (
                              <li key={i.key} className="flex items-center gap-3 px-4 py-2">
                                <Thumb url={i.thumbnailUrl} />
                                <div className="flex-1 min-w-0">
                                  <div className="font-medium text-primary truncate">{i.name}</div>
                                  <div className="text-xs text-secondary">
                                    {i.sku || '—'}{i.kind === 'bale' ? ' · bale' : ''} · {money(i.price)}
                                    {isMarkdown && i.markdownPct > 0 ? ` · ${i.markdownPct}% off now` : ''}
                                  </div>
                                </div>
                                <div className="text-right text-xs">
                                  <div><strong>{fmtNum(i.unitsSold)}</strong> {isLoss ? 'lost' : 'sold'} · {money(i.revenue)}</div>
                                  <div className="text-secondary">{fmtNum(i.stock)} in stock</div>
                                </div>
                              </li>
                            ))}
                            {g.itemCount > g.items.length && <li className="px-4 py-2 text-xs text-secondary">Showing the top {g.items.length} of {g.itemCount} items.</li>}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>))}
                </tbody>
              </table>
            </div>
          )}
          {shown.length > PAGE_SIZE && (
            <div className="mt-3 print:hidden">
              <Pagination currentPage={currentPage} totalPages={totalPages} totalItems={shown.length} pageSize={PAGE_SIZE} onPageChange={setPage} />
            </div>
          )}
        </div>
      </>)}
    </div>
  )
}
