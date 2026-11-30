'use client'

// MBM-382: 🔍 Find a page — Ctrl+K (or the header button) opens a search of
// the pages the side menu would show this user in this business (folded
// sections included). Enter / click opens one; 📌 pins it to ⭐ My shortcuts.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { NAV_ITEMS, SECTION_TITLES, navHref, visibleItems, type NavCtx, type NavItem } from '@/lib/navigation/nav-items'
import { useNavContext } from '@/lib/navigation/use-nav-context'
import { useMyShortcuts } from '@/components/shortcuts/my-shortcuts'
import { shortcutPath } from '@/lib/shortcuts/page-shortcuts'

interface Result { id: string; label: string; emoji: string; where: string; href: string; action?: NavItem['action']; text: string; order: number }

/** "Expense Accounts › Reports Hub" — the links a sub-link sits under */
function parentsOf(item: NavItem): string[] {
  const out: string[] = []
  let level = item.level ?? 0
  for (let i = NAV_ITEMS.indexOf(item) - 1; i >= 0 && level > 0; i--) {
    const p = NAV_ITEMS[i]
    if (p.section !== item.section) break
    if ((p.level ?? 0) < level) { out.unshift(p.label); level = p.level ?? 0 }
  }
  return out
}

function buildResults(ctx: NavCtx): Result[] {
  const seen = new Set<string>()
  const out: Result[] = []
  visibleItems(ctx).forEach((item, order) => {
    if (item.slot) return
    const href = navHref(item, ctx)
    const key = item.action || href
    if (seen.has(key)) return
    seen.add(key)
    const section = item.section.startsWith('business') ? (ctx.business?.name || SECTION_TITLES.business) : SECTION_TITLES[item.section]
    const where = [section, ...parentsOf(item)].join(' › ')
    out.push({ id: item.id, label: item.label, emoji: item.emoji, where, href, action: item.action, order, text: `${item.label} ${where} ${item.keywords || ''}`.toLowerCase() })
  })
  return out
}

function search(all: Result[], query: string): Result[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const score = (r: Result) => {
    const label = r.label.toLowerCase()
    let s = 0
    for (const w of words) s += label.startsWith(w) ? 3 : label.includes(w) ? 2 : 0
    return s
  }
  return all
    .filter(r => words.every(w => r.text.includes(w)))
    .sort((a, b) => score(b) - score(a) || a.order - b.order)
    .slice(0, 40)
}

async function pin(path: string, pinned: boolean) {
  await fetch('/api/user/shortcuts', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, pinned }) })
  window.dispatchEvent(new Event('shortcuts:changed'))
}

/** The 🔍 header button, and Ctrl+K / ⌘K from anywhere */
export function PageSearch() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(o => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Find a page (Ctrl+K)"
        className="flex items-center gap-1 px-1 sm:px-2 py-1.5 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800">
        <span>🔍</span>
        <span className="hidden xl:inline">Find a page</span>
      </button>
      {open && <PageSearchModal onClose={() => setOpen(false)} />}
    </>
  )
}

/** The search itself: mounted only while open */
function PageSearchModal({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const { ctx } = useNavContext()
  const { shortcuts, pinnedPaths } = useMyShortcuts()
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => { inputRef.current?.focus() }, [])

  const all = useMemo(() => buildResults(ctx), [ctx.businessId, ctx.type, ctx.admin, ctx.pathname, JSON.stringify(ctx.flags)]) // eslint-disable-line react-hooks/exhaustive-deps
  const found = useMemo(() => search(all, query), [all, query])
  // nothing typed: the user's ⭐ shortcuts
  const starters: Result[] = useMemo(() => shortcuts.map((s, order) => ({
    id: `shortcut:${s.path}`, label: s.label, emoji: s.pinned ? '📌' : '⭐', where: 'My shortcuts', href: s.path, order, text: '',
  })), [shortcuts])
  const results = query.trim() ? found : starters

  useEffect(() => { setCursor(0) }, [query])
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const go = (r: Result) => {
    onClose()
    if (r.action === 'teamChat') window.dispatchEvent(new CustomEvent('chat:open'))
    else router.push(r.href)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => Math.min(c + 1, results.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(c - 1, 0)) }
    else if (e.key === 'Enter' && results[cursor]) { e.preventDefault(); go(results[cursor]) }
  }

  return (
        <div className="fixed inset-0 z-[10200] flex items-start justify-center bg-black/50 p-4 pt-[10vh]" onMouseDown={() => onClose()}>
          <div className="w-full max-w-xl rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-2xl overflow-hidden" onMouseDown={e => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-4 border-b border-gray-200 dark:border-gray-700">
              <span className="text-gray-400">🔍</span>
              <input
                ref={inputRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Find a page… e.g. loans, payroll, receipts"
                className="flex-1 py-3 bg-transparent text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none"
              />
              <kbd className="hidden sm:inline text-[10px] text-gray-400 border border-gray-300 dark:border-gray-600 rounded px-1.5 py-0.5">Esc</kbd>
            </div>

            <ul ref={listRef} className="max-h-[60vh] overflow-y-auto py-1">
              {!query.trim() && (
                <li className="px-4 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  {results.length ? 'My shortcuts' : 'Type a few words to find a page'}
                </li>
              )}
              {query.trim() && !results.length && (
                <li className="px-4 py-6 text-center text-sm text-gray-500 dark:text-gray-400">No page matches “{query}” for {ctx.business?.name || 'you'}.</li>
              )}
              {results.map((r, i) => {
                const path = r.action ? null : shortcutPath(r.href)
                const pinned = !!path && pinnedPaths.includes(path)
                return (
                  <li key={r.id} data-i={i} onMouseMove={() => setCursor(i)}
                    className={`group flex items-center gap-2 px-2 mx-1 rounded-lg ${i === cursor ? 'bg-blue-50 dark:bg-blue-900/40' : ''}`}>
                    <button type="button" onClick={() => go(r)} className="flex-1 min-w-0 flex items-center gap-3 px-2 py-2 text-left">
                      <span className="text-lg w-6 text-center shrink-0">{r.emoji}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-gray-900 dark:text-gray-100">{r.label}</span>
                        <span className="block truncate text-xs text-gray-500 dark:text-gray-400">{r.where}</span>
                      </span>
                    </button>
                    {path && query.trim() && (
                      <button type="button" onClick={() => pin(path, !pinned)}
                        title={pinned ? 'Unpin from ⭐ My shortcuts' : 'Pin to ⭐ My shortcuts'}
                        className={`shrink-0 px-2 py-1 rounded text-xs ${pinned ? 'text-blue-600 dark:text-blue-400' : 'text-gray-400 opacity-0 group-hover:opacity-100'} ${i === cursor ? 'opacity-100' : ''} hover:bg-gray-100 dark:hover:bg-gray-800`}>
                        {pinned ? '📌 Pinned' : '📌 Pin'}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>

            <div className="px-4 py-2 border-t border-gray-200 dark:border-gray-700 text-[11px] text-gray-500 dark:text-gray-400 flex flex-wrap gap-x-4 gap-y-1">
              <span>↑ ↓ to choose · Enter to open</span>
              <span>📌 adds it to ⭐ My shortcuts</span>
              <span className="ml-auto">Ctrl+K opens this anywhere</span>
            </div>
          </div>
        </div>
  )
}
