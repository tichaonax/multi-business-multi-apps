'use client'

// MBM-360: "My shortcuts" — each user's most used pages, learned from what
// they open (stored with their login, so they follow them to any
// workstation). Pinned ones first; each can be pinned or hidden. Until there
// is history, a starting set from the user's permissions.
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { shortcutPath, shortcutLabel, shortcutBusiness, shortcutDisplayName, businessHeading } from '@/lib/shortcuts/page-shortcuts'

export interface Shortcut { path: string; label: string; pinned?: boolean; starter?: boolean }

const CHANGED = 'shortcuts:changed'
// MBM-364: the business of each type last used on this PC, so a shortcut to
// another business's page opens in that business
const LAST_OF_TYPE = 'shortcuts.lastBusinessOfType'
const typeKey = (t?: string | null) => (t || '').replace(/_/g, '-')
const readLastOfType = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(LAST_OF_TYPE) || '{}') } catch { return {} } }
const REPORT_TYPES = ['clothing', 'grocery', 'hardware', 'restaurant']

async function save(path: string, change: { pinned?: boolean; hidden?: boolean }) {
  await fetch('/api/user/shortcuts', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, ...change }) })
  window.dispatchEvent(new Event(CHANGED))
}

/** The user's shortcuts (or the starting set), kept fresh across the page */
export function useMyShortcuts() {
  const { currentBusiness, hasPermission, isSystemAdmin } = useBusinessPermissionsContext()
  const [learned, setLearned] = useState<Shortcut[] | null>(null)
  const [hidden, setHidden] = useState<Shortcut[]>([])
  const [pinnedPaths, setPinnedPaths] = useState<string[]>([])

  const load = useCallback(() => {
    fetch('/api/user/shortcuts')
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (!j) return
        setLearned((j.shortcuts || []).map((s: any) => ({ path: s.path, label: s.label, pinned: s.pinned })))
        setHidden(j.hidden || [])
        setPinnedPaths(j.pinnedPaths || [])
      })
      .catch(() => { /* offline: keep what we have */ })
  }, [])
  useEffect(() => {
    load()
    window.addEventListener(CHANGED, load)
    return () => window.removeEventListener(CHANGED, load)
  }, [load])

  // The starting set, until the user has history
  const type = (currentBusiness?.businessType || '').replace(/_/g, '-')
  const canReports = isSystemAdmin || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')
  const starters: Shortcut[] = [
    ...(type ? [{ path: `/${type}/pos`, label: 'POS' }] : []),
    { path: '/universal/receipts', label: 'Receipts' },
    ...(canReports && REPORT_TYPES.includes(type) ? [{ path: `/${type}/reports/end-of-day`, label: 'End of Day' }] : []),
    ...(hasPermission('canSubmitSupplierPaymentRequests') ? [{ path: '/supplier-payments/request', label: 'Supplier payment request' }] : []),
    ...(hasPermission('canViewExpenseReports') ? [{ path: '/expense-accounts', label: 'Expense accounts' }] : []),
  ]
    .filter(s => !hidden.some(h => h.path === s.path))
    .map(s => ({ ...s, starter: true }))

  // learned ones first, topped up with the starting set (up to 6)
  const mine = learned || []
  const shortcuts = [...mine, ...starters.filter(s => !mine.some(m => m.path === s.path))].slice(0, Math.max(6, mine.length))
  return { shortcuts, hidden, pinnedPaths, learnedCount: learned?.length ?? 0, loaded: learned !== null }
}

/** ⭐ My shortcuts — the header button and its list */
export function MyShortcutsMenu() {
  const pathname = usePathname() || ''
  const { shortcuts, hidden, pinnedPaths, learnedCount } = useMyShortcuts()
  const { currentBusiness, activeBusinesses, switchBusiness } = useBusinessPermissionsContext()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)

  // remember the business used for each type on this PC
  useEffect(() => {
    if (!currentBusiness?.businessId) return
    try {
      const m = readLastOfType()
      m[typeKey(currentBusiness.businessType)] = currentBusiness.businessId
      localStorage.setItem(LAST_OF_TYPE, JSON.stringify(m))
    } catch { /* not remembered */ }
  }, [currentBusiness?.businessId, currentBusiness?.businessType])

  /** The business a shortcut of another business type opens in */
  const businessForType = (type: string) => {
    const list = (activeBusinesses || []).filter(b => typeKey(b.businessType) === type)
    const last = readLastOfType()[type]
    return list.find(b => b.businessId === last) || list[0] || null
  }
  // A shortcut to another business's page: switch to that business first, so
  // the page loads its products and settings, not the current business's
  const openShortcut = async (e: React.MouseEvent, path: string) => {
    const b = shortcutBusiness(path)
    if (!b || b === cur) return // this business / a general page: a normal link
    const target = businessForType(b)
    if (!target) return
    e.preventDefault()
    setSwitching(true)
    try {
      await switchBusiness(target.businessId)
      setOpen(false)
      router.push(path)
    } catch { /* switchBusiness already said why (e.g. inactive) */ } finally {
      setSwitching(false)
    }
  }
  // MBM-364: grouped by business — this business first, then general pages,
  // then the other businesses (closed until clicked)
  const cur = (currentBusiness?.businessType || '').replace(/_/g, '-') || null
  const [openOther, setOpenOther] = useState<string | null>(null)
  const ofThis = cur ? shortcuts.filter(x => shortcutBusiness(x.path) === cur) : []
  const general = shortcuts.filter(x => !shortcutBusiness(x.path))
  const others = new Map<string, Shortcut[]>()
  for (const x of shortcuts) {
    const b = shortcutBusiness(x.path)
    if (b && b !== cur) others.set(b, [...(others.get(b) || []), x])
  }
  const [showHidden, setShowHidden] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])
  useEffect(() => { setOpen(false) }, [pathname])

  const here = shortcutPath(pathname)
  const herePinned = !!here && pinnedPaths.includes(here)

  // one shortcut; named without the business when it's under its business's heading
  const renderItem = (s: Shortcut, section: string | null) => (
    <li key={s.path} className="group flex items-center gap-1 px-1" title={s.label}>
      <Link href={s.path} onClick={e => openShortcut(e, s.path)} aria-disabled={switching} className={`flex-1 min-w-0 truncate px-2 py-1.5 rounded text-sm hover:bg-gray-100 dark:hover:bg-gray-700 ${s.path === here ? 'font-semibold text-blue-600 dark:text-blue-400' : 'text-gray-800 dark:text-gray-200'}`}>
        {s.pinned && <span className="mr-1">📌</span>}{shortcutDisplayName(s.path, section)}
      </Link>
      {!s.starter && (
        <button type="button" title={s.pinned ? 'Unpin' : 'Pin to the top'} onClick={() => save(s.path, { pinned: !s.pinned })}
          className="px-1.5 py-1 rounded text-xs text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700">
          {s.pinned ? 'Unpin' : '📌'}
        </button>
      )}
      <button type="button" title="Hide this shortcut" onClick={() => save(s.path, { hidden: true })}
        className="px-1.5 py-1 rounded text-xs text-gray-400 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-gray-700">✕</button>
    </li>
  )

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} title="My shortcuts"
        className="flex items-center gap-1 px-1 sm:px-2 py-1.5 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800">
        <span className="text-amber-500">⭐</span>
        <span className="hidden xl:inline">My shortcuts</span>
      </button>
      {open && (
        <div className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-72 max-w-[calc(100vw-3.5rem)] sm:max-w-[calc(100vw-1rem)] max-h-[75vh] overflow-y-auto rounded-lg shadow-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 z-[60] py-2">
          <div className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            My shortcuts
          </div>
          {learnedCount === 0 && (
            <p className="px-3 pb-1 text-xs text-gray-500 dark:text-gray-400">The pages you use most will show here, first.</p>
          )}
          {ofThis.length > 0 && (<>
            <div className="px-3 pt-2 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{businessHeading(cur!)} · this business</div>
            <ul>{ofThis.map(s => renderItem(s, cur))}</ul>
          </>)}
          {general.length > 0 && (<>
            <div className="px-3 pt-2 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">General</div>
            <ul>{general.map(s => renderItem(s, null))}</ul>
          </>)}
          {[...others.entries()].map(([b, list]) => (
            <div key={b}>
              <button type="button" onClick={() => setOpenOther(o => (o === b ? null : b))}
                className="w-full text-left px-3 pt-2 pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200">
                {openOther === b ? '▾' : '▸'} {businessHeading(b)}{businessForType(b) ? ` · ${businessForType(b)!.businessName}` : ''} ({list.length})
              </button>
              {openOther === b && <ul>{list.map(s => renderItem(s, b))}</ul>}
            </div>
          ))}
          <div className="mt-1 pt-1 border-t border-gray-200 dark:border-gray-700 px-1">
            {here && !herePinned && (
              <button type="button" onClick={() => save(here, { pinned: true })}
                className="w-full text-left px-2 py-1.5 rounded text-sm text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700">
                📌 Pin this page ({shortcutLabel(here)})
              </button>
            )}
            {hidden.length > 0 && (
              <button type="button" onClick={() => setShowHidden(v => !v)}
                className="w-full text-left px-2 py-1.5 rounded text-xs text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700">
                {showHidden ? '▾' : '▸'} Hidden ({hidden.length})
              </button>
            )}
            {showHidden && hidden.map(h => (
              <div key={h.path} className="flex items-center gap-1 pl-5 pr-1">
                <span className="flex-1 min-w-0 truncate text-xs text-gray-500 dark:text-gray-400">{h.label}</span>
                <button type="button" onClick={() => save(h.path, { hidden: false })}
                  className="px-1.5 py-0.5 rounded text-xs text-blue-600 dark:text-blue-400 hover:bg-gray-100 dark:hover:bg-gray-700">Show</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
