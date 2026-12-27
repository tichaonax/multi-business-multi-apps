'use client'

/**
 * MBM-403: shown when an approval comes back FUNDS_SHORT (HTTP 409).
 * Lists what is short and the business's own accounts that hold money; the
 * approver types how much to take from each. Nothing moves until they press
 * "Borrow and approve" — the caller then re-sends the approval with the plan.
 */
import { useMemo, useState } from 'react'

export interface FundsShortData {
  error?: string
  shortfalls: { toAccountId: string | null; label: string; available: number; required: number; short: number }[]
  lenders: { id: string; accountName: string; accountNumber: string; balance: number; reserved: number; available: number }[]
  canBorrow: boolean
}

export interface BorrowPlanLine { fromAccountId: string; amount: number; toAccountId: string | null }

const fmt = (n: number) => `$${n.toFixed(2)}`
const keyOf = (target: string | null, lender: string) => `${target ?? 'CASH'}|${lender}`

export function FundsShortPanel({
  data,
  submitting,
  onConfirm,
  onCancel,
}: {
  data: FundsShortData
  submitting: boolean
  onConfirm: (plan: BorrowPlanLine[]) => void
  onCancel: () => void
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({})

  const totals = useMemo(() => {
    const byTarget = new Map<string, number>()
    const byLender = new Map<string, number>()
    for (const [k, v] of Object.entries(amounts)) {
      const n = Number(v)
      if (!(n > 0)) continue
      const [t, l] = k.split('|')
      byTarget.set(t, (byTarget.get(t) ?? 0) + n)
      byLender.set(l, (byLender.get(l) ?? 0) + n)
    }
    return { byTarget, byLender }
  }, [amounts])

  const overLender = data.lenders.find(l => (totals.byLender.get(l.id) ?? 0) > l.available + 0.001)
  const uncovered = data.shortfalls.find(s => (totals.byTarget.get(s.toAccountId ?? 'CASH') ?? 0) + 0.001 < s.short)
  const canConfirm = data.canBorrow && data.lenders.length > 0 && !overLender && !uncovered && !submitting

  // Fill each shortfall from the accounts in order, without going over what each has free
  function fillAutomatically() {
    const left = new Map(data.lenders.map(l => [l.id, l.available]))
    const next: Record<string, string> = {}
    for (const s of data.shortfalls) {
      let need = s.short
      for (const l of data.lenders) {
        if (need <= 0.001) break
        const take = Math.min(need, left.get(l.id) ?? 0)
        if (take <= 0) continue
        next[keyOf(s.toAccountId, l.id)] = (Math.round(take * 100) / 100).toFixed(2)
        left.set(l.id, (left.get(l.id) ?? 0) - take)
        need -= take
      }
    }
    setAmounts(next)
  }

  function confirm() {
    const plan: BorrowPlanLine[] = []
    for (const [k, v] of Object.entries(amounts)) {
      const n = Math.round(Number(v) * 100) / 100
      if (!(n > 0)) continue
      const [t, l] = k.split('|')
      plan.push({ fromAccountId: l, amount: n, toAccountId: t === 'CASH' ? null : t })
    }
    onConfirm(plan)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-lg bg-white dark:bg-gray-800 shadow-xl border border-gray-200 dark:border-gray-700 max-h-[90vh] overflow-y-auto">
        <div className="px-5 py-4 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">⚠️ Funds are short</h2>
          {data.error && <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{data.error}</p>}
        </div>

        <div className="px-5 py-4 space-y-4">
          {!data.canBorrow && (
            <p className="text-sm text-red-600 dark:text-red-400">
              You don&apos;t have permission to borrow between accounts. Ask a manager with
              &quot;Approve Borrowing Between Accounts&quot;, or reject / defer the payments.
            </p>
          )}
          {data.canBorrow && data.lenders.length === 0 && (
            <p className="text-sm text-red-600 dark:text-red-400">
              None of this business&apos;s other accounts has money free to lend. Reject or defer the payments.
            </p>
          )}

          {data.shortfalls.map(s => {
            const covered = totals.byTarget.get(s.toAccountId ?? 'CASH') ?? 0
            return (
              <div key={s.toAccountId ?? 'CASH'} className="rounded border border-gray-200 dark:border-gray-700">
                <div className="px-3 py-2 bg-gray-50 dark:bg-gray-900 text-sm flex justify-between gap-2">
                  <span className="font-medium text-gray-900 dark:text-gray-100">{s.label}</span>
                  <span className="text-xs text-gray-600 dark:text-gray-400 text-right">
                    has {fmt(s.available)}, needs {fmt(s.required)} —{' '}
                    <span className="font-bold text-red-600 dark:text-red-400">short {fmt(s.short)}</span>
                  </span>
                </div>
                {data.canBorrow && data.lenders.length > 0 && (
                  <div className="divide-y divide-gray-100 dark:divide-gray-700">
                    {data.lenders.map(l => (
                      <label key={l.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <span className="flex-1 min-w-0">
                          <span className="block text-gray-900 dark:text-gray-100 truncate">{l.accountName}</span>
                          <span className="block text-xs text-gray-500 dark:text-gray-400">
                            {fmt(l.available)} free{l.reserved > 0 ? ` (${fmt(l.reserved)} set aside for waiting payments)` : ''}
                          </span>
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          placeholder="0.00"
                          value={amounts[keyOf(s.toAccountId, l.id)] ?? ''}
                          onChange={e => setAmounts(a => ({ ...a, [keyOf(s.toAccountId, l.id)]: e.target.value }))}
                          className="w-28 px-2 py-1 text-right text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                        />
                      </label>
                    ))}
                    <div className={`px-3 py-1.5 text-xs text-right ${covered + 0.001 >= s.short ? 'text-green-700 dark:text-green-400' : 'text-gray-500 dark:text-gray-400'}`}>
                      Covered {fmt(covered)} of {fmt(s.short)}
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          {overLender && (
            <p className="text-xs text-red-600 dark:text-red-400">&quot;{overLender.accountName}&quot; has only {fmt(overLender.available)} free.</p>
          )}
          {data.canBorrow && data.lenders.length > 0 && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Each amount is recorded as a loan from that account and paid back automatically later.
              Nothing moves until you press &quot;Borrow and approve&quot;.
            </p>
          )}
        </div>

        <div className="px-5 py-3 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2">
          <div>
            {data.canBorrow && data.lenders.length > 0 && (
              <button type="button" onClick={fillAutomatically} className="text-xs text-blue-600 dark:text-blue-400 hover:underline">
                Fill automatically
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="px-3 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirm}
              disabled={!canConfirm}
              className="px-3 py-1.5 text-sm font-semibold rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? 'Approving…' : 'Borrow and approve'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
