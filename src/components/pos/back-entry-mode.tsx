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
const OPEN_EVENT = 'mbm:back-entry-open'

/** The "⏪ Back entry" button for a POS's tools section (rarely used, so it lives there). Hidden while back entry is on. */
export function BackEntryButton() {
  const { currentBusinessId } = useBusinessPermissionsContext() as any
  const [on, setOn] = useState(true)
  const [openCount, setOpenCount] = useState(0)
  useEffect(() => { setOn(!!getBackEntry()) }, [])
  // Dates left in progress (Exit, or a live sale in between) are easy to get back to
  useEffect(() => {
    if (on || !currentBusinessId) return
    fetch(`/api/pos/back-entry?businessId=${currentBusinessId}`)
      .then(r => (r.ok ? r.json() : null))
      .then(j => setOpenCount(j?.openDays?.length || 0))
      .catch(() => {})
  }, [on, currentBusinessId])
  if (on) return null
  return (
    <button
      onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))}
      title={openCount ? `${openCount} back-entry date(s) in progress: click to continue` : 'Record sales written on paper for a past date'}
      className="px-3 py-1.5 rounded-lg text-sm font-bold bg-amber-500 text-black border-2 border-amber-700 shadow-sm hover:bg-amber-400"
    >
      ⏪ Back entry
      {openCount > 0 && <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-900 text-white text-xs">{openCount} in progress</span>}
    </button>
  )
}

export function BackEntryMode() {
  const pathname = usePathname() || '/'
  const router = useRouter()
  const { currentBusinessId, currentBusiness, switchBusiness } = useBusinessPermissionsContext() as any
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
    const open = () => setDialog(true)
    window.addEventListener(OPEN_EVENT, open)
    return () => window.removeEventListener(OPEN_EVENT, open)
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

  // Business lock: if the current business changed some other way, put back the back-entry one
  useEffect(() => {
    if (!state || !currentBusinessId || currentBusinessId === state.businessId) return
    switchBusiness?.(state.businessId).catch(() => {})
  }, [state, currentBusinessId, switchBusiness])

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

  // The button is in each POS's tools section (BackEntryButton); this renders the dialog it opens
  if (!isPosPath(pathname) || !currentBusinessId) return null
  return (
    <>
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

/** Month calendar for picking a back-entry date: dates already used or closed can't be picked; open ones continue. */
function BackEntryCalendar({ minDate, maxDate, openDates, submittedDates, closedDates, selected, onPick, onContinue }: {
  minDate: string; maxDate: string; openDates: Set<string>; submittedDates: Set<string>; closedDates: Set<string>
  selected: string; onPick: (d: string) => void; onContinue: (d: string) => void
}) {
  const ym = (d: string) => d.slice(0, 7)
  const [month, setMonth] = useState(ym(maxDate))
  const shift = (n: number) => {
    const [y, m] = month.split('-').map(Number)
    const t = new Date(Date.UTC(y, m - 1 + n, 1))
    setMonth(t.toISOString().slice(0, 7))
  }
  const [y, m] = month.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1, 1))
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const lead = (first.getUTCDay() + 6) % 7 // weeks start on Monday
  const cells: (string | null)[] = Array(lead).fill(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`)
  const monthName = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

  const kind = (d: string) =>
    d < minDate || d > maxDate ? 'out'
      : openDates.has(d) ? 'open'
      : submittedDates.has(d) ? 'submitted'
      : closedDates.has(d) ? 'closed'
      : 'free'
  const style: Record<string, string> = {
    out: 'text-gray-300 dark:text-gray-600 cursor-not-allowed',
    open: 'bg-amber-400 text-black font-bold ring-2 ring-amber-600 hover:bg-amber-300',
    submitted: 'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-300 line-through cursor-not-allowed',
    closed: 'bg-gray-200 dark:bg-gray-700 text-gray-500 dark:text-gray-400 line-through cursor-not-allowed',
    free: 'hover:bg-amber-100 dark:hover:bg-amber-900/40',
  }
  const tip: Record<string, string> = {
    out: 'Outside the back-entry range', open: 'In progress: click to continue',
    submitted: 'Back-entry EOD already submitted', closed: 'Books closed for this date', free: 'Start back entry for this date',
  }

  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
      <div className="flex items-center mb-2">
        <button type="button" onClick={() => shift(-1)} disabled={month <= ym(minDate)} className="px-2 py-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30">‹</button>
        <div className="flex-1 text-center font-semibold">{monthName}</div>
        <button type="button" onClick={() => shift(1)} disabled={month >= ym(maxDate)} className="px-2 py-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30">›</button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs text-gray-500 mb-1">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d}>{d}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-sm">
        {cells.map((d, i) => {
          if (!d) return <div key={i} />
          const k = kind(d)
          const usable = k === 'free' || k === 'open'
          return (
            <button
              key={d} type="button" disabled={!usable} title={tip[k]}
              onClick={() => (k === 'open' ? onContinue(d) : onPick(d))}
              className={`py-1.5 rounded ${style[k]} ${selected === d && k === 'free' ? 'bg-blue-600 text-white hover:bg-blue-600' : ''}`}
            >
              {Number(d.slice(8))}
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-xs text-gray-600 dark:text-gray-300">
        <span><span className="inline-block w-3 h-3 rounded bg-amber-400 ring-1 ring-amber-600 align-middle mr-1" />In progress (click to continue)</span>
        <span><span className="inline-block w-3 h-3 rounded bg-green-100 dark:bg-green-900/40 align-middle mr-1" />EOD submitted</span>
        <span><span className="inline-block w-3 h-3 rounded bg-gray-200 dark:bg-gray-700 align-middle mr-1" />Books closed</span>
      </div>
    </div>
  )
}

function BackEntryStart({ businessId, businessName, posPath, onClose }: { businessId: string; businessName: string; posPath: string; onClose: () => void }) {
  const [info, setInfo] = useState<{ minDate: string; maxDate: string; openDays: Day[]; submittedDates: string[]; closedDates?: string[] } | null>(null)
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
          <BackEntryCalendar
            minDate={info.minDate} maxDate={info.maxDate}
            openDates={new Set(info.openDays.map(d => d.businessDate))}
            submittedDates={submitted}
            closedDates={new Set(info.closedDates || [])}
            selected={date} onPick={setDate} onContinue={d => { if (!busy) start(d) }}
          />
          <div className="flex items-center gap-2 mt-2">
            <div className="flex-1 text-sm">{date ? <>Selected: <b>{longDate(date)}</b></> : <span className="text-gray-500">Pick a date (yesterday back to {longDate(info.minDate)})</span>}</div>
            <button disabled={busy || !date} onClick={() => start(date)}
              className="px-3 py-2 rounded bg-amber-500 text-black font-semibold hover:bg-amber-400 disabled:opacity-50">Start</button>
          </div>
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
