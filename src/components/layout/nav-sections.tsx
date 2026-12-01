'use client'

// MBM-382: the side menu's sections and links, drawn from nav-items.ts, for
// both the desktop side menu and the phone menu (each keeps its own look).

import Link from 'next/link'
import { useNavigation } from '@/contexts/navigation-context'
import { useScale } from '@/contexts/ScaleContext'
import { NAV_SECTIONS, NAV_ITEMS, navHref, isActive, licensedItem, type NavCtx, type NavItem, type NavBadge, type NavSectionId } from '@/lib/navigation/nav-items'
import type { GrantedAccount } from '@/lib/navigation/use-nav-context'

const BADGE_COLOUR: Record<NavBadge, string> = {
  pettyCash: 'bg-orange-500', paymentRequests: 'bg-indigo-500', paymentBatches: 'bg-amber-500',
  supplierPayments: 'bg-red-500', cashAlloc: 'bg-blue-500', loanLocks: 'bg-yellow-500',
}

interface Props {
  variant: 'desktop' | 'mobile'
  ctx: NavCtx
  badges: Record<NavBadge, number>
  grantedAccounts: GrantedAccount[]
  isOpen: (s: NavSectionId) => boolean
  onToggle: (s: NavSectionId) => void
  /** Sections drawn open with a plain heading (the phone menu's business and finance) */
  fixedOpen?: NavSectionId[]
  /** After a link is clicked (the phone menu closes) */
  onNavigate?: () => void
}

export function NavSections({ variant, ctx, badges, grantedAccounts, isOpen, onToggle, fixedOpen = [], onNavigate }: Props) {
  const { navigateTo } = useNavigation()
  const { isAvailable: isScaleAvailable, status: scaleStatus } = useScale()
  const search = typeof window !== 'undefined' ? window.location.search : ''
  const desktop = variant === 'desktop'

  const linkClass = (item: NavItem, active: boolean) => {
    const level = item.level ?? 0
    if (desktop) {
      if (level === 0) {
        return `sidebar-link flex items-center space-x-3 w-full text-left ${active
          ? 'bg-blue-600 text-white border-l-4 border-blue-400'
          : 'text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800'}`
      }
      const look = level === 1 ? 'text-sm px-3 py-2' : 'text-xs pl-7 pr-3 py-1.5'
      const colour = active
        ? 'bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-white'
        : `${level === 1 ? 'text-gray-700 dark:text-gray-300' : 'text-gray-500 dark:text-gray-400'} hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800`
      return `ml-8 ${look} rounded flex items-center space-x-2 ${colour}`
    }
    const indent = level === 0 ? 'px-4' : level === 1 ? 'pl-8 pr-4 text-sm' : 'pl-12 pr-4 text-sm'
    return `flex w-full items-center gap-2 ${indent} py-2.5 rounded text-left ${active ? 'bg-blue-100 dark:bg-blue-600/30 text-blue-700 dark:text-blue-200' : 'hover:bg-gray-200 dark:hover:bg-gray-700'}`
  }

  const badge = (kind: NavBadge | undefined) => {
    const n = kind ? badges[kind] : 0
    if (!kind || n <= 0) return null
    return <span className={`ml-auto ${BADGE_COLOUR[kind]} text-white text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center leading-tight`}>{n > 99 ? '99+' : n}</span>
  }

  const renderItem = (item: NavItem) => {
    if (item.slot === 'comingSoon') {
      return (
        <div key={item.id} className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
          Dedicated features for {(ctx.type || 'these').replace(/_/g, ' ')} businesses are coming soon.
        </div>
      )
    }
    if (item.slot === 'grantedAccounts') {
      return (
        <div key={item.id} className={desktop ? 'ml-8 space-y-1 mt-1' : 'space-y-0.5'}>
          <p className={`text-xs text-gray-500 uppercase tracking-wide ${desktop ? 'px-3 py-1' : 'pl-8 py-1'}`}>My Accounts</p>
          {grantedAccounts.map(a => (
            <Link key={a.id} href={`/expense-accounts/${a.id}`} onClick={onNavigate}
              className={desktop
                ? 'text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center justify-between'
                : 'flex items-center justify-between pl-8 pr-4 py-2.5 rounded text-sm hover:bg-gray-200 dark:hover:bg-gray-700'}>
              <span className="truncate">{a.accountName}</span>
              {a.permissionLevel === 'VIEW' && <span className="ml-1 text-xs text-gray-500 flex-shrink-0">view</span>}
            </Link>
          ))}
        </div>
      )
    }

    const href = navHref(item, ctx)
    const active = !item.action && isActive(item, ctx, search)
    const body = (
      <>
        <span className={(item.level ?? 0) === 0 && desktop ? 'text-lg' : ''}>{item.emoji}</span>
        <span>{item.label}</span>
        {badge(item.badge)}
        {item.scaleDot && isScaleAvailable && scaleStatus.status !== 'connected' && (
          <span className="ml-auto w-2 h-2 rounded-full bg-yellow-400 shrink-0" title="Scale not connected" />
        )}
      </>
    )

    if (item.action === 'teamChat') {
      return (
        <button key={item.id} type="button" className={linkClass(item, false)}
          onClick={() => { onNavigate?.(); window.dispatchEvent(new CustomEvent('chat:open')) }}>
          {body}
        </button>
      )
    }
    if (item.spinner && desktop) {
      return <button key={item.id} type="button" className={linkClass(item, active)} onClick={() => navigateTo(href)}>{body}</button>
    }
    return <Link key={item.id} href={href} className={linkClass(item, active)} onClick={onNavigate}>{body}</Link>
  }

  return (
    <>
      {NAV_SECTIONS.map(section => {
        if (!section.show(ctx)) return null
        const items = NAV_ITEMS.filter(i => i.section === section.id && i.show(ctx) && licensedItem(i, ctx) && (!i.onlyUnder || ctx.pathname.startsWith(i.onlyUnder)))
        if (!items.length) return null
        const title = section.title?.(ctx)
        const fixed = fixedOpen.includes(section.id)
        const open = !title || fixed || isOpen(section.id)

        let header: React.ReactNode = null
        if (title && desktop) {
          header = (
            <button type="button" onClick={() => onToggle(section.id)} className="w-full flex items-center justify-between pt-4 pb-2 text-left">
              <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{title}</h3>
              <span className="text-gray-500 dark:text-gray-400 text-xs">{open ? '▼' : '▶'}</span>
            </button>
          )
        } else if (title && fixed) {
          header = <div className="pt-3 pb-1 px-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{title}</div>
        } else if (title) {
          header = (
            <button type="button" onClick={() => onToggle(section.id)} className="w-full flex items-center justify-between px-4 pt-3 pb-1 text-left">
              <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{title}</span>
              <svg className={`w-3.5 h-3.5 text-gray-500 dark:text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          )
        }
        return (
          <div key={section.id} className={desktop ? 'space-y-1' : 'space-y-0.5'}>
            {header}
            {open && items.map(renderItem)}
          </div>
        )
      })}
    </>
  )
}
