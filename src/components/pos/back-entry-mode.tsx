'use client'

/**
 * MBM-396: back-entry mode (paper sales entered later under their own date).
 * Mounted once in the root layout:
 *  - on a POS page, a "Back entry" button: pick a new past date or resume an open one;
 *  - while back entry is on: a banner on every screen with the date, "Submit EOD for
 *    this date" and "Exit"; every other page leads back to the POS (navigation lock);
 *  - the POS's sale requests carry the day (back-entry-client.ts), the cart is held per date.
 */
import { useCallback, useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import {
  type BackEntryState, dropHeldCart, enterBackEntry, exitBackEntry, getBackEntry, installBackEntryFetch, isPosPath, longDate,
} from '@/lib/back-entry-client'

interface Summary { count: number; total: number; cash: number; ecocash: number; byMethod: Record<string, { count: number; total: number }> }
interface Day { id: string; businessDate: string; status: string; summary: Summary; startedAt: string }

const money = (n: number) => { const v = Number(n) || 0; return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}` }
const OPEN_DIALOG_FLAG = 'mbm-back-entry-open-dialog'
// Pages back entry leaves alone: sign-in, and the customer-facing display window the POS opens
const EXEMPT = (p: string) => p.startsWith('/auth') || p.startsWith('/customer-display')

export function BackEntryMode() {
  const pathname = usePathname() || '/'
  const router = useRouter()
  const { currentBusinessId, currentBusiness } = useBusinessPermissionsContext() as any
  const [state, setState] = useState<BackEntryState | null>(null)
  const [ready, setReady] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [eodOpen, setEodOpen] = useState(false)

  useEffect(() => {
    installBackEntryFetch()
    setState(getBackEntry())
    setReady(true)
    // cleared only once the dialog is on screen: this component can mount twice while the page loads
    if (sessionStorage.getItem(OPEN_DIALOG_FLAG)) setDialog(true)
  }, [])

  // The day must still be this user's and open (signed out, another cashier, submitted elsewhere)
  useEffect(() => {
    if (!state) return
    let gone = false
    fetch(`/api/pos/back-entry?dayId=${state.dayId}`).then(async r => {
      if (gone) return
      const j = await r.json().catch(() => ({}))
      if (r.status === 401) return // signing in: decide after
      if (!r.ok || j.day?.status !== 'OPEN') {
        exitBackEntry({ dayFinished: j.day?.status && j.day.status !== 'OPEN' })
        setState(null)
      }
    }).catch(() => {})
    return () => { gone = true }
  }, [state?.dayId])

  // Navigation lock: back entry stays on its POS page until Exit
  useEffect(() => {
    if (!state || EXEMPT(pathname)) return
    const posPathname = state.posPath.split('?')[0]
    if (pathname !== posPathname) router.replace(state.posPath)
  }, [state, pathname, router])

  const exit = useCallback(() => {
    exitBackEntry()
    window.location.reload()
  }, [])

  if (!ready || EXEMPT(pathname)) return null

  if (state) {
    return (
      <>
        <div data-testid="back-entry-banner" className="sticky top-0 z-[60] w-full bg-amber-500 text-black border-b-4 border-amber-700 shadow-md">
          <div className="max-w-screen-2xl mx-auto px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="font-extrabold tracking-wide">BACK ENTRY</div>
            <div className="font-semibold">
              {longDate(state.businessDate)} <span className="font-normal">— sales are recorded for this date, not today · {state.businessName}</span>
            </div>
            <div className="ml-auto flex gap-2">
              <button onClick={() => setEodOpen(true)} className="px-3 py-1.5 rounded bg-white text-amber-900 font-semibold border border-amber-800 hover:bg-amber-50">
                Submit EOD for this date
              </button>
              <button onClick={exit} className="px-3 py-1.5 rounded bg-amber-900 text-white font-semibold hover:bg-amber-950">
                Exit back entry
              </button>
            </div>
          </div>
        </div>
        {eodOpen && <BackEntryEod state={state} onClose={() => setEodOpen(false)} />}
      </>
    )
  }

  if (!isPosPath(pathname) || !currentBusinessId) return null
  return (
    <>
      <button
        onClick={() => setDialog(true)}
        title="Record sales written on paper for a past date"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[55] px-3 py-2 rounded-full bg-amber-500 text-black text-sm font-semibold shadow-lg border border-amber-700 hover:bg-amber-400"
      >
        ⏪ Back entry
      </button>
      {dialog && (
        <BackEntryStart
          businessId={currentBusinessId}
          businessName={currentBusiness?.businessName || 'this business'}
          posPath={pathname + (typeof window !== 'undefined' ? window.location.search : '')}
          onClose={() => setDialog(false)}
        />
      )}
    </>
  )
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[70] bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-lg rounded-xl bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 shadow-2xl border border-gray-200 dark:border-gray-700" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center">
          <h2 className="font-bold text-lg">{title}</h2>
          <button onClick={onClose} className="ml-auto text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 text-xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="p-5 space-y-4">{children}</div>
      </div>
    </div>
  )
}

function BackEntryStart({ businessId, businessName, posPath, onClose }: { businessId: string; businessName: string; posPath: string; onClose: () => void }) {
  const [info, setInfo] = useState<{ minDate: string; maxDate: string; openDays: Day[]; submittedDates: string[] } | null>(null)
  const [date, setDate] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    fetch(`/api/pos/back-entry?businessId=${businessId}`).then(async r => {
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not load back entry'); return }
      setInfo(j)
    }).catch(() => setError('Could not reach the server'))
  }, [businessId])
  useEffect(load, [load])
  useEffect(() => { sessionStorage.removeItem(OPEN_DIALOG_FLAG) }, []) // the "offer the next date" request is now met

  const start = async (d: string) => {
    setBusy(true); setError('')
    try {
      const r = await fetch('/api/pos/back-entry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', businessId, date: d }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not start back entry'); return }
      enterBackEntry({ businessId, businessName, dayId: j.day.id, businessDate: j.day.businessDate, posPath, userId: j.day.cashierId })
      window.location.assign(posPath)
    } finally { setBusy(false) }
  }

  const discard = async (day: Day) => {
    setBusy(true); setError('')
    try {
      const r = await fetch('/api/pos/back-entry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'discard', dayId: day.id }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not remove the date'); return }
      dropHeldCart(businessId, day.id)
      load()
    } finally { setBusy(false) }
  }

  const submitted = new Set(info?.submittedDates || [])
  return (
    <Modal title="Back entry — sales written on paper" onClose={onClose}>
      <p className="text-sm text-gray-600 dark:text-gray-300">
        Record sales from a past date (for example while the server was down) for <b>{businessName}</b>. They are saved under that date, and their cash goes into that date&apos;s own EOD, never today&apos;s.
      </p>
      {!info && !error && <p className="text-sm">Loading…</p>}
      {info && info.openDays.length > 0 && (
        <div>
          <div className="font-semibold mb-2">Continue a date</div>
          <ul className="space-y-2">
            {info.openDays.map(d => (
              <li key={d.id} className="flex items-center gap-2 rounded border border-amber-300 bg-amber-50 dark:bg-amber-900/30 px-3 py-2">
                <div className="flex-1">
                  <div className="font-semibold">{longDate(d.businessDate)}</div>
                  <div className="text-xs text-gray-600 dark:text-gray-300">{d.summary.count} sale(s) · {money(d.summary.total)} so far · EOD not submitted</div>
                </div>
                {d.summary.count === 0 && (
                  <button disabled={busy} onClick={() => discard(d)} className="text-xs px-2 py-1 rounded border border-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800">Remove</button>
                )}
                <button disabled={busy} onClick={() => start(d.businessDate)} className="px-3 py-1.5 rounded bg-amber-500 text-black font-semibold hover:bg-amber-400">Continue</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {info && (
        <div>
          <div className="font-semibold mb-2">Start a new date</div>
          <div className="flex items-center gap-2">
            <input type="date" value={date} min={info.minDate} max={info.maxDate} onChange={e => setDate(e.target.value)}
              className="flex-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2" />
            <button disabled={busy || !date || submitted.has(date)} onClick={() => start(date)}
              className="px-3 py-2 rounded bg-amber-500 text-black font-semibold hover:bg-amber-400 disabled:opacity-50">Start</button>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Yesterday back to {longDate(info.minDate)} (90 days). Not a date whose back-entry EOD you submitted, or whose books are closed.
          </p>
          {date && submitted.has(date) && <p className="text-xs text-red-600 mt-1">You already submitted the back-entry EOD for {longDate(date)}.</p>}
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  )
}

function BackEntryEod({ state, onClose }: { state: BackEntryState; onClose: () => void }) {
  const [day, setDay] = useState<Day | null>(null)
  const [cash, setCash] = useState('')
  const [ecocash, setEcocash] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetch(`/api/pos/back-entry?dayId=${state.dayId}`).then(async r => {
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not load the date'); return }
      setDay(j.day)
      setEcocash(String(j.day.summary.ecocash.toFixed(2)))
    }).catch(() => setError('Could not reach the server'))
  }, [state.dayId])

  const submit = async () => {
    if (cash.trim() === '') { setError('Enter the cash counted for these paper sales (0 if none)'); return }
    setBusy(true); setError('')
    try {
      const r = await fetch('/api/pos/back-entry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'submit', dayId: state.dayId, cashAmount: Number(cash), ecocashAmount: Number(ecocash || 0), notes }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setError(j.error || 'Could not submit'); return }
      exitBackEntry({ dayFinished: true })
      sessionStorage.setItem(OPEN_DIALOG_FLAG, '1') // offer the next open date
      window.location.reload()
    } finally { setBusy(false) }
  }

  const s = day?.summary
  const diff = s ? (Number(cash) || 0) - s.cash : 0
  return (
    <Modal title={`EOD for ${longDate(state.businessDate)} (back entry)`} onClose={onClose}>
      {!day && !error && <p className="text-sm">Loading…</p>}
      {s && (
        <>
          <div className="rounded border border-gray-200 dark:border-gray-700 p-3 text-sm space-y-1">
            <div className="flex justify-between"><span>Back-entered sales</span><b>{s.count} · {money(s.total)}</b></div>
            {Object.entries(s.byMethod).map(([m, v]) => (
              <div key={m} className="flex justify-between text-gray-600 dark:text-gray-300"><span>{m}</span><span>{v.count} · {money(v.total)}</span></div>
            ))}
            <div className="text-xs text-gray-500 pt-1">Only sales entered for this date. Today&apos;s live sales and drawer are not included.</div>
          </div>
          <label className="block text-sm">
            <span className="font-semibold">Cash counted for these sales</span>
            <input type="number" min="0" step="0.01" value={cash} onChange={e => setCash(e.target.value)} placeholder={s.cash.toFixed(2)}
              className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2" />
            {cash.trim() !== '' && (
              <span className={`text-xs ${Math.abs(diff) < 0.005 ? 'text-green-600' : 'text-red-600'}`}>
                Expected {money(s.cash)} · {Math.abs(diff) < 0.005 ? 'matches' : `difference ${diff > 0 ? '+' : ''}${money(diff)}`}
              </span>
            )}
          </label>
          <label className="block text-sm">
            <span className="font-semibold">EcoCash confirmed</span>
            <input type="number" min="0" step="0.01" value={ecocash} onChange={e => setEcocash(e.target.value)}
              className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="font-semibold">Notes (optional)</span>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
              className="mt-1 w-full rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2" />
          </label>
          <p className="text-xs text-amber-700 dark:text-amber-400">After submitting, no more sales can be entered for {longDate(state.businessDate)}. A manager approves it.</p>
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-2 rounded border border-gray-300 dark:border-gray-600">Keep entering</button>
            <button disabled={busy} onClick={submit} className="px-3 py-2 rounded bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-50">Submit EOD</button>
          </div>
        </>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  )
}
