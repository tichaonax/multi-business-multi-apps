'use client'

export const dynamic = 'force-dynamic'

// MBM-404: one-time correction — past drawer payments that never reached
// Sales Balance. Shows the list first; nothing changes until "Apply".

import { Fragment, useCallback, useEffect, useState } from 'react'
import { ContentLayout } from '@/components/layout/content-layout'
import { useToastContext } from '@/components/ui/toast'
import { useConfirm } from '@/components/ui/confirm-modal'

interface Entry {
  id: string
  entryType: string
  direction: 'INFLOW' | 'OUTFLOW'
  channel: string
  amount: number
  signed: number
  entryDate: string
  description: string
}
interface Row {
  businessId: string
  businessName: string
  salesBalanceNow: number
  salesBalanceAfter: number
  paidOut: number
  cameBack: number
  since: string | null
  alreadyCounted: number
  count: number
  net: number
  entries: Entry[]
}

const fmt = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
const day = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const money = (n: number) => <span className={n < 0 ? 'text-red-600 dark:text-red-400 font-semibold' : ''}>{fmt(n)}</span>

export default function SalesBalanceCorrectionPage() {
  const toast = useToastContext()
  const confirm = useConfirm()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    const res = await fetch('/api/admin/sales-balance-correction', { credentials: 'include' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setError(json.error || 'Could not load the list'); setRows([]); return }
    setRows(json.data)
  }, [])

  useEffect(() => { load() }, [load])

  const apply = async (r: Row) => {
    const ok = await confirm({
      title: `Correct Sales Balance for ${r.businessName}?`,
      description: `${r.count} drawer payments will be added to Sales Balance: ${fmt(r.salesBalanceNow)} → ${fmt(r.salesBalanceAfter)}. This cannot be applied twice.`,
    })
    if (!ok) return
    setBusy(r.businessId)
    try {
      const res = await fetch('/api/admin/sales-balance-correction', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId: r.businessId, expectedCount: r.count, expectedTotal: r.net }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(json.error || 'Correction failed')
      else toast.push(json.message, { type: 'success' })
      await load()
    } finally { setBusy(null) }
  }

  return (
    <ContentLayout title="🧮 Sales Balance Correction" subtitle="Past payments from the cash drawer that never came off Sales Balance">
      <div className="space-y-4">
        <div className="rounded-lg border border-blue-200 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-800 p-4 text-sm text-gray-700 dark:text-gray-300 space-y-1">
          <p>Since March, money paid out of the cash drawer (approved expenses, petty cash, loan repayments) was not taken off <strong>Sales Balance</strong>, so it shows too much. New payments now do this by themselves; this page fixes the past ones.</p>
          <p>Check each business&apos;s list, then press <strong>Apply</strong>. Nothing changes before that, and a business can only be corrected once. Payments from before a business&apos;s last &quot;Manual balance correction&quot; are left out, because that correction already set the right figure.</p>
        </div>

        {error && <p className="text-red-600">{error}</p>}
        {!rows ? (
          <p className="text-gray-500">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-gray-600 dark:text-gray-400">✅ Nothing to correct — every drawer payment is already in Sales Balance.</p>
        ) : (
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-700/50 text-left text-xs uppercase text-gray-500 dark:text-gray-400">
                <tr>
                  <th className="px-3 py-2">Business</th>
                  <th className="px-3 py-2 text-right">Sales Balance now</th>
                  <th className="px-3 py-2 text-right">Payments</th>
                  <th className="px-3 py-2 text-right">Paid out</th>
                  <th className="px-3 py-2 text-right">Came back</th>
                  <th className="px-3 py-2 text-right">After</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {rows.map(r => (
                  <Fragment key={r.businessId}>
                    <tr className="hover:bg-gray-50 dark:hover:bg-gray-700/30">
                      <td className="px-3 py-2">
                        <button onClick={() => setOpen(open === r.businessId ? null : r.businessId)} className="text-left text-blue-600 dark:text-blue-400 hover:underline font-medium">
                          {open === r.businessId ? '▼' : '▶'} {r.businessName}
                        </button>
                        {r.since && <div className="text-xs text-gray-500">only after its manual correction on {day(r.since)}</div>}
                        {r.alreadyCounted > 0 && <div className="text-xs text-gray-500">{r.alreadyCounted} already counted, left out</div>}
                      </td>
                      <td className="px-3 py-2 text-right">{money(r.salesBalanceNow)}</td>
                      <td className="px-3 py-2 text-right">{r.count}</td>
                      <td className="px-3 py-2 text-right text-red-600 dark:text-red-400">−{fmt(r.paidOut)}</td>
                      <td className="px-3 py-2 text-right text-green-600 dark:text-green-400">+{fmt(r.cameBack)}</td>
                      <td className="px-3 py-2 text-right">{money(r.salesBalanceAfter)}</td>
                      <td className="px-3 py-2 text-right">
                        <button onClick={() => apply(r)} disabled={busy !== null}
                          className="px-3 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
                          {busy === r.businessId ? 'Applying…' : 'Apply'}
                        </button>
                      </td>
                    </tr>
                    {open === r.businessId && (
                      <tr className="bg-gray-50 dark:bg-gray-900/30">
                        <td colSpan={7} className="px-6 py-2">
                          <table className="w-full text-xs">
                            <thead className="text-gray-500"><tr><th className="text-left py-1">Date</th><th className="text-left">What</th><th className="text-left">Paid in</th><th className="text-right">Sales Balance</th></tr></thead>
                            <tbody>
                              {r.entries.map(e => (
                                <tr key={e.id} className="border-t border-gray-200 dark:border-gray-700">
                                  <td className="py-1 whitespace-nowrap">{day(e.entryDate)}</td>
                                  <td className="text-gray-700 dark:text-gray-300">{e.description}</td>
                                  <td>{e.channel === 'ECOCASH' ? '📱 EcoCash' : '💵 Cash'}</td>
                                  <td className={`text-right ${e.signed < 0 ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>{e.signed < 0 ? '−' : '+'}{fmt(e.amount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </ContentLayout>
  )
}
