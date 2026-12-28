'use client'

export const dynamic = 'force-dynamic'

// MBM-403 Phase 2: money borrowed between a business's own accounts at
// approval, and how much has been paid back.

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useToastContext } from '@/components/ui/toast'

interface Repayment { id: string; amount: number; repaidAt: string; method: string; repaidBy: string | null }
interface Loan {
  id: string
  businessName?: string
  lender: { id: string; accountName: string }
  borrowerType: string
  borrowerLabel: string
  borrowerAccountId: string | null
  amount: number
  repaid: number
  remaining: number
  status: string
  borrowedAt: string
  ageDays: number
  requestType: string
  requestLink: string
  requestedBy: string | null
  requestedById: string | null
  approvedBy: string | null
  approvedById: string | null
  notes: string | null
  repayments: Repayment[]
}
interface Data {
  summary: { totalOutstanding: number; openCount: number; oldestDays: number; level: string }
  drawerFloat: number | null
  canManage: boolean
  loans: Loan[]
}

const fmt = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
const day = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    OUTSTANDING: ['Outstanding', 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'],
    PARTIALLY_REPAID: ['Part repaid', 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'],
    REPAID: ['Repaid', 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300'],
  }
  const [label, cls] = map[status] ?? [status, 'bg-gray-100 text-gray-600']
  return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${cls}`}>{label}</span>
}

function ageClass(days: number, open: boolean) {
  if (!open) return 'text-gray-500 dark:text-gray-400'
  if (days >= 14) return 'text-red-600 dark:text-red-400 font-semibold'
  if (days >= 7) return 'text-amber-600 dark:text-amber-400 font-semibold'
  return 'text-gray-700 dark:text-gray-300'
}

export default function InternalLoansReportPage() {
  const { currentBusiness } = useBusinessPermissionsContext()
  const toast = useToastContext()
  const businessId = currentBusiness?.businessId

  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('open')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [lenderId, setLenderId] = useState('')
  const [borrower, setBorrower] = useState('')
  const [requestedBy, setRequestedBy] = useState('')
  const [approvedBy, setApprovedBy] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [floatInput, setFloatInput] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!businessId) return
    setLoading(true)
    try {
      const q = new URLSearchParams({ businessId, status })
      if (from) q.set('from', from)
      if (to) q.set('to', to)
      if (lenderId) q.set('lenderId', lenderId)
      if (borrower) q.set('borrower', borrower)
      if (requestedBy) q.set('requestedBy', requestedBy)
      if (approvedBy) q.set('approvedBy', approvedBy)
      const res = await fetch(`/api/internal-loans?${q}`, { credentials: 'include' })
      const json = await res.json()
      if (!res.ok) { setData(null); toast.error(json.error || 'Could not load internal loans'); return }
      setData(json.data)
      setFloatInput(json.data.drawerFloat != null ? Number(json.data.drawerFloat).toFixed(2) : '')
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, status, from, to, lenderId, borrower, requestedBy, approvedBy])

  useEffect(() => { load() }, [load])

  // Filter choices from what is loaded (the chosen one is always kept).
  const options = useMemo(() => {
    const loans = data?.loans ?? []
    const uniq = (pairs: [string, string][]) => [...new Map(pairs.filter(p => p[0])).entries()]
    return {
      lenders: uniq(loans.map(l => [l.lender.id, l.lender.accountName])),
      borrowers: uniq(loans.map(l => [l.borrowerType === 'CASH_BUCKET' ? 'CASH_BUCKET' : l.borrowerAccountId || '', l.borrowerLabel])),
      requesters: uniq(loans.map(l => [l.requestedById || '', l.requestedBy || ''])),
      approvers: uniq(loans.map(l => [l.approvedById || '', l.approvedBy || ''])),
    }
  }, [data])

  const repayNow = async () => {
    if (!businessId) return
    setBusy(true)
    try {
      const res = await fetch('/api/internal-loans/repay', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId }),
      })
      const json = await res.json()
      if (!res.ok) toast.error(json.error || 'Repayment failed')
      else toast.push(json.message, { type: json.data?.repaid?.length ? 'success' : 'info' })
      await load()
    } finally { setBusy(false) }
  }

  const saveFloat = async () => {
    if (!businessId) return
    setBusy(true)
    try {
      const res = await fetch('/api/internal-loans/settings', {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId, drawerFloat: floatInput }),
      })
      const json = await res.json()
      if (!res.ok) toast.error(json.error || 'Could not save the float')
      else { toast.push(`Drawer float set to ${fmt(json.data.drawerFloat)}`, { type: 'success' }); await load() }
    } finally { setBusy(false) }
  }

  const s = data?.summary
  const levelCls = s?.level === 'red'
    ? 'border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800'
    : s?.level === 'amber'
      ? 'border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800'
      : 'border-gray-200 bg-white dark:bg-gray-800 dark:border-gray-700'

  const select = (value: string, set: (v: string) => void, list: [string, string][], all: string) => (
    <select value={value} onChange={e => set(e.target.value)}
      className="px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100">
      <option value="">{all}</option>
      {list.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
  )

  return (
    <ContentLayout title="Internal Loans" subtitle={`Money borrowed between ${currentBusiness?.businessName ?? 'this business'}'s own accounts, and what has been paid back`}>
      <div className="space-y-4">
        <Link href="/expense-accounts/reports" className="text-sm text-blue-600 dark:text-blue-400 hover:underline">← Back to Expense Reports</Link>

        {!businessId ? (
          <p className="text-gray-600 dark:text-gray-400">Choose a business first.</p>
        ) : (
          <>
            {/* Summary + controls */}
            <div className={`rounded-lg border p-4 ${levelCls}`}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">Still owed between accounts</p>
                  <p className="text-2xl font-bold text-gray-900 dark:text-gray-100">{fmt(s?.totalOutstanding ?? 0)}</p>
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    {s?.openCount ? `${s.openCount} open loan${s.openCount === 1 ? '' : 's'} · oldest ${s.oldestDays === 0 ? 'from today' : `${s.oldestDays} day${s.oldestDays === 1 ? '' : 's'}`}` : 'Nothing owed'}
                    {s?.level === 'red' && ' — over 14 days, owners have been notified'}
                    {s?.level === 'amber' && ' — over 7 days'}
                  </p>
                </div>
                {data?.canManage && (
                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Drawer float (always left in the drawer)</label>
                      <div className="flex gap-2">
                        <input type="number" min="0" step="0.01" value={floatInput} onChange={e => setFloatInput(e.target.value)}
                          className="w-28 px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100" />
                        <button onClick={saveFloat} disabled={busy}
                          className="px-3 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50">Save</button>
                      </div>
                    </div>
                    <button onClick={repayNow} disabled={busy || !s?.openCount}
                      className="px-4 py-2 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
                      {busy ? 'Working…' : '↩ Repay now'}
                    </button>
                  </div>
                )}
              </div>
              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                Loans are paid back automatically when the day&apos;s cash allocation is locked, oldest first, only from spare money:
                the drawer keeps its float and the cash waiting to be paid out; an account keeps what its waiting payments need.
              </p>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap gap-2 items-center">
              {[['open', 'Open'], ['OUTSTANDING', 'Outstanding'], ['PARTIALLY_REPAID', 'Part repaid'], ['REPAID', 'Repaid'], ['all', 'All']].map(([v, l]) => (
                <button key={v} onClick={() => setStatus(v)}
                  className={`px-3 py-1.5 text-xs rounded-full font-medium ${status === v ? 'bg-blue-600 text-white' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'}`}>{l}</button>
              ))}
              <input type="date" value={from} onChange={e => setFrom(e.target.value)} title="Borrowed from"
                className="px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100" />
              <input type="date" value={to} onChange={e => setTo(e.target.value)} title="Borrowed to"
                className="px-2 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100" />
              {select(lenderId, setLenderId, options.lenders, 'Any lender')}
              {select(borrower, setBorrower, options.borrowers, 'Any borrower')}
              {select(requestedBy, setRequestedBy, options.requesters, 'Anyone requested')}
              {select(approvedBy, setApprovedBy, options.approvers, 'Anyone approved')}
            </div>

            {/* Table */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow overflow-x-auto">
              {loading ? (
                <div className="py-12 text-center text-gray-500">Loading…</div>
              ) : !data || data.loans.length === 0 ? (
                <div className="py-12 text-center text-gray-600 dark:text-gray-400">✅ No internal loans for these filters</div>
              ) : (
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-gray-700/50 text-left text-xs uppercase text-gray-500 dark:text-gray-400">
                    <tr>
                      <th className="px-3 py-2">Borrowed</th>
                      <th className="px-3 py-2">From (lender)</th>
                      <th className="px-3 py-2">To (borrower)</th>
                      <th className="px-3 py-2">For</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2 text-right">Repaid</th>
                      <th className="px-3 py-2 text-right">Still owed</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Requested / approved</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                    {data.loans.map(l => {
                      const open = l.status !== 'REPAID'
                      return (
                        <Fragment key={l.id}>
                          <tr className="hover:bg-gray-50 dark:hover:bg-gray-700/30 cursor-pointer" onClick={() => setExpanded(expanded === l.id ? null : l.id)}>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="text-gray-900 dark:text-gray-100">{day(l.borrowedAt)}</div>
                              <div className={`text-xs ${ageClass(l.ageDays, open)}`}>{open ? (l.ageDays === 0 ? 'today' : `${l.ageDays} day${l.ageDays === 1 ? '' : 's'} ago`) : ''}</div>
                            </td>
                            <td className="px-3 py-2 text-gray-900 dark:text-gray-100">{l.lender.accountName}</td>
                            <td className="px-3 py-2 text-gray-700 dark:text-gray-300">{l.borrowerType === 'CASH_BUCKET' ? '💵 ' : ''}{l.borrowerLabel}</td>
                            <td className="px-3 py-2">
                              <Link href={l.requestLink} onClick={e => e.stopPropagation()} className="text-blue-600 dark:text-blue-400 hover:underline">
                                {l.requestType === 'PETTY_CASH' ? 'Petty cash' : 'EOD batch'}
                              </Link>
                              {l.notes && <div className="text-xs text-gray-500 dark:text-gray-400 max-w-xs truncate" title={l.notes}>{l.notes}</div>}
                            </td>
                            <td className="px-3 py-2 text-right text-gray-900 dark:text-gray-100">{fmt(l.amount)}</td>
                            <td className="px-3 py-2 text-right text-green-600 dark:text-green-400">{fmt(l.repaid)}</td>
                            <td className={`px-3 py-2 text-right font-medium ${l.remaining > 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-500'}`}>{fmt(l.remaining)}</td>
                            <td className="px-3 py-2"><StatusBadge status={l.status} /></td>
                            <td className="px-3 py-2 text-xs text-gray-600 dark:text-gray-400">
                              <div>{l.requestedBy ?? '—'}</div>
                              <div>✓ {l.approvedBy ?? '—'}</div>
                            </td>
                          </tr>
                          {expanded === l.id && (
                            <tr className="bg-gray-50 dark:bg-gray-900/30">
                              <td colSpan={9} className="px-6 py-2 text-xs text-gray-600 dark:text-gray-400">
                                {l.repayments.length === 0 ? 'No repayments yet.' : l.repayments.map(r => (
                                  <div key={r.id}>
                                    {day(r.repaidAt)} — {fmt(r.amount)} {r.method === 'AUTO_EOD' ? '(automatic at EOD)' : '(Repay now)'}{r.repaidBy ? ` by ${r.repaidBy}` : ''}
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
    </ContentLayout>
  )
}
