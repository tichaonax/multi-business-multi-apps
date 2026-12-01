'use client'

export const dynamic = 'force-dynamic'

import { useState, useEffect, useMemo } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { ContentLayout } from '@/components/layout/content-layout'
import { toYmd } from '@/lib/date-range-presets' // MBM-383: local day, not the UTC one
import { DateRangeSelector, DateRange } from '@/components/reports/date-range-selector'
import { getEffectivePermissions } from '@/lib/permission-utils'
import {
  BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  LineChart, Line,
} from 'recharts'
import Link from 'next/link'
import { ServiceCategoryPicker } from '@/components/common/service-category-picker'

// ─── Types ────────────────────────────────────────────────────────────────────

type Group = 'CONTRACTOR' | 'SUPPLIER'

interface GroupTotal {
  group: Group
  totalPaid: number
  paymentCount: number
  uniquePayees: number
}

interface PayeeRow {
  payeeId: string
  payeeName: string
  payeeEmoji: string | null
  serviceType: string | null
  businessId: string | null
  totalPaid: number
  paymentCount: number
  lastPayment: string
}

interface MonthRow {
  month: string
  label: string
  totalPaid: number
  paymentCount: number
}

interface CategoryRow {
  categoryId: string
  categoryName: string
  emoji: string
  totalPaid: number
  paymentCount: number
}

interface InsightsData {
  groupTotals: GroupTotal[]
  topPayees: PayeeRow[]
  monthlyTrend: MonthRow[]
  categoryBreakdown: CategoryRow[]
  allPayees: PayeeRow[]
}

interface PayeePayment {
  id: string
  amount: number
  paymentDate: string
  category: { id: string; name: string; emoji: string } | null
  receiptNumber: string | null
  notes: string | null
  status: string
  expenseAccount: { id: string; accountName: string; accountNumber: string }
  createdBy: { id: string; name: string } | null
}

interface PayeeDetail {
  payee: { id: string; type: string; name: string }
  totalPaid: number
  paymentCount: number
  accountsCount: number
  payments: PayeePayment[]
  pagination: { total: number; limit: number; offset: number; hasMore: boolean }
}

// ─── Config ───────────────────────────────────────────────────────────────────

const TABS: { label: string; value: Group; activeCard: string; activeTab: string; textColor: string }[] = [
  {
    label: 'Contractors',
    value: 'CONTRACTOR',
    activeCard: 'border-amber-400 bg-amber-50 dark:bg-amber-900/20',
    activeTab:  'border-amber-500 text-amber-700 dark:text-amber-300',
    textColor:  'text-amber-700 dark:text-amber-300',
  },
  {
    label: 'Suppliers',
    value: 'SUPPLIER',
    activeCard: 'border-green-400 bg-green-50 dark:bg-green-900/20',
    activeTab:  'border-green-500 text-green-700 dark:text-green-300',
    textColor:  'text-green-700 dark:text-green-300',
  },
]

const GROUP_COLORS: Record<Group, string> = {
  CONTRACTOR: '#f59e0b',
  SUPPLIER:   '#22c55e',
}

const CATEGORY_COLORS = ['#6366f1', '#ec4899', '#f97316', '#14b8a6', '#8b5cf6', '#ef4444', '#84cc16', '#06b6d4', '#f43f5e', '#a855f7']

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fmt = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n)
const fmtFull = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
const fmtDateTime = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function payeeApiType(group: Group) {
  return group === 'SUPPLIER' ? 'SUPPLIER' : 'PERSON'
}

function payeeHistoryUrl(payeeId: string, group: Group) {
  return `/expense-accounts/reports/payee-history?payeeType=${payeeApiType(group)}&payeeId=${payeeId}`
}

function defaultDateRange(): DateRange {
  const end = new Date()
  const start = new Date()
  start.setDate(1); start.setHours(0, 0, 0, 0) /* MBM-345: month to date */
  return { start, end }
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function PayeeInsightsPage() {
  const { data: session, status } = useSession()
  const router = useRouter()

  const [activeGroup, setActiveGroup] = useState<Group>('CONTRACTOR')
  const [dateRange, setDateRange] = useState<DateRange>(defaultDateRange())
  const [allTime, setAllTime] = useState(false)
  const [data, setData] = useState<InsightsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  const [editingPayee, setEditingPayee] = useState<{ payeeId: string; payeeName: string; currentEmoji: string | null; currentServiceType: string | null; businessId: string | null } | null>(null)
  const [editEmoji, setEditEmoji] = useState('')
  const [editServiceType, setEditServiceType] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Payee payment-history popup — clicking a payee name (or a bar in the
  // "Top Payees" chart) opens this instead of navigating away, matching the
  // same MBM-299 pattern used on the Payee Analysis report.
  const [viewPayee, setViewPayee] = useState<{ payeeId: string; payeeName: string; group: Group } | null>(null)
  const [viewDetail, setViewDetail] = useState<PayeeDetail | null>(null)
  const [viewLoading, setViewLoading] = useState(false)
  const [viewError, setViewError] = useState<string | null>(null)

  function openPayeePayments(p: { payeeId: string; payeeName: string }, group: Group = activeGroup) {
    setViewPayee({ payeeId: p.payeeId, payeeName: p.payeeName, group })
    setViewDetail(null)
    setViewError(null)
    setViewLoading(true)
    const params = new URLSearchParams({ limit: '50' })
    if (!allTime) {
      params.set('startDate', toYmd(dateRange.start))
      params.set('endDate', toYmd(dateRange.end))
    }
    fetch(`/api/expense-account/payees/${payeeApiType(group)}/${p.payeeId}/payments?${params}`, { credentials: 'include' })
      .then(async (res) => {
        if (res.ok) {
          const json = await res.json()
          setViewDetail(json.data)
        } else {
          const err = await res.json().catch(() => ({}))
          setViewError(err?.error || `Failed to load payments (HTTP ${res.status})`)
        }
      })
      .catch(() => setViewError('Network error — could not load payments'))
      .finally(() => setViewLoading(false))
  }

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/auth/signin')
  }, [status, router])

  useEffect(() => {
    if (status !== 'authenticated') return
    const permissions = getEffectivePermissions(session?.user)
    if (!permissions.canViewExpenseReports) {
      router.push('/expense-accounts')
      return
    }
    loadData()
  }, [status, session, activeGroup, dateRange, allTime])

  async function loadData() {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ group: activeGroup })
      if (!allTime) {
        params.set('startDate', toYmd(dateRange.start))
        params.set('endDate', toYmd(dateRange.end))
      }
      const res = await fetch(`/api/expense-account/reports/payee-insights?${params}`, { credentials: 'include' })
      const json = await res.json()
      if (!res.ok) { setError(json.error || 'Failed to load insights'); return }
      setData(json.data)
    } catch {
      setError('Failed to load insights')
    } finally {
      setLoading(false)
    }
  }

  function openEdit(p: PayeeRow) {
    setEditingPayee({ payeeId: p.payeeId, payeeName: p.payeeName, currentEmoji: p.payeeEmoji, currentServiceType: p.serviceType, businessId: p.businessId })
    setEditEmoji(p.payeeEmoji || '')
    setEditServiceType(p.serviceType || null)
  }

  async function savePayeeEmoji() {
    if (!editingPayee) return
    setSaving(true)
    try {
      if (activeGroup === 'CONTRACTOR') {
        await fetch(`/api/persons/${editingPayee.payeeId}`, {
          method: 'PUT',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serviceType: editServiceType, emoji: editEmoji }),
        })
      } else if (editingPayee.businessId) {
        await fetch(`/api/business/${editingPayee.businessId}/suppliers/${editingPayee.payeeId}`, {
          method: 'PUT',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ emoji: editEmoji }),
        })
      }
      const updateRows = (rows: PayeeRow[]) =>
        rows.map((p) => p.payeeId === editingPayee.payeeId ? { ...p, payeeEmoji: editEmoji || null, serviceType: editServiceType } : p)
      setData((prev) => prev ? { ...prev, allPayees: updateRows(prev.allPayees), topPayees: updateRows(prev.topPayees) } : prev)
      setEditingPayee(null)
    } catch {
      // silent
    } finally {
      setSaving(false)
    }
  }

  const filteredPayees = useMemo(() => {
    if (!data) return []
    if (!search.trim()) return data.allPayees
    const q = search.toLowerCase()
    return data.allPayees.filter((p) => p.payeeName.toLowerCase().includes(q))
  }, [data, search])

  const activeTab = TABS.find((t) => t.value === activeGroup)!

  const comparisonData = useMemo(() => {
    if (!data) return []
    return data.groupTotals.map((g) => ({
      name: TABS.find((t) => t.value === g.group)?.label || g.group,
      Total: g.totalPaid,
      fill: GROUP_COLORS[g.group],
    }))
  }, [data])

  if (status === 'loading') return null

  return (
    <ContentLayout title="Payee Expense Insights">
      <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-primary">Payee Expense Insights</h1>
            <p className="text-sm text-secondary mt-0.5">Spending breakdown across contractors and suppliers</p>
          </div>
          <Link href="/expense-accounts/reports" className="text-sm text-secondary hover:text-primary underline">
            ← Reports Hub
          </Link>
        </div>

        {/* Date filter */}
        <DateRangeSelector
          value={dateRange}
          onChange={(r) => { setDateRange(r); setAllTime(false) }}
          showAllTime
          allTime={allTime}
          onAllTimeChange={setAllTime}
        />

        {/* Error */}
        {error && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 text-red-700 dark:text-red-300 text-sm">
            {error}
          </div>
        )}

        {/* Group summary cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {TABS.map((tab) => {
            const gt = data?.groupTotals.find((g) => g.group === tab.value)
            const isActive = activeGroup === tab.value
            return (
              <button
                key={tab.value}
                onClick={() => { setActiveGroup(tab.value); setSearch('') }}
                className={`text-left p-4 rounded-lg border-2 transition-all ${
                  isActive ? tab.activeCard : 'border-border bg-card hover:border-gray-300 dark:hover:border-gray-600'
                }`}
              >
                <div className={`text-xs font-semibold uppercase tracking-wide mb-1 ${isActive ? tab.textColor : 'text-secondary'}`}>
                  {tab.label}
                </div>
                {loading || !gt ? (
                  <div className="animate-pulse space-y-1">
                    <div className="h-7 w-24 bg-gray-200 dark:bg-gray-700 rounded" />
                    <div className="h-3 w-16 bg-gray-200 dark:bg-gray-700 rounded" />
                  </div>
                ) : (
                  <>
                    <div className="text-2xl font-bold text-primary">{fmt(gt.totalPaid)}</div>
                    <div className="text-xs text-secondary mt-0.5">
                      {gt.paymentCount} payment{gt.paymentCount !== 1 ? 's' : ''} · {gt.uniquePayees} payee{gt.uniquePayees !== 1 ? 's' : ''}
                    </div>
                  </>
                )}
              </button>
            )
          })}
        </div>

        {/* Group comparison bar chart */}
        <div className="bg-card border border-border rounded-lg p-4">
          <h2 className="text-sm font-semibold text-secondary mb-3">Spending by Group</h2>
          {loading ? (
            <div className="h-40 animate-pulse bg-gray-100 dark:bg-gray-800 rounded" />
          ) : (
            <ResponsiveContainer width="100%" height={160}>
              <BarChart data={comparisonData} barSize={64}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="name" tick={{ fontSize: 13 }} />
                <YAxis tickFormatter={(v) => fmt(v)} tick={{ fontSize: 11 }} width={80} />
                <Tooltip formatter={(v: number) => [fmtFull(v), 'Total Paid']} />
                <Bar dataKey="Total" radius={[4, 4, 0, 0]}>
                  {comparisonData.map((entry, i) => (
                    <Cell key={i} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Tabs */}
        <div className="border-b border-border">
          <div className="flex gap-1">
            {TABS.map((tab) => (
              <button
                key={tab.value}
                onClick={() => { setActiveGroup(tab.value); setSearch('') }}
                className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                  activeGroup === tab.value ? tab.activeTab : 'border-transparent text-secondary hover:text-primary'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Charts row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Top payees bar chart */}
          <div className="bg-card border border-border rounded-lg p-4">
            <h2 className="text-sm font-semibold text-secondary mb-3">
              Top {activeTab.label} by Amount <span className="text-xs font-normal text-secondary">(click a bar for details)</span>
            </h2>
            {loading ? (
              <div className="h-56 animate-pulse bg-gray-100 dark:bg-gray-800 rounded" />
            ) : !data?.topPayees.length ? (
              <div className="h-56 flex items-center justify-center text-secondary text-sm">No payments in this period</div>
            ) : (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart
                  data={data.topPayees.map((p) => ({ name: p.payeeName.split(' ').slice(0, 2).join(' '), amount: p.totalPaid, payeeId: p.payeeId, fullName: p.payeeName }))}
                  layout="vertical"
                  barSize={16}
                  margin={{ left: 0, right: 16 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                  <XAxis type="number" tickFormatter={(v) => fmt(v)} tick={{ fontSize: 10 }} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11 }} width={90} />
                  <Tooltip formatter={(v: number) => [fmtFull(v), 'Total Paid']} />
                  <Bar
                    dataKey="amount"
                    fill={GROUP_COLORS[activeGroup]}
                    radius={[0, 4, 4, 0]}
                    cursor="pointer"
                    onClick={(entry: any) => {
                      const d = entry?.payload ?? entry
                      openPayeePayments({ payeeId: d.payeeId, payeeName: d.fullName })
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Monthly trend line chart */}
          <div className="bg-card border border-border rounded-lg p-4">
            <h2 className="text-sm font-semibold text-secondary mb-3">Monthly Spending Trend</h2>
            {loading ? (
              <div className="h-56 animate-pulse bg-gray-100 dark:bg-gray-800 rounded" />
            ) : !data?.monthlyTrend.length ? (
              <div className="h-56 flex items-center justify-center text-secondary text-sm">No data for this period</div>
            ) : (
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={data.monthlyTrend} margin={{ left: 0, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                  <YAxis tickFormatter={(v) => fmt(v)} tick={{ fontSize: 10 }} width={80} />
                  <Tooltip formatter={(v: number) => [fmtFull(v), 'Total Paid']} />
                  <Line type="monotone" dataKey="totalPaid" stroke={GROUP_COLORS[activeGroup]} strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Category breakdown chart */}
        <div className="bg-card border border-border rounded-lg p-4">
          <h2 className="text-sm font-semibold text-secondary mb-3">Spending by Category — {activeTab.label}</h2>
          {loading ? (
            <div className="h-48 animate-pulse bg-gray-100 dark:bg-gray-800 rounded" />
          ) : !data?.categoryBreakdown.length ? (
            <div className="h-48 flex items-center justify-center text-secondary text-sm">No category data in this period</div>
          ) : (
            <ResponsiveContainer width="100%" height={180}>
              <BarChart
                data={data.categoryBreakdown.map((c, i) => ({
                  name: `${c.emoji} ${c.categoryName}`,
                  amount: c.totalPaid,
                }))}
                barSize={32}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={48} />
                <YAxis tickFormatter={(v) => fmt(v)} tick={{ fontSize: 10 }} width={80} />
                <Tooltip formatter={(v: number) => [fmtFull(v), 'Total Paid']} />
                <Bar dataKey="amount" radius={[4, 4, 0, 0]}>
                  {data.categoryBreakdown.map((_, i) => (
                    <Cell key={i} fill={CATEGORY_COLORS[i % CATEGORY_COLORS.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Payee table with search */}
        <div className="bg-card border border-border rounded-lg">
          <div className="p-4 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-primary">{activeTab.label} — All Payees</h2>
              {!loading && data && (
                <p className="text-xs text-secondary mt-0.5">
                  {search ? `${filteredPayees.length} of ${data.allPayees.length}` : data.allPayees.length} payee{data.allPayees.length !== 1 ? 's' : ''}
                </p>
              )}
            </div>
            <input
              type="text"
              placeholder="Search payees..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full sm:w-56 px-3 py-1.5 text-sm border border-border rounded-md bg-background text-primary focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>

          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="animate-pulse h-10 bg-gray-100 dark:bg-gray-800 rounded" />
              ))}
            </div>
          ) : filteredPayees.length === 0 ? (
            <div className="p-8 text-center text-secondary text-sm">
              {search ? (
                <>No payees match &quot;{search}&quot;. <button onClick={() => setSearch('')} className="underline text-primary">Clear search</button></>
              ) : (
                `No ${activeTab.label.toLowerCase()} payments found in this period.`
              )}
            </div>
          ) : (
            <>
              {/* Mobile card list (MBM-299 responsive-reports template) */}
              <div className="sm:hidden divide-y divide-border">
                {filteredPayees.map((p) => (
                  <div key={p.payeeId} className="p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="text-base leading-none shrink-0">{p.payeeEmoji || (activeGroup === 'CONTRACTOR' ? '🤝' : '🚚')}</span>
                      <button
                        type="button"
                        onClick={() => openPayeePayments(p)}
                        className="font-medium text-blue-600 dark:text-blue-400 hover:underline text-left"
                      >
                        {p.payeeName}
                      </button>
                      <button
                        onClick={() => openEdit(p)}
                        className="text-gray-300 hover:text-gray-500 dark:hover:text-gray-400 text-xs shrink-0"
                        title="Edit classification"
                      >
                        ✏️
                      </button>
                    </div>
                    {p.serviceType && (
                      <div className="text-xs text-secondary pl-7">{p.serviceType}</div>
                    )}
                    <div className="grid grid-cols-2 gap-x-3 gap-y-2 pt-1">
                      <div>
                        <p className="text-[10px] uppercase tracking-wide text-secondary">Total Paid</p>
                        <p className="font-semibold text-primary">{fmtFull(p.totalPaid)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wide text-secondary">Payments</p>
                        <p className="text-secondary">{p.paymentCount}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wide text-secondary">Last Payment</p>
                        <p className="text-secondary">{p.lastPayment ? new Date(p.lastPayment).toLocaleDateString() : '—'}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop/tablet table */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted border-b border-border">
                    <tr>
                      <th className="text-left px-4 py-3 font-medium text-secondary">Payee</th>
                      <th className="text-right px-4 py-3 font-medium text-secondary">Total Paid</th>
                      <th className="text-right px-4 py-3 font-medium text-secondary">Payments</th>
                      <th className="text-right px-4 py-3 font-medium text-secondary hidden sm:table-cell">Last Payment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredPayees.map((p) => (
                      <tr key={p.payeeId} className="hover:bg-muted/50 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="text-base leading-none shrink-0">{p.payeeEmoji || (activeGroup === 'CONTRACTOR' ? '🤝' : '🚚')}</span>
                            <button
                              type="button"
                              onClick={() => openPayeePayments(p)}
                              className="font-medium text-blue-600 dark:text-blue-400 hover:underline text-left"
                            >
                              {p.payeeName}
                            </button>
                            <button
                              onClick={() => openEdit(p)}
                              className="text-gray-300 hover:text-gray-500 dark:hover:text-gray-400 text-xs shrink-0"
                              title="Edit classification"
                            >
                              ✏️
                            </button>
                          </div>
                          {p.serviceType && (
                            <div className="text-xs text-secondary mt-0.5 pl-7">{p.serviceType}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-primary">{fmtFull(p.totalPaid)}</td>
                        <td className="px-4 py-3 text-right text-secondary">{p.paymentCount}</td>
                        <td className="px-4 py-3 text-right text-secondary hidden sm:table-cell">
                          {p.lastPayment ? new Date(p.lastPayment).toLocaleDateString() : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

      </div>

      {/* Payee payment-history popup — keeps the user on this report instead
          of navigating away; "View Full History" is the only escape hatch. */}
      {viewPayee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setViewPayee(null)}>
          <div
            className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700 shrink-0">
              <div>
                <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{viewPayee.payeeName}</h3>
                {viewDetail && (
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {fmtFull(viewDetail.totalPaid)} · {viewDetail.paymentCount} payment{viewDetail.paymentCount === 1 ? '' : 's'} · {viewDetail.accountsCount} account{viewDetail.accountsCount === 1 ? '' : 's'}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setViewPayee(null)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none shrink-0"
              >
                ×
              </button>
            </div>

            <div className="overflow-y-auto flex-1 px-5 py-3">
              {viewLoading ? (
                <div className="flex items-center justify-center py-12">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600"></div>
                </div>
              ) : viewError ? (
                <div className="text-center py-8 text-sm text-red-500">{viewError}</div>
              ) : !viewDetail || viewDetail.payments.length === 0 ? (
                <div className="text-center py-8 text-sm text-gray-400">No payments found for this payee{!allTime ? ' in the selected date range' : ''}</div>
              ) : (
                <div className="divide-y divide-gray-100 dark:divide-gray-700">
                  {viewDetail.payments.map(pmt => (
                    <div key={pmt.id} className="py-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                          {pmt.category ? `${pmt.category.emoji} ${pmt.category.name}` : 'Uncategorized'}
                        </span>
                        <span className="text-sm font-medium text-red-600 dark:text-red-400 shrink-0">{fmtFull(pmt.amount)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs text-gray-500 dark:text-gray-400">
                        <span>{fmtDateTime(pmt.paymentDate)} · {pmt.expenseAccount.accountName}</span>
                        <span className="capitalize">{pmt.status.toLowerCase()}</span>
                      </div>
                      {pmt.notes && (
                        <p className="text-xs text-gray-600 dark:text-gray-300">{pmt.notes}</p>
                      )}
                      {pmt.receiptNumber && (
                        <p className="text-xs text-gray-400">Receipt #{pmt.receiptNumber}</p>
                      )}
                    </div>
                  ))}
                  {viewDetail.pagination.hasMore && (
                    <p className="text-xs text-gray-400 text-center pt-3">Showing first {viewDetail.pagination.limit} payments — use "View Full History" for more.</p>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-gray-200 dark:border-gray-700 shrink-0">
              <Link
                href={`${payeeHistoryUrl(viewPayee.payeeId, viewPayee.group)}&payeeName=${encodeURIComponent(viewPayee.payeeName)}${allTime ? '&allTime=true' : ''}`}
                className="text-sm text-blue-600 dark:text-blue-400 hover:underline"
              >
                View Full History →
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Edit payee classification modal */}
      {editingPayee && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4"
          onClick={() => setEditingPayee(null)}
        >
          <div
            className="bg-white dark:bg-gray-900 rounded-xl shadow-xl w-full max-w-md p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-1">
              <h3 className="font-semibold text-primary">Edit Payee Classification</h3>
              <button onClick={() => setEditingPayee(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-2xl leading-none w-7 h-7 flex items-center justify-center">×</button>
            </div>
            <p className="text-sm text-secondary mb-4">{editingPayee.payeeName}</p>

            {activeGroup === 'CONTRACTOR' ? (
              <ServiceCategoryPicker
                apiEndpoint="/api/contractor-categories"
                value={editServiceType}
                onChange={(name, emoji) => { setEditServiceType(name || null); setEditEmoji(emoji) }}
              />
            ) : (
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Emoji</label>
                <input
                  type="text"
                  value={editEmoji}
                  onChange={(e) => setEditEmoji(e.target.value)}
                  placeholder="e.g. 🚚"
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm bg-white dark:bg-gray-900 text-primary focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            )}

            <div className="flex gap-2 justify-end mt-4">
              <button
                onClick={() => setEditingPayee(null)}
                className="px-4 py-2 text-sm bg-gray-100 dark:bg-gray-800 text-primary rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700"
              >
                Cancel
              </button>
              <button
                onClick={savePayeeEmoji}
                disabled={saving}
                className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

    </ContentLayout>
  )
}
