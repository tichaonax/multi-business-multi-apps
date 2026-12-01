'use client'

// MBM-382: what the menu rules (nav-items.ts) need — permissions, plus the
// business's Wi-Fi / scale set-up, the badge counts and the expense accounts
// shared with the user. Fetched once and shared by the desktop side menu, the
// phone side menu and 🔍 Find a page (they used to fetch it each on its own).

import { useEffect, useMemo, useState } from 'react'
import { useSession } from 'next-auth/react'
import { usePathname } from 'next/navigation'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useFarmControl } from '@/components/farm-cameras/farm-control-provider'
import { isSystemAdmin, hasUserPermission } from '@/lib/permission-utils'
import type { NavCtx, NavBadge } from './nav-items'
import { useOrganizationLicences } from '@/hooks/use-organization-licences'

export interface GrantedAccount { id: string; accountName: string; accountNumber: string; permissionLevel: string }

interface Store {
  bizKey: string | null
  wifi: { esp32: boolean; esp32Menu: boolean; r710: boolean; r710Menu: boolean }
  scale: boolean
  userKey: string | null
  pending: { pettyCash: number; paymentRequests: number; cashAlloc: number; loanLocks: number }
  pettyCashApprove: boolean
  pettyCashRequest: boolean
  cashAllocApprover: boolean
  granted: GrantedAccount[]
}

const store: Store = {
  bizKey: null, wifi: { esp32: false, esp32Menu: false, r710: false, r710Menu: false }, scale: false,
  userKey: null, pending: { pettyCash: 0, paymentRequests: 0, cashAlloc: 0, loanLocks: 0 },
  pettyCashApprove: false, pettyCashRequest: false, cashAllocApprover: false, granted: [],
}
const listeners = new Set<() => void>()
const changed = () => listeners.forEach(l => l())
const inflight: Record<string, string | null> = {}

const json = (url: string) => fetch(url, { credentials: 'include' }).then(r => (r.ok ? r.json() : null)).catch(() => null)

/** The business's Wi-Fi integrations (ESP32 / R710, and whether they have menu items) and the scale switch */
async function loadBusiness(businessId: string | null, force: boolean) {
  const key = businessId || ''
  if (inflight.biz === key) return
  if (!force && store.bizKey === key) return
  inflight.biz = key
  try {
    if (!businessId) {
      Object.assign(store, { bizKey: key, wifi: { esp32: false, esp32Menu: false, r710: false, r710Menu: false }, scale: false })
      return
    }
    const ok = (url: string) => fetch(url, { credentials: 'include' }).then(r => r.ok).catch(() => false)
    const [esp32, r710, scaleCfg] = await Promise.all([
      ok(`/api/wifi-portal/integration?businessId=${businessId}`),
      ok(`/api/r710/integration?businessId=${businessId}`),
      json(`/api/scale-config?businessId=${businessId}`),
    ])
    const [esp32MenuData, r710MenuData] = await Promise.all([
      esp32 ? json(`/api/business/${businessId}/wifi-tokens`) : null,
      r710 ? json(`/api/business/${businessId}/r710-tokens`) : null,
    ])
    store.bizKey = key
    store.wifi = {
      esp32, r710,
      esp32Menu: !!(esp32MenuData?.success && esp32MenuData.menuItems?.length > 0),
      r710Menu: !!(r710MenuData?.success && r710MenuData.menuItems?.length > 0),
    }
    store.scale = scaleCfg?.scaleEnabled === true
  } finally {
    inflight.biz = null
    changed()
  }
}

/** Badge counts and petty cash / cash allocation rights; the expense accounts shared with the user */
async function loadUser(userKey: string, wantGrants: boolean, force: boolean) {
  if (inflight.user === userKey) return
  if (!force && store.userKey === userKey) return
  inflight.user = userKey
  try {
    const [data, grants] = await Promise.all([
      json('/api/admin/pending-actions'),
      wantGrants ? json('/api/expense-account/my-grants') : null,
    ])
    store.userKey = userKey
    if (data) {
      store.pending = {
        loanLocks: data.loanLockRequests?.length ?? 0,
        pettyCash: data.pendingPettyCash?.length ?? 0,
        cashAlloc: data.pendingCashAllocations?.length ?? 0,
        paymentRequests: (data.pendingPaymentBatches?.length ?? 0) + (data.pendingPaymentRequests?.length ?? 0),
      }
      store.pettyCashApprove = data.canApprovePettyCash ?? false
      store.pettyCashRequest = data.canRequestPettyCash ?? false
      store.cashAllocApprover = data.canApproveCashAlloc ?? false
    }
    store.granted = grants?.success ? grants.data || [] : []
  } finally {
    inflight.user = null
    changed()
  }
}

// React at once when POS Settings turns the scale on or off, or a Wi-Fi menu page saves
if (typeof window !== 'undefined') {
  window.addEventListener('settings:scale-config-changed', e => { store.scale = (e as CustomEvent<{ scaleEnabled: boolean }>).detail?.scaleEnabled === true; changed() })
  window.addEventListener('wifi-menu-updated', () => { void loadBusiness(store.bizKey || null, true) })
}

/**
 * The menu rules' context. `refresh`: the side menus pass true, so the Wi-Fi
 * check runs again on each page and the badges on each menu mount (as the
 * desktop menu always did); 🔍 Find a page uses what's there.
 */
export function useNavContext({ refresh = false }: { refresh?: boolean } = {}) {
  const { data: session } = useSession()
  const pathname = usePathname() || ''
  const user = session?.user as any
  const admin = isSystemAdmin(user)
  const farm = useFarmControl()
  const { currentBusiness, currentBusinessId, hasPermission, isBusinessOwner, businesses } = useBusinessPermissionsContext()
  const [, setTick] = useState(0)

  useEffect(() => {
    const l = () => setTick(t => t + 1)
    listeners.add(l)
    return () => { listeners.delete(l) }
  }, [])

  // the business's set-up: on business change (and each page, for the side menus)
  useEffect(() => { void loadBusiness(currentBusinessId || null, refresh) }, [currentBusinessId, refresh ? pathname : null]) // eslint-disable-line react-hooks/exhaustive-deps
  // badges and shared accounts: once per user (and each side-menu mount)
  const wantGrants = !!user && !admin && hasPermission('canAccessExpenseAccount')
  useEffect(() => {
    if (user?.id) void loadUser(`${user.id}|${wantGrants}`, wantGrants, refresh)
  }, [user?.id, wantGrants]) // eslint-disable-line react-hooks/exhaustive-deps

  const canManageSessions = admin || (businesses ?? []).some((m: any) => m.isActive !== false && (m.role === 'business-owner' || m.role === 'business-manager'))
  const bizMatches = store.bizKey === (currentBusinessId || '')
  const wifi = bizMatches ? store.wifi : { esp32: false, esp32Menu: false, r710: false, r710Menu: false }

  const { pathLicensed } = useOrganizationLicences() // MBM-384

  const ctx: NavCtx = {
    admin,
    can: (p: string) => hasPermission(p as any),
    canUser: (p: string) => hasUserPermission(user, p as any),
    type: currentBusiness?.businessType || null,
    businessId: currentBusinessId || null,
    business: currentBusiness ? {
      name: currentBusiness.businessName,
      role: currentBusiness.role,
      couponsEnabled: currentBusiness.couponsEnabled,
      promosEnabled: currentBusiness.promosEnabled,
      requireSalespersonEod: currentBusiness.requireSalespersonEod,
    } : null,
    owner: !!isBusinessOwner,
    canManageSessions,
    pathname,
    licensed: pathLicensed,
    flags: {
      ...wifi,
      scale: bizMatches && store.scale,
      cashAllocApprover: store.cashAllocApprover,
      pettyCashApprove: store.pettyCashApprove,
      pettyCashRequest: store.pettyCashRequest,
      grantedAccounts: store.granted.length,
      transferrableAccounts: admin || store.granted.some(a => a.permissionLevel === 'FULL'),
      farmCameras: (farm?.me?.cameraIds?.length ?? 0) > 0,
    },
  }

  const badges: Record<NavBadge, number> = useMemo(() => ({
    pettyCash: store.pending.pettyCash,
    paymentRequests: store.pending.paymentRequests,
    paymentBatches: store.pending.paymentRequests,
    supplierPayments: store.pending.paymentRequests,
    cashAlloc: store.pending.cashAlloc,
    loanLocks: store.pending.loanLocks,
  }), [store.pending]) // eslint-disable-line react-hooks/exhaustive-deps

  return { ctx, badges, grantedAccounts: store.granted, signedIn: !!user }
}
