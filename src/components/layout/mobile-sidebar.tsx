'use client'

import { getBackEntry } from '@/lib/back-entry-client'
import { useSession, signOut } from 'next-auth/react'
import Link from 'next/link'
import { useState, useEffect } from 'react'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useR710QuickSell } from '@/contexts/r710-quick-sell-context'
import { AboutMbmModal, MbmVersionLine } from '@/components/layout/about-mbm-modal' // MBM-381
import { NavSections } from '@/components/layout/nav-sections' // MBM-382
import { useNavContext } from '@/lib/navigation/use-nav-context' // MBM-382
import type { NavSectionId } from '@/lib/navigation/nav-items'

const businessTypeModules = [
  { type: 'restaurant', icon: '🍽️', name: 'Restaurant' },
  { type: 'grocery', icon: '🛒', name: 'Grocery' },
  { type: 'clothing', icon: '👕', name: 'Clothing' },
  { type: 'hardware', icon: '🔧', name: 'Hardware' },
  { type: 'construction', icon: '🏗️', name: 'Construction' },
  { type: 'services', icon: '💼', name: 'Services' },
  { type: 'vehicles', icon: '🚗', name: 'Vehicles' },
  { type: 'vehicle_service', icon: '🛠️', name: 'Vehicle Service' },
  { type: 'retail', icon: '🏪', name: 'Retail' },
  { type: 'consulting', icon: '📊', name: 'Consulting' },
  { type: 'home', icon: '🏠', name: 'Home' }, // MBM-408
]

const getBusinessTypeIcon = (type: string): string => {
  const module = businessTypeModules.find(m => m.type === type)
  return module?.icon || '🏢'
}

export function MobileSidebar() {
  const { data: session } = useSession()
  const [isOpen, setIsOpen] = useState(false)
  const [expandedTypes, setExpandedTypes] = useState<Set<string>>(new Set())
  // Collapsible sections (the business's links and Finance & Operations are always open here)
  const [openSections, setOpenSections] = useState<Set<NavSectionId>>(new Set())
  const [showAbout, setShowAbout] = useState(false) // MBM-381

  const {
    businesses,
    currentBusiness,
    currentBusinessId,
    switchBusiness,
    hasPermission: hasBusinessPermission,
    isSystemAdmin: isAdmin,
  } = useBusinessPermissionsContext()

  // MBM-382: the links come from nav-items.ts, the same list as the desktop
  // side menu and 🔍 Find a page
  const { ctx: navCtx, badges: navBadges, grantedAccounts } = useNavContext({ refresh: true })

  // R710 Quick Sell — same modal-based shortcut as the desktop sidebar,
  // placed above the current business's links here since mobile has no
  // separate "Current Business" panel.
  const { open: openR710QuickSell } = useR710QuickSell()
  const showR710QuickSellButton = (isAdmin || hasBusinessPermission('canSellWifiTokens')) && navCtx.flags.r710 && navCtx.flags.r710Menu

  // Opened from the hamburger button living in GlobalHeader's own top bar now
  // (MBM-299 follow-up) — a fixed button floating over page content kept
  // landing on top of whatever nav button (e.g. "Back") a given page happened
  // to render at that same spot, since pages have wildly different layouts
  // and not all of them route through ContentLayout's shared header block.
  // Placing the trigger inside the persistent header row instead means it
  // never overlaps page content at all, regardless of that page's layout.
  useEffect(() => {
    const openHandler = () => setIsOpen(true)
    window.addEventListener('mobile-menu:open', openHandler)
    return () => window.removeEventListener('mobile-menu:open', openHandler)
  }, [])

  if (!session?.user) return null

  // Group businesses by type
  const businessesByType: Record<string, typeof businesses> = {}
  businesses.forEach((b: any) => {
    if (!b.isActive) return
    const type = b.businessType
    if (!businessesByType[type]) businessesByType[type] = []
    businessesByType[type].push(b)
  })

  const toggleType = (type: string) => {
    setExpandedTypes(prev => {
      const next = new Set(prev)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }

  const toggleSection = (s: NavSectionId) => {
    setOpenSections(prev => {
      const next = new Set(prev)
      if (next.has(s)) next.delete(s)
      else next.add(s)
      return next
    })
  }

  const handleSelectBusiness = (businessId: string, businessType: string) => {
    // MBM-396: refused while back entry is on for another business (switchBusiness says why)
    const backEntry = getBackEntry()
    if (backEntry && backEntry.businessId !== businessId) { switchBusiness(businessId).catch(() => {}); return }
    switchBusiness(businessId)
    setIsOpen(false)
    // Admin/management pages aren't scoped to one business type — stay put
    // and let the page re-fetch reactively off the updated currentBusinessId,
    // same as the desktop header/sidebar switchers.
    if (window.location.pathname.startsWith('/admin') || window.location.pathname.startsWith('/business/manage')) {
      return
    }
    // vehicle_service has no page at /vehicle_service OR /vehicle-service
    // (only nested routes like /vehicle-service/jobs exist) — same
    // short-circuit the desktop header's switch-business handler already
    // uses (getBusinessNavigationPath in global-header.tsx).
    window.location.href = businessType === 'vehicle_service' ? '/vehicle-service/jobs' : `/${businessType}`
  }

  const close = () => setIsOpen(false)

  return (
    <>
      {isOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div className="fixed inset-0 bg-black bg-opacity-50" onClick={close} />

          <div className="relative w-72 bg-white dark:bg-gray-800 text-gray-900 dark:text-white p-4 overflow-y-auto max-h-full">
            <div className="flex justify-between items-center mb-6">
              <h1 className="text-lg font-bold">Business Hub</h1>
              <button onClick={close} className="text-gray-900 dark:text-white hover:text-gray-600 dark:hover:text-gray-300 p-1" aria-label="Close menu">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <nav className="space-y-1">
              <Link href="/dashboard" className="block px-4 py-3 rounded hover:bg-gray-200 dark:hover:bg-gray-700" onClick={close}>
                📊 Dashboard
              </Link>

              {/* Business types with expandable business lists */}
              {Object.keys(businessesByType).length > 0 && (
                <div className="pt-3 pb-1">
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider px-4 mb-2">Businesses</div>
                </div>
              )}

              {Object.entries(businessesByType).map(([type, typedBusinesses]) => {
                const icon = getBusinessTypeIcon(type)
                const isExpanded = expandedTypes.has(type)
                return (
                  <div key={type}>
                    <button
                      onClick={() => toggleType(type)}
                      className="w-full flex items-center justify-between px-4 py-2.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-left"
                    >
                      <span>
                        {icon} {type.charAt(0).toUpperCase() + type.slice(1)}
                        <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">({typedBusinesses.length})</span>
                      </span>
                      <svg className={`w-4 h-4 text-gray-500 dark:text-gray-400 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    {isExpanded && (
                      <div className="ml-4 space-y-0.5">
                        {typedBusinesses.map((biz: any) => (
                          <button
                            key={biz.businessId}
                            onClick={() => handleSelectBusiness(biz.businessId, type)}
                            className={`w-full text-left px-4 py-2 rounded text-sm transition-colors ${
                              currentBusinessId === biz.businessId
                                ? 'bg-blue-100 dark:bg-blue-600/30 text-blue-700 dark:text-blue-200 font-medium'
                                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                            }`}
                          >
                            {biz.businessName}
                            {currentBusinessId === biz.businessId && <span className="ml-2 text-xs text-blue-300">✓</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}

              {currentBusiness && showR710QuickSellButton && (
                <div className="pt-3 px-4">
                  <button
                    onClick={() => { openR710QuickSell(); setIsOpen(false) }}
                    className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                  >
                    <span>📶</span>
                    <span>R710 Wi-Fi</span>
                  </button>
                </div>
              )}

              {/* MBM-382: the current business's links, Finance & Operations, Tools, Employee Management, Administration */}
              <NavSections
                variant="mobile"
                ctx={navCtx}
                badges={navBadges}
                grantedAccounts={grantedAccounts}
                isOpen={s => openSections.has(s)}
                onToggle={toggleSection}
                fixedOpen={['business', 'financeOps']}
                onNavigate={close}
              />

              <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                <button
                  onClick={() => signOut({ callbackUrl: window.location.origin, redirect: true })}
                  className="block w-full text-left px-4 py-3 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                >
                  🚪 Sign Out
                </button>
                <div className="px-4"><MbmVersionLine onClick={() => setShowAbout(true)} /></div>
              </div>
            </nav>
          </div>
        </div>
      )}
      <AboutMbmModal isOpen={showAbout} onClose={() => setShowAbout(false)} isAdmin={isAdmin} />
    </>
  )
}
