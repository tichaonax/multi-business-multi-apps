'use client'

import { useSession, signOut } from 'next-auth/react'
import Link from 'next/link'
import { useRouter, usePathname } from 'next/navigation'
import { useState, useEffect, useRef } from 'react'
import { isSystemAdmin, SessionUser } from '@/lib/permission-utils'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useGlobalCart } from '@/contexts/global-cart-context'
import { useR710QuickSell } from '@/contexts/r710-quick-sell-context'
import { BusinessRevenueBreakdownModal } from '@/components/dashboard/business-revenue-breakdown-modal'
import { getDefaultPagePath } from '@/lib/business-default-pages'
import { AboutMbmModal, MbmVersionLine } from '@/components/layout/about-mbm-modal' // MBM-381
import { NavSections } from '@/components/layout/nav-sections' // MBM-382
import { useNavContext } from '@/lib/navigation/use-nav-context' // MBM-382

// MBM-350: many route folders (grocery, payroll, expense-accounts, ...) each
// have their own layout with its own <MainLayout>, so moving between them
// mounts a brand-new Sidebar. Kept here (module scope, plus sessionStorage for
// a full reload) so the open section, the scroll position and the business
// list survive that, instead of everything snapping shut and reloading.
type NavSection = 'business' | 'financeOps' | 'tools' | 'employee' | 'admin'
const NAV_OPEN_KEY = 'mbm-sidebar-open-section'
const navMemory: { open?: NavSection | null; scrollTop: number; businesses?: Business[] } = { scrollTop: 0 }

interface Business {
  id: string
  name: string
  type: string
  defaultPage?: string | null
}

interface BusinessGroup {
  type: string
  icon: string
  businesses: Business[]
}

const businessTypeModules = [
  { type: 'restaurant', icon: '🍽️', name: 'Restaurant' },
  { type: 'grocery', icon: '🛒', name: 'Grocery' },
  { type: 'clothing', icon: '👕', name: 'Clothing' },
  { type: 'hardware', icon: '🔧', name: 'Hardware' },
  { type: 'construction', icon: '🏗️', name: 'Construction' },
  { type: 'services', icon: '💼', name: 'Services' },
  { type: 'retail', icon: '🏪', name: 'Retail' },
  { type: 'consulting', icon: '📊', name: 'Consulting' },
  { type: 'vehicle_service', icon: '🚗', name: 'Vehicle Service' },
  { type: 'home', icon: '🏠', name: 'Home' }, // MBM-408
]

// Helper function to get icon for any business type
const getBusinessTypeIcon = (type: string): string => {
  const module = businessTypeModules.find(m => m.type === type)
  return module?.icon || '🏢' // Default icon for unknown types
}

// Helper function to get display name for any business type
const getBusinessTypeName = (type: string): string => {
  if (type === 'other') return 'Other Businesses'
  const module = businessTypeModules.find(m => m.type === type)
  return module?.name || type.charAt(0).toUpperCase() + type.slice(1) // Capitalize first letter for unknown types
}

export function Sidebar() {
  const { data: session } = useSession()
  const router = useRouter()
  const pathname = usePathname()
  // normalize session user early to avoid repeating casts later
  const currentUser = session?.user as any
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string | null>(null)
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [businessGroups, setBusinessGroups] = useState<BusinessGroup[]>([])
  const [expandedBusinessTypes, setExpandedBusinessTypes] = useState<Set<string>>(new Set())
  // MBM-350: one section open at a time. It stays open while the user clicks
  // links inside it (even when that page remounts the sidebar), and closes only
  // when they open another section or click its own header.
  const [openSection, setOpenSection] = useState<NavSection | null>(() => {
    if (navMemory.open !== undefined) return navMemory.open
    const inFinanceOps = pathname.startsWith('/expense-accounts') || pathname.startsWith('/payroll') || pathname.startsWith('/payees') || pathname.startsWith('/reports') || pathname.startsWith('/supplier-payments')
    return inFinanceOps ? 'financeOps' : null
  })
  const toggleSection = (section: NavSection) => setOpenSection(prev => (prev === section ? null : section))
  useEffect(() => {
    // First load of the app in this tab (or a full reload): restore from sessionStorage
    if (navMemory.open === undefined) {
      try {
        const saved = sessionStorage.getItem(NAV_OPEN_KEY)
        if (saved) { navMemory.open = saved === 'none' ? null : saved as NavSection; setOpenSection(navMemory.open) }
      } catch { /* storage unavailable */ }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    navMemory.open = openSection
    try { sessionStorage.setItem(NAV_OPEN_KEY, openSection ?? 'none') } catch { /* storage unavailable */ }
  }, [openSection])
  // Keep the nav's scroll position across remounts
  const navRef = useRef<HTMLElement>(null)
  const mountedAtRef = useRef(Date.now())
  const [loadingBusinesses, setLoadingBusinesses] = useState(false)
  const [showRevenueModal, setShowRevenueModal] = useState(false)
  const [showAbout, setShowAbout] = useState(false) // MBM-381
  // MBM-382: Wi-Fi / scale set-up, badge counts and shared accounts (shared with the phone menu and 🔍 Find a page)
  const { ctx: navCtx, badges: navBadges, grantedAccounts } = useNavContext({ refresh: true })
  const [businessCartCounts, setBusinessCartCounts] = useState<Record<string, number>>({})

  // Get business context
  const {
    currentBusiness,
    currentBusinessId,
    isAuthenticated,
    businesses: businessMemberships,
    switchBusiness,
    hasPermission,
  } = useBusinessPermissionsContext()
  // Get global cart for real-time sidebar badge updates
  const { getCartItemCount: getGlobalCartCount } = useGlobalCart()

  // R710 Quick Sell — button next to "Current Business" opens the same
  // sales workflow as the "R710 WiFi Sales" nav link, as a modal instead of
  // a page navigation, so it works from any page without losing that page's
  // state (production follow-up request).
  const { open: openR710QuickSell } = useR710QuickSell()
  const showR710QuickSellButton =
    (isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && navCtx.flags.r710 && navCtx.flags.r710Menu

  // Fetch user profile photo from linked employee record
  useEffect(() => {
    if (!currentUser?.id) return
    fetch('/api/user/profile', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.profilePhotoUrl) setProfilePhotoUrl(data.profilePhotoUrl) })
      .catch(() => {})
  }, [currentUser?.id])

  // Use businesses from BusinessPermissionsContext instead of separate API call
  useEffect(() => {
    const user = currentUser as SessionUser
    if (!user) return

    // MBM-350: show the list remembered from the previous page at once, then
    // refresh it quietly (no "Loading" flash on every page change)
    if (navMemory.businesses) {
      setBusinesses(navMemory.businesses)
      groupBusinessesByType(navMemory.businesses)
    } else {
      setLoadingBusinesses(true)
    }

    // For system admins, fetch all businesses
    if (isSystemAdmin(user)) {
      fetch('/api/businesses')
        .then(res => res.json())
        .then(data => {
          // API returns { businesses, isAdmin }
          const businessList = data.businesses || []
          if (businessList && Array.isArray(businessList)) {
            navMemory.businesses = businessList
            setBusinesses(businessList)
            groupBusinessesByType(businessList)
          }
        })
        .catch(console.error)
        .finally(() => setLoadingBusinesses(false))
    } else {
      // For regular users, use memberships from context (no additional API call)
      if (businessMemberships && businessMemberships.length > 0) {
        const userBusinesses = businessMemberships.map(membership => ({
          id: membership.businessId,
          name: membership.businessName,
          type: membership.businessType,
          description: '',
          isActive: membership.isActive
        }))
        setBusinesses(userBusinesses)
        groupBusinessesByType(userBusinesses)
      }
      setLoadingBusinesses(false)
    }
  }, [session?.user, businessMemberships])

  // Helper function to group businesses by type - DYNAMIC with "Other" category
  const groupBusinessesByType = (businessList: Business[]) => {
    // Define which types get their own labeled group in the sidebar
    const primaryTypes = ['restaurant', 'grocery', 'clothing', 'hardware', 'construction', 'services', 'retail', 'consulting', 'home'] // MBM-408: home

    // Get all unique business types from actual businesses
    const uniqueTypes = Array.from(new Set(businessList.map((b: Business) => b.type)))

    // Separate primary types from other types
    const primaryTypesPresent = uniqueTypes.filter(type => primaryTypes.includes(type))
    const otherTypes = uniqueTypes.filter(type => !primaryTypes.includes(type))

    // Create groups for primary types
    const grouped = primaryTypesPresent.map(type => ({
      type: type,
      icon: getBusinessTypeIcon(type),
      businesses: businessList.filter((b: Business) => b.type === type)
    }))

    // If there are "other" types, create an "Other" group
    if (otherTypes.length > 0) {
      const otherBusinesses = businessList.filter((b: Business) => otherTypes.includes(b.type))
      grouped.push({
        type: 'other',
        icon: '🏢', // Generic building icon for "Other"
        businesses: otherBusinesses
      })
    }

    // Sort by type name for consistent display (but "other" should be last)
    grouped.sort((a, b) => {
      if (a.type === 'other') return 1
      if (b.type === 'other') return -1
      return a.type.localeCompare(b.type)
    })

    setBusinessGroups(grouped)
  }

  // MBM-350: put the nav back where it was scrolled to. Sections fill in as
  // their data arrives, so try again as the business list appears — but only
  // just after mounting, never once the user has started using the new page.
  useEffect(() => {
    const nav = navRef.current
    if (!nav || !navMemory.scrollTop) return
    if (Date.now() - mountedAtRef.current > 3000) return
    nav.scrollTop = navMemory.scrollTop
  }, [businessGroups.length])

  // Auto-expand current business type (separate effect to prevent unnecessary re-fetching)
  useEffect(() => {
    if (currentBusiness?.businessType && businesses.length > 0) {
      setExpandedBusinessTypes(new Set([currentBusiness.businessType]))
    }
  }, [currentBusiness?.businessType, businesses.length])

  // Check cart counts for all businesses
  useEffect(() => {
    const checkCartCounts = () => {
      const counts: Record<string, number> = {}

      businesses.forEach(business => {
        try {
          // Check both POS cart and global cart keys
          const posCartData = localStorage.getItem(`cart-${business.id}`)
          const globalCartData = localStorage.getItem(`global-cart-${business.id}`)

          let totalItems = 0
          const countedVariants = new Set<string>()

          // Count POS cart items
          if (posCartData) {
            const posCart = JSON.parse(posCartData)
            if (Array.isArray(posCart)) {
              posCart.forEach((item: any) => {
                const key = item.variantId || item.id
                countedVariants.add(key)
                totalItems += (item.quantity || 1)
              })
            }
          }

          // Count global cart items (avoid duplicates already in POS cart)
          if (globalCartData) {
            const globalCart = JSON.parse(globalCartData)
            if (Array.isArray(globalCart)) {
              globalCart.forEach((item: any) => {
                const key = item.variantId || item.id
                if (!countedVariants.has(key)) {
                  totalItems += (item.quantity || 1)
                }
              })
            }
          }

          if (totalItems > 0) {
            counts[business.id] = totalItems
          }
        } catch (error) {
          // Ignore localStorage errors
        }
      })

      setBusinessCartCounts(counts)
    }

    if (businesses.length > 0) {
      checkCartCounts()

      // Listen for storage events to update counts when carts change
      const handleStorageChange = (e: StorageEvent) => {
        if (e.key?.startsWith('cart-') || e.key?.startsWith('global-cart-')) {
          checkCartCounts()
        }
      }
      window.addEventListener('storage', handleStorageChange)

      // Also poll every 2 seconds to catch same-tab changes
      const interval = setInterval(checkCartCounts, 2000)

      return () => {
        window.removeEventListener('storage', handleStorageChange)
        clearInterval(interval)
      }
    }
  }, [businesses])

  // Debug logging removed to improve performance

  if (!currentUser || !isAuthenticated) return null


  // Helper functions for admin sidebar
  const toggleBusinessType = (businessType: string) => {
    const newExpanded = new Set(expandedBusinessTypes)
    if (newExpanded.has(businessType)) {
      newExpanded.delete(businessType)
    } else {
      // Only allow one expanded at a time
      newExpanded.clear()
      newExpanded.add(businessType)
    }
    setExpandedBusinessTypes(newExpanded)
  }

  const handleBusinessClick = async (business: Business) => {
    if (switchBusiness) {
      try {
        // Switch to the business
        await switchBusiness(business.id)
        // console.log(`🔄 Switched to business: ${business.name} (${business.type})`)

        // Track last accessed business for future logins
        try {
          const response = await fetch('/api/user/last-accessed-business', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              businessId: business.id,
              businessType: business.type,
            }),
          })

          if (response.ok) {
            // console.log(`📝 Tracked last accessed business: ${business.name}`)
          } else {
            // console.warn('Failed to track last accessed business')
          }
        } catch (trackError) {
          // console.warn('Error tracking last accessed business:', trackError)
        }

        // Determine navigation path - preserve current module if applicable
        const currentPath = pathname

        // Admin/management pages (/admin/*, /business/manage/*) aren't
        // scoped to one business type — switching business while on one
        // should just refresh that same screen for the newly active
        // business, not bounce to the target business's homepage/dashboard.
        // No navigation needed at all: switchBusiness() above already
        // updated currentBusinessId in context, and these pages re-fetch
        // their own data reactively off that, not off the URL. Mirrors the
        // same check in global-header.tsx's business switcher and
        // business-permissions-context.tsx's switchBusiness().
        if (currentPath.startsWith('/admin') || currentPath.startsWith('/business/manage')) {
          return
        }

        // Define business types with universal module support (inventory, products, pos, reports, orders, employees, suppliers, customers)
        const universalModuleBusinessTypes = ['restaurant', 'grocery', 'clothing', 'hardware']

        // Define universal modules shared across restaurant, grocery, clothing, hardware
        const universalModules = ['inventory', 'products', 'pos', 'reports', 'orders', 'employees', 'suppliers', 'customers']

        // Default path: the business's own configured default landing page
        // (falls back to its bare homepage/dashboard inside getDefaultPagePath
        // when unset) — previously hardcoded to the bare business-type page,
        // which silently ignored a business's own defaultPage (e.g. "POS
        // System") whenever the module-preservation rules below didn't apply.
        let targetPath = getDefaultPagePath(business.type, business.defaultPage ?? null)

        // Parse current path to extract business type and module
        const pathSegments = currentPath.split('/').filter(Boolean)

        if (pathSegments.length >= 2) {
          const currentBusinessType = pathSegments[0]
          const currentModule = pathSegments[1]

          // Check if both current and target businesses support universal modules
          const currentSupportsUniversal = universalModuleBusinessTypes.includes(currentBusinessType)
          const targetSupportsUniversal = universalModuleBusinessTypes.includes(business.type)

          // If switching between universal module businesses and on a universal module, preserve it
          if (currentSupportsUniversal && targetSupportsUniversal && universalModules.includes(currentModule)) {
            // Special handling for reports - preserve full sub-path
            if (currentModule === 'reports') {
              const reportsSubPath = pathSegments.slice(2).join('/')
              targetPath = reportsSubPath ? `/${business.type}/reports/${reportsSubPath}` : `/${business.type}/reports`
            } else {
              // For restaurant, 'menu' is specific to restaurant only (not in universalModules)
              // For inventory/products/pos/orders/employees/suppliers/customers, preserve across all four types
              targetPath = `/${business.type}/${currentModule}`
            }
          }
          // Special case: if current business is restaurant and on 'menu', target is another universal business
          else if (currentBusinessType === 'restaurant' && currentModule === 'menu' && targetSupportsUniversal) {
            // Don't preserve 'menu' - go to target business homepage
            targetPath = `/${business.type}`
          }
          // If switching from universal module business to construction/services, use default (homepage)
          else if (currentSupportsUniversal && !targetSupportsUniversal) {
            // targetPath already set to default
          }
        }

        console.log(`🔗 [Sidebar] Navigating from ${currentPath} to: ${targetPath}`)

        // Force navigation to the correct route
        await router.push(targetPath)

        // Verify navigation completed - retry if needed
        setTimeout(() => {
          if (window.location.pathname !== targetPath) {
            console.warn(`⚠️ [Sidebar] Navigation didn't complete. Retrying: ${targetPath}`)
            router.push(targetPath)
          }
        }, 100)
      } catch (error) {
        console.error('Failed to switch business:', error)
      }
    }
  }

  // Force re-render when business context changes
  // console.log('🔄 Sidebar Render - Current Business Context:', {
  //   currentBusinessId: currentBusiness?.businessId,
  //   currentBusinessName: currentBusiness?.businessName,
  //   currentBusinessType: currentBusiness?.businessType,
  //   loading: businessLoading,
  //   isAdmin: isSystemAdmin(currentUser)
  // })

  return (
    <div className="w-full h-full bg-white dark:bg-gray-900 text-gray-900 dark:text-white flex flex-col shadow-xl">
      <div className="p-3 xl:p-4 border-b border-gray-200 dark:border-gray-700">
        {/* "Business Hub" itself is already shown in the global header above —
            repeating it here just duplicated it and wasted vertical space. */}
        {/* MBM-387: the organization (several can share one server) */}
        {(session?.user as any)?.organizationName ? (
          <p className="text-xs xl:text-sm font-semibold text-emerald-700 dark:text-emerald-300 truncate" title="Organization">🏢 {(session?.user as any).organizationName}</p>
        ) : (
          <p className="text-xs xl:text-sm text-gray-500 dark:text-gray-400">Multi-Platform Management</p>
        )}
        {currentBusiness && (
          <div className="mt-2 p-2 bg-gray-100 dark:bg-gray-800 rounded-lg">
            <p className="text-xs text-gray-500 dark:text-gray-400">Current Business:</p>
            <p title={currentBusiness.businessName} className="text-sm text-gray-900 dark:text-white font-medium truncate">{currentBusiness.businessName}</p>
          </div>
        )}
        {currentBusiness && showR710QuickSellButton && (
          <button
            onClick={openR710QuickSell}
            title="Sell an R710 WiFi token without leaving this page"
            className="mt-1.5 w-full flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
          >
            <span>📶</span>
            <span>R710 Wi-Fi</span>
          </button>
        )}
      </div>
      
  <nav ref={navRef} onScroll={e => { const top = e.currentTarget.scrollTop; if (Date.now() - mountedAtRef.current < 3000 && top < navMemory.scrollTop) return; navMemory.scrollTop = top }} className="flex-1 p-4 space-y-1 overflow-y-auto overscroll-contain scrollbar-thin scrollbar-thumb-gray-300 dark:scrollbar-thumb-gray-700 scrollbar-track-transparent pr-2 max-h-[calc(100vh-4rem)]">
        <Link
          href="/dashboard"
          className="sidebar-link flex items-center space-x-3"
        >
          <span className="text-lg">📊</span>
          <span>Dashboard</span>
        </Link>

        {/* Business Revenue Breakdown - Only for users with financial data access */}
        {hasPermission('canAccessFinancialData') && (
          <button
            onClick={() => setShowRevenueModal(true)}
            className="sidebar-link flex items-center space-x-3 w-full text-left"
          >
            <span className="text-lg">💰</span>
            <span>Business Revenue Breakdown</span>
          </button>
        )}

        {/* Universal Hierarchical Business Navigation - Available to ALL users */}
        {businessGroups.length > 0 && (
          <>
            <div className="pt-4 pb-2">
              <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Business Types</h3>
            </div>

            {businessGroups.map((group) => (
              <div key={group.type} className="mb-1">
                {/* Business Type Header - Collapsible */}
                <button
                  onClick={() => toggleBusinessType(group.type)}
                  className="w-full sidebar-link flex items-center space-x-3 justify-between hover:bg-gray-200 dark:hover:bg-gray-800 transition-colors"
                >
                  <div className="flex items-center space-x-3">
                    <span className="text-lg">{group.icon}</span>
                    <span>{getBusinessTypeName(group.type)}</span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">({group.businesses.length})</span>
                    {/* Cart indicator on collapsed business type — shows when any business in group has items in cart */}
                    {!expandedBusinessTypes.has(group.type) && group.businesses.some(b =>
                      (b.id === currentBusinessId ? getGlobalCartCount() : (businessCartCounts[b.id] || 0)) > 0
                    ) && (
                      <span className="w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse" />
                    )}
                  </div>
                  <span className="text-sm text-gray-500 dark:text-gray-400">
                    {expandedBusinessTypes.has(group.type) ? '▼' : '▶'}
                  </span>
                </button>

                {/* Business List - Show when expanded */}
                {expandedBusinessTypes.has(group.type) && (
                  <div className="ml-6 mt-1 space-y-1">
                    {group.businesses.map((business) => (
                      <button
                        key={business.id}
                        onClick={() => handleBusinessClick(business)}
                        className={`w-full text-left text-sm px-3 py-2 rounded transition-colors relative ${
                          currentBusiness?.businessId === business.id
                            ? 'bg-blue-600 text-white'
                            : 'text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-white'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex flex-col truncate">
                            <div className="flex items-center gap-2">
                              <span className="truncate">{business.name}</span>
                              {/* Cart indicator badge - use global cart for current business (real-time), localStorage for others */}
                              {(() => {
                                const count = business.id === currentBusinessId
                                  ? getGlobalCartCount()
                                  : (businessCartCounts[business.id] || 0)
                                return count > 0 ? (
                                  <span className="inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold leading-none text-white bg-red-500 rounded-full min-w-[20px]">
                                    {count}
                                  </span>
                                ) : null
                              })()}
                            </div>
                            {/* Show business type badge for "Other" category */}
                            {group.type === 'other' && (
                              <span className="text-xs text-gray-500 dark:text-gray-400 capitalize">
                                {getBusinessTypeIcon(business.type)} {getBusinessTypeName(business.type)}
                              </span>
                            )}
                          </div>
                          {currentBusiness?.businessId === business.id && (
                            <span className="text-xs ml-2">✓</span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </>
        )}

        {loadingBusinesses && (
          <div className="text-gray-500 dark:text-gray-400 text-sm px-3 py-2">
            Loading businesses...
          </div>
        )}

        {/* MBM-382: the sections and links come from nav-items.ts (shared with the phone menu and 🔍 Find a page) */}
        <NavSections
          variant="desktop"
          ctx={navCtx}
          badges={navBadges}
          grantedAccounts={grantedAccounts}
          isOpen={s => openSection === (s as NavSection)}
          onToggle={s => toggleSection(s as NavSection)}
        />
      </nav>
      
      <div className="p-4 border-t border-gray-200 dark:border-gray-700">
        <div className="flex items-center space-x-3 mb-3">
          <div className="w-8 h-8 rounded-full overflow-hidden bg-blue-600 text-white flex items-center justify-center text-sm font-medium shrink-0">
            {profilePhotoUrl ? (
              <img
                src={profilePhotoUrl}
                alt={currentUser?.name || 'User'}
                className="w-full h-full object-cover"
                onError={() => setProfilePhotoUrl(null)}
              />
            ) : (
              currentUser?.name?.[0]?.toUpperCase()
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{currentUser?.name}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{currentUser?.email}</p>
          </div>
        </div>
        <button 
          onClick={() => signOut({ 
            callbackUrl: window.location.origin,
            redirect: true 
          })}
          className="w-full text-left text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors py-1"
        >
          🚪 Sign Out
        </button>
        <MbmVersionLine onClick={() => setShowAbout(true)} />
      </div>
      <AboutMbmModal isOpen={showAbout} onClose={() => setShowAbout(false)} isAdmin={isSystemAdmin(currentUser)} />
      
      <BusinessRevenueBreakdownModal
        isOpen={showRevenueModal}
        onClose={() => setShowRevenueModal(false)}
      />
    </div>
  )
}