'use client'

/**
 * MBM-396: the manager's catch-up for back-entry days — the dates cashiers
 * entered later from paper and submitted, with their totals and counted cash,
 * to approve. Approved ones stay listed (90 days) for the record.
 */
import { useCallback, useEffect, useState } from 'react'

interface Summary { count: number; total: number; cash: number; ecocash: number; byMethod: Record<string, { count: number; total: number }> }
interface Day {
  id: string; businessDate: string; status: string; cashierName: string | null
  cashAmount: number; ecocashAmount: number; notes: string | null
  submittedAt: string | null; approvedAt: string | null; approvedByName: string | null; managerNotes: string | null
  summary: Summary
}

const money = (n: number) => { const v = Number(n) || 0; return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}` }
const longDate = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const when = (t: string | null) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')

export function BackEntryApprovals({ businessId }: { businessId: string }) {
  const [days, setDays] = useState<Day[] | null>(null)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})

  const load = useCallback(() => {
    setError('')
    fetch(`/api/pos/back-entry?businessId=${businessId}&manager=1`).then(async r => {
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not load back-entry days'); return }
      setDays(j.days)
    }).catch(() => setError('Could not reach the server'))
  }, [businessId])
  useEffect(load, [load])

  const approve = async (d: Day) => {
    setBusyId(d.id); setError('')
    try {
      const r = await fetch('/api/pos/back-entry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve', dayId: d.id, managerNotes: notes[d.id] || '' }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not approve'); return }
      load()
    } finally { setBusyId(null) }
  }

  const waiting = (days || []).filter(d => d.status === 'SUBMITTED')
  const approved = (days || []).filter(d => d.status === 'APPROVED')

  const row = (d: Day) => {
    const diff = d.cashAmount - d.summary.cash
    return (
      <div key={d.id} className="rounded-lg border border-gray-200 dark:border-neutral-700 p-4 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-semibold text-gray-900 dark:text-neutral-100">{longDate(d.businessDate)}</span>
          <span className="text-sm text-gray-600 dark:text-gray-300">{d.cashierName || 'Cashier'} · submitted {when(d.submittedAt)}</span>
          {d.status === 'APPROVED' && <span className="text-xs px-2 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300">Approved by {d.approvedByName} · {when(d.approvedAt)}</span>}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
          <div><div className="text-xs text-gray-500">Back-entered sales</div><div className="font-semibold">{d.summary.count} · {money(d.summary.total)}</div></div>
          <div><div className="text-xs text-gray-500">Cash sales / counted</div><div className="font-semibold">{money(d.summary.cash)} / {money(d.cashAmount)}</div></div>
          <div><div className="text-xs text-gray-500">Cash difference</div><div className={`font-semibold ${Math.abs(diff) < 0.005 ? 'text-green-600' : 'text-red-600'}`}>{Math.abs(diff) < 0.005 ? 'none' : `${diff > 0 ? '+' : ''}${money(diff)}`}</div></div>
          <div><div className="text-xs text-gray-500">EcoCash sales / confirmed</div><div className="font-semibold">{money(d.summary.ecocash)} / {money(d.ecocashAmount)}</div></div>
        </div>
        {d.notes && <div className="text-sm text-gray-700 dark:text-gray-300">Cashier: {d.notes}</div>}
        {d.managerNotes && <div className="text-sm text-gray-700 dark:text-gray-300">Manager: {d.managerNotes}</div>}
        {d.status === 'SUBMITTED' && (
          <div className="flex flex-wrap gap-2 items-center">
            <input value={notes[d.id] || ''} onChange={e => setNotes(n => ({ ...n, [d.id]: e.target.value }))} placeholder="Note (optional)"
              className="flex-1 min-w-[12rem] rounded border border-gray-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-1.5 text-sm" />
            <button disabled={busyId === d.id} onClick={() => approve(d)}
              className="px-4 py-1.5 rounded bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-50">Approve</button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <p className="text-sm text-gray-600 dark:text-gray-300">
        Sales cashiers entered later from paper (for example after an outage), each date with its own EOD. They are already in that date&apos;s reports; approving confirms the cashier&apos;s count.
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {!days && !error && <p className="text-sm text-gray-500">Loading…</p>}
      {days && (
        <>
          <div>
            <h3 className="font-semibold mb-2 text-gray-900 dark:text-neutral-100">Waiting for approval ({waiting.length})</h3>
            {waiting.length ? <div className="space-y-3">{waiting.map(row)}</div> : <p className="text-sm text-gray-500">Nothing waiting.</p>}
          </div>
          {approved.length > 0 && (
            <div>
              <h3 className="font-semibold mb-2 text-gray-900 dark:text-neutral-100">Approved (last 90 days)</h3>
              <div className="space-y-3">{approved.map(row)}</div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
