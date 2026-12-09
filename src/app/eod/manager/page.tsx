'use client'

// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { useSearchParams, useRouter } from 'next/navigation'
import { ContentLayout } from '@/components/layout/content-layout'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { DateRangeSelector, DateRange } from '@/components/reports/date-range-selector'
import { BackEntryApprovals } from '@/components/eod/back-entry-approvals'

// ── Types ─────────────────────────────────────────────────────────────────────

interface EodRecord {
  id: string
  salespersonId: string
  reportDate: string
  cashAmount: number
  ecocashAmount: number
  notes: string | null
  status: string
  submittedAt: string | null
  isManagerOverride: boolean
  overrideReason: string | null
  salesperson: { id: string; name: string; email: string }
  submittedBy: { id: string; name: string } | null
}

interface Totals { cashTotal: number; ecocashTotal: number }
interface Counts { total: number; pending: number; submitted: number; overridden: number }
interface SavedReportInfo { id: string; managerName: string | null; signedAt: string }

type Tab = 'status' | 'overrides' | 'wifi' | 'back-entry'

// ── Helpers ───────────────────────────────────────────────────────────────────

function getEodReportUrl(businessType?: string) {
  switch (businessType) {
    case 'restaurant': return '/restaurant/reports/end-of-day'
    case 'grocery':    return '/grocery/reports/end-of-day'
    case 'clothing':   return '/clothing/reports/end-of-day'
    case 'hardware':   return '/hardware/reports/end-of-day'
    default:           return '/dashboard'
  }
}

function fmt(n: number) { return `$${Number(n).toFixed(2)}` }

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })
}

function fmtTime(iso: string | null) {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

function StatusBadge({ status, deadlinePassed }: { status: string; deadlinePassed: boolean }) {
  if (status === 'SUBMITTED') return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300">✓ Submitted</span>
  )
  if (status === 'OVERRIDDEN') return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300">Overridden</span>
  )
  // PENDING
  if (deadlinePassed) return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">⚠ Overdue</span>
  )
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">Pending</span>
  )
}

// ── Override modal ────────────────────────────────────────────────────────────

interface OverrideModalProps {
  record: EodRecord
  businessId: string
  onClose: () => void
  onSuccess: () => void
}

function OverrideModal({ record, businessId, onClose, onSuccess }: OverrideModalProps) {
  const [cash, setCash] = useState('')
  const [ecocash, setEcocash] = useState('')
  const [notes, setNotes] = useState('')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!reason.trim()) { setError('Override reason is required'); return }
    setError(null)
    setSubmitting(true)
    try {
      const res = await fetch('/api/eod/salesperson/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId,
          salespersonId: record.salespersonId,
          reportDate: record.reportDate,
          cashAmount: parseFloat(cash) || 0,
          ecocashAmount: parseFloat(ecocash) || 0,
          notes: notes.trim() || undefined,
          overrideReason: reason.trim(),
        }),
      })
      const json = await res.json()
      if (!res.ok) { setError(json.error ?? 'Failed to submit'); return }
      setDone(true)
      setTimeout(() => { onSuccess(); onClose() }, 1200)
    } catch { setError('Network error — please try again') }
    finally { setSubmitting(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-full max-w-md">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-neutral-700">
          <div>
            <h2 className="text-base font-semibold text-gray-900 dark:text-neutral-100">Submit on Behalf</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{record.salesperson.name} · {fmtDate(record.reportDate)}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xl leading-none">✕</button>
        </div>

        {done ? (
          <div className="px-5 py-10 text-center">
            <div className="text-4xl mb-3">✅</div>
            <p className="text-sm font-medium text-green-700 dark:text-green-400">EOD submitted successfully</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="px-5 py-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Cash Collected <span className="text-red-500">*</span></label>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                  <input type="number" min="0" step="0.01" placeholder="0.00" value={cash} onChange={e => setCash(e.target.value)} required
                    className="w-full pl-6 pr-2 py-2 text-sm border border-gray-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-700 text-primary focus:ring-2 focus:ring-blue-500 focus:border-transparent" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">EcoCash Collected <span className="text-red-500">*</span></label>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                  <input type="number" min="0" step="0.01" placeholder="0.00" value={ecocash} onChange={e => setEcocash(e.target.value)} required
                    className="w-full pl-6 pr-2 py-2 text-sm border border-gray-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-700 text-primary focus:ring-2 focus:ring-blue-500 focus:border-transparent" />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Notes <span className="text-gray-400 font-normal">(optional)</span></label>
              <textarea rows={2} placeholder="Any relevant comments..." value={notes} onChange={e => setNotes(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-neutral-600 rounded-lg bg-white dark:bg-neutral-700 text-primary focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none" />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Override Reason <span className="text-red-500">*</span></label>
              <textarea rows={2} placeholder="Why are you submitting on behalf of this salesperson?" value={reason} onChange={e => setReason(e.target.value)} required
                className="w-full px-3 py-2 text-sm border border-orange-300 dark:border-orange-700 rounded-lg bg-orange-50 dark:bg-orange-900/20 text-primary focus:ring-2 focus:ring-orange-500 focus:border-transparent resize-none" />
            </div>

            {error && <p className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-3 py-2 rounded-lg">{error}</p>}

            <div className="flex gap-3 pt-1">
              <button type="button" onClick={onClose}
                className="flex-1 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-neutral-700 rounded-lg hover:bg-gray-200 dark:hover:bg-neutral-600 transition-colors">
                Cancel
              </button>
              <button type="submit" disabled={submitting}
                className="flex-1 px-4 py-2 text-sm font-medium text-white bg-orange-600 rounded-lg hover:bg-orange-700 disabled:opacity-50 transition-colors">
                {submitting ? 'Submitting…' : 'Submit Override'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function ManagerEodPage() {
  const { currentBusiness, currentBusinessId, hasPermission, isSystemAdmin, loading: bizLoading } = useBusinessPermissionsContext()
  const searchParams = useSearchParams()
  const router = useRouter()

  const [tab, setTab] = useState<Tab>('status')
  // MBM-396: the back-entry notification links to ?tab=back-entry
  const tabParam = searchParams?.get('tab')
  useEffect(() => { if (tabParam === 'back-entry') setTab('back-entry') }, [tabParam])

  const [dateRange, setDateRange] = useState<DateRange>(() => {
    const initDate = searchParams.get('date')
    const d = initDate ? new Date(initDate + 'T00:00:00') : new Date()
    d.setHours(0, 0, 0, 0)
    return { start: d, end: d }
  })
  const [overrideDateRange, setOverrideDateRange] = useState<DateRange>(() => {
    const end = new Date(); end.setHours(23, 59, 59, 999)
    const start = new Date(); start.setDate(start.getDate() - 30); start.setHours(0, 0, 0, 0)
    return { start, end }
  })
  const [overrideAllTime, setOverrideAllTime] = useState(false)

  const selectedDate = dateRange.start.toISOString().split('T')[0]
  const isMultiDay = dateRange.start.toISOString().split('T')[0] !== dateRange.end.toISOString().split('T')[0]

  const [records, setRecords] = useState<EodRecord[]>([])
  const [totals, setTotals] = useState<Totals>({ cashTotal: 0, ecocashTotal: 0 })
  const [counts, setCounts] = useState<Counts>({ total: 0, pending: 0, submitted: 0, overridden: 0 })
  const [loading, setLoading] = useState(false)
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'SUBMITTED' | 'OVERRIDDEN'>('ALL')

  const [overrides, setOverrides] = useState<EodRecord[]>([])
  const [overridesLoading, setOverridesLoading] = useState(false)

  const [overrideModal, setOverrideModal] = useState<EodRecord | null>(null)

  const [savedReport, setSavedReport] = useState<SavedReportInfo | null | 'checking'>('checking')

  const [wifiSales, setWifiSales] = useState<any>(null)
  const [wifiLoading, setWifiLoading] = useState(false)

  const canAccess = isSystemAdmin || hasPermission('canCloseBooks')
  const canViewOrders = isSystemAdmin || hasPermission('canAccessFinancialData')

  // Per-record deadline check: past dates are always overdue
  function isDeadlinePassed(recordDateIso: string) {
    const today = new Date().toISOString().split('T')[0]
    const recordDate = recordDateIso.slice(0, 10)
    if (recordDate < today) return true
    const t = currentBusiness?.eodDeadlineTime
    if (!t) return false
    const [h, m] = t.split(':').map(Number)
    const now = new Date()
    return now.getHours() > h || (now.getHours() === h && now.getMinutes() >= m)
  }

  function ordersUrl(dateIso: string) {
    const date = dateIso.slice(0, 10)
    return `/reports/orders?businessId=${currentBusinessId}&from=${date}&to=${date}`
  }

  const fetchRecords = useCallback(async () => {
    if (!currentBusinessId) return
    setLoading(true)
    try {
      const from = dateRange.start.toISOString().split('T')[0]
      const to = dateRange.end.toISOString().split('T')[0]
      const res = await fetch(`/api/eod/salesperson/all?businessId=${currentBusinessId}&from=${from}&to=${to}`)
      const json = await res.json()
      if (json.success) {
        setRecords(json.data)
        setTotals(json.totals)
        setCounts(json.counts)
      }
    } finally { setLoading(false) }
  }, [currentBusinessId, dateRange])

  const fetchOverrides = useCallback(async () => {
    if (!currentBusinessId) return
    setOverridesLoading(true)
    try {
      const from = overrideDateRange.start.toISOString().split('T')[0]
      const to = overrideDateRange.end.toISOString().split('T')[0]
      const params = new URLSearchParams({ businessId: currentBusinessId })
      if (!overrideAllTime) { params.set('from', from); params.set('to', to) }
      const res = await fetch(`/api/eod/overrides?${params}`)
      const json = await res.json()
      if (json.success) setOverrides(json.data)
    } finally { setOverridesLoading(false) }
  }, [currentBusinessId, overrideDateRange, overrideAllTime])

  const fetchWifiSales = useCallback(async () => {
    if (!currentBusinessId) return
    setWifiLoading(true)
    try {
      const startDate = new Date(dateRange.start); startDate.setHours(0, 0, 0, 0)
      const endDate = new Date(dateRange.end); endDate.setHours(23, 59, 59, 999)
      const res = await fetch(`/api/business/${currentBusinessId}/wifi-token-sales?startDate=${startDate.toISOString()}&endDate=${endDate.toISOString()}&limit=100`)
      const json = await res.json()
      if (json.success) setWifiSales(json)
    } finally { setWifiLoading(false) }
  }, [currentBusinessId, dateRange])

  useEffect(() => { if (tab === 'status') fetchRecords() }, [fetchRecords, tab])
  useEffect(() => { if (tab === 'overrides') fetchOverrides() }, [fetchOverrides, tab])
  useEffect(() => { if (tab === 'wifi') fetchWifiSales() }, [fetchWifiSales, tab])

  useEffect(() => {
    if (!currentBusinessId) return
    const date = dateRange.start.toISOString().split('T')[0]
    setSavedReport('checking')
    fetch(`/api/reports/save?businessId=${currentBusinessId}&reportType=END_OF_DAY&reportDate=${date}`)
      .then(r => r.json())
      .then(d => {
        if (d.canSave === false && d.existingReport) {
          setSavedReport({ id: d.existingReport.id, managerName: d.existingReport.managerName, signedAt: d.existingReport.signedAt })
        } else {
          setSavedReport(null)
        }
      })
      .catch(() => setSavedReport(null))
  }, [currentBusinessId, dateRange])

  if (bizLoading) return (
    <ContentLayout title="Staff EOD Status"><div className="text-sm text-gray-500 py-8 text-center">Loading…</div></ContentLayout>
  )

  if (!canAccess) return (
    <ContentLayout title="Staff EOD Status">
      <div className="text-sm text-red-600 py-8 text-center">You do not have permission to view this page.</div>
    </ContentLayout>
  )

  if (!currentBusiness?.requireSalespersonEod) return (
    <ContentLayout title="Staff EOD Status">
      <div className="text-sm text-gray-500 py-8 text-center">Salesperson EOD reporting is not enabled for this business.</div>
      {/* MBM-396: back-entry days are approved here whether or not salesperson EOD is on */}
      {currentBusinessId && (
        <div className="mt-2">
          <h2 className="text-lg font-semibold mb-3 text-gray-900 dark:text-neutral-100">⏪ Back-entry days</h2>
          <BackEntryApprovals businessId={currentBusinessId} />
        </div>
      )}
    </ContentLayout>
  )

  return (
    <ContentLayout
        title="Staff EOD Status"
        breadcrumb={[
          { label: 'Dashboard', href: '/dashboard' },
          { label: 'Staff EOD Status', isActive: true },
        ]}
      >
        {/* Back link */}
        <div className="mb-4">
          <Link
            href={getEodReportUrl(currentBusiness?.businessType)}
            className="inline-flex items-center gap-1.5 text-sm text-blue-600 dark:text-blue-400 hover:underline font-medium"
          >
            ← Back to EOD Report
          </Link>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 mb-6 border-b border-gray-200 dark:border-neutral-700">
          {(['status', 'wifi', 'overrides', 'back-entry'] as Tab[]).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${tab === t
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'}`}>
              {t === 'status' ? "Today's Status" : t === 'wifi' ? '📶 WiFi Sales' : t === 'back-entry' ? '⏪ Back-entry days' : 'Override Log'}
            </button>
          ))}
        </div>

        {/* ── TODAY'S STATUS TAB ── */}
        {tab === 'status' && (
          <div className="space-y-5">
            {/* Date selector */}
            <DateRangeSelector
              value={dateRange}
              onChange={range => { setDateRange(range); setStatusFilter('ALL') }}
            />

            {/* Status filter pills */}
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { key: 'ALL', label: `All (${counts.total})` },
                  { key: 'PENDING', label: `Pending (${counts.pending})`, activeColor: 'bg-amber-500 text-white', inactiveColor: 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300' },
                  { key: 'SUBMITTED', label: `Submitted (${counts.submitted})`, activeColor: 'bg-green-600 text-white', inactiveColor: 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300' },
                  { key: 'OVERRIDDEN', label: `Overridden (${counts.overridden})`, activeColor: 'bg-orange-600 text-white', inactiveColor: 'bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300' },
                ] as const
              ).map(pill => (
                <button
                  key={pill.key}
                  onClick={() => setStatusFilter(pill.key)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                    statusFilter === pill.key
                      ? (pill.key === 'ALL' ? 'bg-blue-600 text-white' : pill.activeColor)
                      : (pill.key === 'ALL' ? 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700' : pill.inactiveColor + ' hover:opacity-80')
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            {loading ? (
              <div className="text-sm text-gray-500 py-8 text-center">Loading…</div>
            ) : records.length === 0 ? (
              <div className="text-sm text-gray-500 py-8 text-center">No salesperson EOD records for this date.</div>
            ) : (
              <>
                {/* Records table */}
                {(() => {
                  const filteredRecords = statusFilter === 'ALL' ? records : records.filter(r => r.status === statusFilter)
                  return (
                <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-neutral-700">
                  {filteredRecords.length === 0 ? (
                    <div className="text-center py-10 text-gray-500 dark:text-gray-400">
                      <p className="text-2xl mb-2">🔍</p>
                      <p className="text-sm font-medium">No records match the selected filter.</p>
                    </div>
                  ) : (
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 dark:bg-neutral-800/60 text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide">
                      <tr>
                        {isMultiDay && <th className="px-4 py-3 text-left">Date</th>}
                        <th className="px-4 py-3 text-left">Salesperson</th>
                        <th className="px-4 py-3 text-left">Status</th>
                        <th className="px-4 py-3 text-right">Cash</th>
                        <th className="px-4 py-3 text-right">EcoCash</th>
                        <th className="px-4 py-3 text-left">Submitted</th>
                        <th className="px-4 py-3 text-left">Notes</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-neutral-700">
                      {records.map(r => (
                        <tr
                          key={r.id}
                          className={`bg-white dark:bg-neutral-800 ${canViewOrders ? 'cursor-pointer hover:bg-blue-50 dark:hover:bg-blue-900/20' : 'hover:bg-gray-50 dark:hover:bg-neutral-750'}`}
                          onClick={() => canViewOrders && router.push(ordersUrl(r.reportDate))}
                        >
                          {isMultiDay && (
                            <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs whitespace-nowrap">{fmtDate(r.reportDate)}</td>
                          )}
                          <td className="px-4 py-3 font-medium text-gray-900 dark:text-neutral-100">{r.salesperson.name}</td>
                          <td className="px-4 py-3">
                            <StatusBadge status={r.status} deadlinePassed={isDeadlinePassed(r.reportDate)} />
                          </td>
                          <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300">{r.status !== 'PENDING' ? fmt(r.cashAmount) : '—'}</td>
                          <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300">{r.status !== 'PENDING' ? fmt(r.ecocashAmount) : '—'}</td>
                          <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs">
                            {r.submittedAt ? fmtTime(r.submittedAt) : '—'}
                            {r.isManagerOverride && r.submittedBy && (
                              <span className="block text-orange-500 dark:text-orange-400">by {r.submittedBy.name}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs max-w-[180px] truncate">{r.notes ?? '—'}</td>
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={e => { e.stopPropagation(); setOverrideModal(r) }}
                              className="text-xs font-medium px-2.5 py-1 rounded-md bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300 hover:bg-orange-200 dark:hover:bg-orange-900/60 transition-colors">
                              {r.status === 'PENDING' ? 'Submit on behalf' : 'Override'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    {/* Totals row */}
                    {counts.submitted + counts.overridden > 0 && (
                      <tfoot className="bg-gray-50 dark:bg-neutral-800/60 text-xs font-semibold text-gray-700 dark:text-gray-300">
                        <tr>
                          <td className="px-4 py-3" colSpan={2}>Totals (submitted)</td>
                          <td className="px-4 py-3 text-right">{fmt(totals.cashTotal)}</td>
                          <td className="px-4 py-3 text-right">{fmt(totals.ecocashTotal)}</td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                  )}
                </div>
                  )
                })()}

                {/* All pending warning */}
                {counts.pending > 0 && (
                  <div className="px-4 py-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-800 dark:text-amber-300">
                    ⚠ {counts.pending} salesperson{counts.pending > 1 ? 's have' : ' has'} not submitted their EOD report.
                    The manager EOD cannot be closed until all reports are submitted.
                  </div>
                )}
              </>
            )}

            {/* CTA: view saved report, or close books when all submitted */}
            {!loading && savedReport !== 'checking' && (
              savedReport ? (
                <div className="flex items-center justify-between gap-4 px-4 py-3 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-700 rounded-lg">
                  <div>
                    <p className="text-sm font-semibold text-indigo-800 dark:text-indigo-200">EOD report saved</p>
                    <p className="text-xs text-indigo-600 dark:text-indigo-400 mt-0.5">
                      Signed off by {savedReport.managerName ?? 'manager'} at {fmtTime(savedReport.signedAt)}
                    </p>
                  </div>
                  <Link
                    href={`/${currentBusiness?.businessType}/reports/saved/${savedReport.id}`}
                    className="shrink-0 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-lg transition-colors"
                  >
                    View Saved Report →
                  </Link>
                </div>
              ) : counts.pending === 0 && counts.total > 0 ? (
                <div className="flex items-center justify-between gap-4 px-4 py-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-lg">
                  <div>
                    <p className="text-sm font-semibold text-green-800 dark:text-green-200">All reports submitted — ready to close</p>
                    <p className="text-xs text-green-600 dark:text-green-400 mt-0.5">
                      {counts.submitted + counts.overridden} of {counts.total} salesperson{counts.total !== 1 ? 's' : ''} submitted for {new Date(selectedDate + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </p>
                  </div>
                  <Link
                    href={getEodReportUrl(currentBusiness?.businessType)}
                    className="shrink-0 px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-sm font-semibold rounded-lg transition-colors"
                  >
                    Close Books →
                  </Link>
                </div>
              ) : null
            )}
          </div>
        )}

        {/* ── WIFI SALES TAB ── */}
        {tab === 'wifi' && (
          <div className="space-y-5">
            <DateRangeSelector
              value={dateRange}
              onChange={setDateRange}
            />

            {wifiLoading ? (
              <div className="text-sm text-gray-500 py-8 text-center">Loading…</div>
            ) : !wifiSales || wifiSales.summary?.total?.count === 0 ? (
              <div className="text-sm text-gray-500 py-8 text-center">No WiFi token sales for this date.</div>
            ) : (
              <>
                {/* Summary cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-white dark:bg-neutral-800 rounded-xl border border-gray-200 dark:border-neutral-700 p-4">
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Total Tokens Sold</p>
                    <p className="text-2xl font-bold text-gray-900 dark:text-neutral-100">{wifiSales.summary.total.count}</p>
                  </div>
                  <div className="bg-white dark:bg-neutral-800 rounded-xl border border-gray-200 dark:border-neutral-700 p-4">
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Total Revenue</p>
                    <p className="text-2xl font-bold text-green-600 dark:text-green-400">{fmt(wifiSales.summary.total.amount)}</p>
                  </div>
                  <div className="bg-white dark:bg-neutral-800 rounded-xl border border-gray-200 dark:border-neutral-700 p-4">
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">POS Sales</p>
                    <p className="text-xl font-bold text-blue-600 dark:text-blue-400">{wifiSales.summary.byChannel?.POS?.count ?? 0} · {fmt(wifiSales.summary.byChannel?.POS?.totalAmount ?? 0)}</p>
                  </div>
                  <div className="bg-white dark:bg-neutral-800 rounded-xl border border-gray-200 dark:border-neutral-700 p-4">
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Direct Sales</p>
                    <p className="text-xl font-bold text-purple-600 dark:text-purple-400">{wifiSales.summary.byChannel?.DIRECT?.count ?? 0} · {fmt(wifiSales.summary.byChannel?.DIRECT?.totalAmount ?? 0)}</p>
                  </div>
                </div>

                {/* Payment method breakdown */}
                {wifiSales.summary.byPaymentMethod && Object.keys(wifiSales.summary.byPaymentMethod).length > 0 && (
                  <div className="bg-white dark:bg-neutral-800 rounded-xl border border-gray-200 dark:border-neutral-700 p-4">
                    <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3">Payment Method Breakdown</h3>
                    <div className="flex flex-wrap gap-4">
                      {Object.entries(wifiSales.summary.byPaymentMethod).map(([method, data]: [string, any]) => (
                        <div key={method} className="flex items-center gap-2 text-sm">
                          <span className="font-medium text-gray-700 dark:text-gray-300">{method}:</span>
                          <span className="text-gray-600 dark:text-gray-400">{data.count} tokens · {fmt(data.totalAmount)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Individual sales table */}
                {wifiSales.sales?.length > 0 && (
                  <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-neutral-700">
                    <table className="w-full text-sm">
                      <thead className="bg-gray-50 dark:bg-neutral-800/60 text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide">
                        <tr>
                          <th className="px-4 py-3 text-left">Time</th>
                          <th className="px-4 py-3 text-left">Token / Package</th>
                          <th className="px-4 py-3 text-left">Channel</th>
                          <th className="px-4 py-3 text-left">Payment</th>
                          <th className="px-4 py-3 text-right">Amount</th>
                          <th className="px-4 py-3 text-left">Sold By</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 dark:divide-neutral-700">
                        {wifiSales.sales.map((s: any) => (
                          <tr key={s.id} className="bg-white dark:bg-neutral-800 hover:bg-gray-50 dark:hover:bg-neutral-750">
                            <td className="px-4 py-3 text-gray-500 dark:text-gray-400 whitespace-nowrap text-xs">{fmtTime(s.soldAt)}</td>
                            <td className="px-4 py-3 text-gray-700 dark:text-gray-300">
                              <div className="font-medium">{s.token?.configName ?? 'WiFi Token'}</div>
                              {s.token?.durationMinutes && (
                                <div className="text-xs text-gray-400">{s.token.durationMinutes >= 60 ? `${s.token.durationMinutes / 60}h` : `${s.token.durationMinutes}m`}</div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold ${s.saleChannel === 'POS' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300'}`}>
                                {s.saleChannel}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{s.paymentMethod}</td>
                            <td className="px-4 py-3 text-right font-medium text-green-600 dark:text-green-400">{fmt(s.saleAmount)}</td>
                            <td className="px-4 py-3 text-gray-600 dark:text-gray-400 text-xs">{s.soldBy?.name ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ── OVERRIDE LOG TAB ── */}
        {/* ── MBM-396: BACK-ENTRY DAYS TAB ── */}
        {tab === 'back-entry' && currentBusinessId && <BackEntryApprovals businessId={currentBusinessId} />}

        {tab === 'overrides' && (
          <div className="space-y-5">
            <DateRangeSelector
              value={overrideDateRange}
              onChange={range => { setOverrideAllTime(false); setOverrideDateRange(range) }}
              showAllTime
              allTime={overrideAllTime}
              onAllTimeChange={setOverrideAllTime}
            />

            {overridesLoading ? (
              <div className="text-sm text-gray-500 py-8 text-center">Loading…</div>
            ) : overrides.length === 0 ? (
              <div className="text-sm text-gray-500 py-8 text-center">No override records found for this period.</div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-neutral-700">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-neutral-800/60 text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide">
                    <tr>
                      <th className="px-4 py-3 text-left">Date</th>
                      <th className="px-4 py-3 text-left">Salesperson</th>
                      <th className="px-4 py-3 text-left">Overridden By</th>
                      <th className="px-4 py-3 text-right">Cash</th>
                      <th className="px-4 py-3 text-right">EcoCash</th>
                      <th className="px-4 py-3 text-left">Override Reason</th>
                      <th className="px-4 py-3 text-left">Override Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-neutral-700">
                    {overrides.map(r => (
                      <tr
                        key={r.id}
                        className={`bg-white dark:bg-neutral-800 ${canViewOrders ? 'cursor-pointer hover:bg-blue-50 dark:hover:bg-blue-900/20' : 'hover:bg-gray-50 dark:hover:bg-neutral-750'}`}
                        onClick={() => canViewOrders && router.push(ordersUrl(r.reportDate))}
                      >
                        <td className="px-4 py-3 text-gray-700 dark:text-gray-300 whitespace-nowrap">{fmtDate(r.reportDate)}</td>
                        <td className="px-4 py-3 font-medium text-gray-900 dark:text-neutral-100">{r.salesperson.name}</td>
                        <td className="px-4 py-3 text-gray-700 dark:text-gray-300">{r.submittedBy?.name ?? '—'}</td>
                        <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300">{fmt(r.cashAmount)}</td>
                        <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300">{fmt(r.ecocashAmount)}</td>
                        <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs max-w-[200px]">{r.overrideReason ?? '—'}</td>
                        <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs whitespace-nowrap">{fmtTime(r.submittedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      {/* Override modal */}
      {overrideModal && currentBusinessId && (
        <OverrideModal
          record={overrideModal}
          businessId={currentBusinessId}
          onClose={() => setOverrideModal(null)}
          onSuccess={fetchRecords}
        />
      )}
      </ContentLayout>
  )
}
