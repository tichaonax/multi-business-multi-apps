'use client'

import { useSession, signOut } from 'next-auth/react'
import Link from 'next/link'
import { useRouter, usePathname } from 'next/navigation'
import { useState, useEffect, useRef } from 'react'
import { canAccessModule, hasPermission, checkPermission, isSystemAdmin, hasUserPermission, SessionUser } from '@/lib/permission-utils'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useFarmControl } from '@/components/farm-cameras/farm-control-provider'
import { useNavigation } from '@/contexts/navigation-context'
import { useScale } from '@/contexts/ScaleContext'
import { useGlobalCart } from '@/contexts/global-cart-context'
import { useR710QuickSell } from '@/contexts/r710-quick-sell-context'
import { BusinessRevenueBreakdownModal } from '@/components/dashboard/business-revenue-breakdown-modal'
import { getDefaultPagePath } from '@/lib/business-default-pages'
import { GALLERY_ENABLED_BUSINESS_TYPES } from '@/lib/image-gallery-config'
import { AboutMbmModal, MbmVersionLine } from '@/components/layout/about-mbm-modal' // MBM-381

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

const modules: { name: string; path: string; module: 'construction' | 'restaurant' | 'grocery' | 'clothing' | 'hardware' | 'vehicles'; icon: string }[] = [
  { name: 'Construction', path: '/construction', module: 'construction', icon: '🏗️' },
  { name: 'Restaurant', path: '/restaurant', module: 'restaurant', icon: '🍽️' },
  { name: 'Grocery', path: '/grocery', module: 'grocery', icon: '🛒' },
  { name: 'Clothing', path: '/clothing', module: 'clothing', icon: '👕' },
  { name: 'Hardware', path: '/hardware', module: 'hardware', icon: '🔧' },
  { name: 'Vehicles', path: '/vehicles', module: 'vehicles', icon: '🚗' },
]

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
  const { navigateTo } = useNavigation()
  // normalize session user early to avoid repeating casts later
  const currentUser = session?.user as any
  const hasFarmCameras = (useFarmControl()?.me?.cameraIds?.length ?? 0) > 0 // MBM-331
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
  const businessSectionExpanded = openSection === 'business'
  const financeOpsSectionExpanded = openSection === 'financeOps'
  const toolsSectionExpanded = openSection === 'tools'
  const employeeSectionExpanded = openSection === 'employee'
  const adminSectionExpanded = openSection === 'admin'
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
  const [esp32IntegrationEnabled, setEsp32IntegrationEnabled] = useState(false)
  const [esp32HasMenuItems, setEsp32HasMenuItems] = useState(false)
  const [grantedAccounts, setGrantedAccounts] = useState<{ id: string; accountName: string; accountNumber: string; permissionLevel: string }[]>([])
  const hasTransferrableAccounts = isSystemAdmin(currentUser) || grantedAccounts.some(a => a.permissionLevel === 'FULL')
  const [r710IntegrationEnabled, setR710IntegrationEnabled] = useState(false)
  const [r710HasMenuItems, setR710HasMenuItems] = useState(false)
  const [showWiFiPortalLinks, setShowWiFiPortalLinks] = useState(false)
  const [businessCartCounts, setBusinessCartCounts] = useState<Record<string, number>>({})
  const [pendingPaymentRequestCount, setPendingPaymentRequestCount] = useState(0)
  const [pendingLoanLockCount, setPendingLoanLockCount] = useState(0)
  const [pendingPettyCashCount, setPendingPettyCashCount] = useState(0)
  const [pendingCashAllocCount, setPendingCashAllocCount] = useState(0)
  const [canApprovePettyCashSys, setCanApprovePettyCashSys] = useState(false)
  const [canRequestPettyCashSys, setCanRequestPettyCashSys] = useState(false)
  const [canApproveCashAllocSys, setCanApproveCashAllocSys] = useState(false)
  const [scaleEnabled, setScaleEnabled] = useState(false)

  // Get business context
  const {
    currentBusiness,
    currentBusinessId,
    hasPermission: hasBusinessPermission,
    isAuthenticated,
    loading: businessLoading,
    businesses: businessMemberships,
    switchBusiness,
    hasPermission,
    isBusinessOwner
  } = useBusinessPermissionsContext()
  // MBM-351: system admins and business owners/managers manage signed-in users
  const canManageSessions = isSystemAdmin(currentUser) ||
    (businessMemberships ?? []).some((m: any) => m.isActive !== false && (m.role === 'business-owner' || m.role === 'business-manager'))

  // Get global cart for real-time sidebar badge updates
  const { getCartItemCount: getGlobalCartCount } = useGlobalCart()

  // R710 Quick Sell — button next to "Current Business" opens the same
  // sales workflow as the "R710 WiFi Sales" nav link, as a modal instead of
  // a page navigation, so it works from any page without losing that page's
  // state (production follow-up request).
  const { open: openR710QuickSell } = useR710QuickSell()
  const showR710QuickSellButton =
    (isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems

  const { isAvailable: isScaleAvailable, status: scaleStatus } = useScale()
  // Always show Livestock Purchase — the page handles scale setup when not connected
  const showLivestock = true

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

  // Fetch cross-business expense account grants for sidebar
  useEffect(() => {
    if (!currentUser || isSystemAdmin(currentUser)) return
    if (!hasPermission('canAccessExpenseAccount')) return
    fetch('/api/expense-account/my-grants', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.success) setGrantedAccounts(data.data || []) })
      .catch(() => {})
  }, [currentUser])

  // Fetch scale integration toggle for current business (gates AYLI links)
  useEffect(() => {
    if (!currentBusinessId) { setScaleEnabled(false); return }
    fetch(`/api/scale-config?businessId=${currentBusinessId}`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => setScaleEnabled(data?.scaleEnabled === true))
      .catch(() => setScaleEnabled(false))
  }, [currentBusinessId])

  // React immediately when POS Settings toggles scale integration
  useEffect(() => {
    const handler = (e: Event) => setScaleEnabled((e as CustomEvent<{ scaleEnabled: boolean }>).detail.scaleEnabled)
    window.addEventListener('settings:scale-config-changed', handler)
    return () => window.removeEventListener('settings:scale-config-changed', handler)
  }, [])

  // Fetch pending supplier payment request count for badge
  useEffect(() => {
    if (!currentBusinessId || !hasPermission('canViewSupplierPaymentQueue')) {
      setPendingPaymentRequestCount(0)
      return
    }
    fetch(`/api/supplier-payments/requests?businessId=${currentBusinessId}&status=PENDING&limit=1`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => { setPendingPaymentRequestCount(data?.pagination?.total ?? 0) })
      .catch(() => {})
  }, [currentBusinessId])

  // Fetch pending loan lock + petty cash counts for sidebar badges
  useEffect(() => {
    if (!currentUser) return
    fetch('/api/admin/pending-actions', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        setPendingLoanLockCount(data.loanLockRequests?.length ?? 0)
        setPendingPettyCashCount(data.pendingPettyCash?.length ?? 0)
        setPendingCashAllocCount(data.pendingCashAllocations?.length ?? 0)
        setPendingPaymentRequestCount((data.pendingPaymentBatches?.length ?? 0) + (data.pendingPaymentRequests?.length ?? 0))
        setCanApprovePettyCashSys(data.canApprovePettyCash ?? false)
        setCanRequestPettyCashSys(data.canRequestPettyCash ?? false)
        setCanApproveCashAllocSys(data.canApproveCashAlloc ?? false)
      })
      .catch(() => {})
  }, [currentUser])

  // Check if user has WiFi setup permissions (for main WiFi Portal links)
  useEffect(() => {
    const hasWiFiPermissions = isSystemAdmin(currentUser) ||
      hasPermission('canManageWifiPortal') ||
      hasPermission('canSetupPortalIntegration') ||
      hasPermission('canConfigureWifiTokens') ||
      hasPermission('canSellWifiTokens')

    setShowWiFiPortalLinks(hasWiFiPermissions)
  }, [currentUser])

  // Check WiFi integrations for current business (for business-specific menu/sales links)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    const checkWiFiIntegrations = async () => {
      if (!currentBusinessId) {
        setEsp32IntegrationEnabled(false)
        setEsp32HasMenuItems(false)
        setR710IntegrationEnabled(false)
        setR710HasMenuItems(false)
        return
      }

      try {
        // ESP32: check integration first (200 = enabled, 404 = not set up)
        const esp32IntRes = await fetch(`/api/wifi-portal/integration?businessId=${currentBusinessId}`, { signal })
        const esp32Enabled = esp32IntRes.ok
        setEsp32IntegrationEnabled(esp32Enabled)

        // ESP32: check menu items (only matters for showing Sales links)
        if (esp32Enabled) {
          const esp32MenuRes = await fetch(`/api/business/${currentBusinessId}/wifi-tokens`, { signal })
          if (esp32MenuRes.ok) {
            const esp32MenuData = await esp32MenuRes.json()
            setEsp32HasMenuItems(esp32MenuData.success && esp32MenuData.menuItems?.length > 0)
          }
        } else {
          setEsp32HasMenuItems(false)
        }

        // R710: check integration
        const r710IntRes = await fetch(`/api/r710/integration?businessId=${currentBusinessId}`, { signal })
        const r710Enabled = r710IntRes.ok
        setR710IntegrationEnabled(r710Enabled)

        // R710: check menu items (only matters for showing Sales links)
        if (r710Enabled) {
          const r710MenuRes = await fetch(`/api/business/${currentBusinessId}/r710-tokens`, { signal })
          if (r710MenuRes.ok) {
            const r710MenuData = await r710MenuRes.json()
            setR710HasMenuItems(r710MenuData.success && r710MenuData.menuItems?.length > 0)
          }
        } else {
          setR710HasMenuItems(false)
        }
      } catch (error) {
        if ((error as any)?.name !== 'AbortError') {
          console.error('Failed to check WiFi integrations:', error)
        }
      }
    }

    checkWiFiIntegrations()

    // Re-check whenever a WiFi menu config page saves changes
    window.addEventListener('wifi-menu-updated', checkWiFiIntegrations)
    return () => {
      controller.abort()
      window.removeEventListener('wifi-menu-updated', checkWiFiIntegrations)
    }
  }, [currentBusinessId, pathname])

  // Helper function to group businesses by type - DYNAMIC with "Other" category
  const groupBusinessesByType = (businessList: Business[]) => {
    // Define which types get their own labeled group in the sidebar
    const primaryTypes = ['restaurant', 'grocery', 'clothing', 'hardware', 'construction', 'services', 'retail', 'consulting']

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


  // Helper function to determine if a link is active
  const isActiveLink = (href: string): boolean => {
    return pathname === href || pathname.startsWith(href + '/')
  }

  // Helper function to get link classes with active state
  const getLinkClasses = (href: string): string => {
    const baseClasses = "sidebar-link flex items-center space-x-3"
    const activeClasses = "bg-blue-600 text-white border-l-4 border-blue-400"
    const inactiveClasses = "text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800"

    return isActiveLink(href)
      ? `${baseClasses} ${activeClasses}`
      : `${baseClasses} ${inactiveClasses}`
  }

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

  // Function to check if user can access module in current business context
  const canAccessModuleInBusiness = (module: 'construction' | 'restaurant' | 'grocery' | 'clothing' | 'hardware' | 'vehicles'): boolean => {
    // System admins always have access
    if (isSystemAdmin(currentUser)) {
      return true
    }

    // If no current business, fall back to old permission system
    if (!currentBusiness) {
      return canAccessModule(currentUser, module)
    }

    // Check if current business type matches the module
    // Only show modules that match the current business type
    const businessType = currentBusiness.businessType?.toLowerCase()

    // Direct module matching based on business type
    switch (module) {
      case 'restaurant':
        return businessType === 'restaurant'
      case 'grocery':
        return businessType === 'grocery'
      case 'construction':
        return businessType === 'construction'
      case 'clothing':
        return businessType === 'clothing'
      case 'hardware':
        return businessType === 'hardware'
      case 'vehicles':
        return businessType === 'vehicles'
      default:
        return false
    }
  }

  return (
    <div className="w-full h-full bg-white dark:bg-gray-900 text-gray-900 dark:text-white flex flex-col shadow-xl">
      <div className="p-3 xl:p-4 border-b border-gray-200 dark:border-gray-700">
        {/* "Business Hub" itself is already shown in the global header above —
            repeating it here just duplicated it and wasted vertical space. */}
        <p className="text-xs xl:text-sm text-gray-500 dark:text-gray-400">Multi-Platform Management</p>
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

        {/* Business-Type-Specific Features */}
        {currentBusiness && (
          <>
            <button
              type="button"
              onClick={() => toggleSection('business')}
              className="w-full flex items-center justify-between pt-4 pb-2 text-left"
            >
              <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                {currentBusiness.businessName}
              </h3>
              <span className="text-gray-500 dark:text-gray-400 text-xs">{businessSectionExpanded ? '▼' : '▶'}</span>
            </button>

            {businessSectionExpanded && (<>
            {/* Restaurant Features */}
            {currentBusiness.businessType === 'restaurant' && (
              <>
                <Link href="/restaurant/pos" className={getLinkClasses('/restaurant/pos')}>
                  <span className="text-lg">🍽️</span>
                  <span>POS System</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/restaurant/menu-availability" className={getLinkClasses('/restaurant/menu-availability')}>
                    <span className="text-lg">🚫</span>
                    <span>Menu Availability</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewDeliveryQueue')) && (
                  <Link href="/restaurant/delivery" className={pathname === '/restaurant/delivery' ? 'sidebar-link flex items-center space-x-3 bg-blue-600 text-white border-l-4 border-blue-400' : 'sidebar-link flex items-center space-x-3 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800'}>
                    <span className="text-lg">🛵</span>
                    <span>Delivery Orders</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canManageDeliveryCredit') || hasPermission('canManageDeliveryBlacklist')) && (
                  <Link href="/restaurant/delivery/accounts" className={getLinkClasses('/restaurant/delivery/accounts')}>
                    <span className="text-lg">👥</span>
                    <span>Delivery Accounts</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewDeliveryReports')) && (
                  <Link href="/restaurant/delivery/payments" className={getLinkClasses('/restaurant/delivery/payments')}>
                    <span className="text-lg">💰</span>
                    <span>Delivery Payments</span>
                  </Link>
                )}
                {/* Sales Reports - Only for managers/admins, not salespersons */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/restaurant/reports" className={getLinkClasses('/restaurant/reports')}>
                    <span className="text-lg">📊</span>
                    <span>Sales Reports</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canRunCashAllocationReport')) && canApproveCashAllocSys && (
                  <Link href="/restaurant/reports/cash-allocation" className={getLinkClasses('/restaurant/reports/cash-allocation')}>
                    <span className="text-lg">💰</span>
                    <span>Cash Allocation</span>
                  </Link>
                )}
                  <Link href="/restaurant/menu" className={getLinkClasses('/restaurant/menu')}>
                    <span className="text-lg">📋</span>
                    <span>Menu Management</span>
                  </Link>
                  {scaleEnabled && (
                    <Link href="/restaurant/ayc-combos" className={getLinkClasses('/restaurant/ayc-combos')}>
                      <span className="text-lg">🥗</span>
                      <span>AYLI Combos</span>
                    </Link>
                  )}
                  {scaleEnabled && (
                    <Link href="/restaurant/ayli-pricing" className={getLinkClasses('/restaurant/ayli-pricing')}>
                      <span className="text-lg">💰</span>
                      <span>AYLI Pricing</span>
                    </Link>
                  )}
                  {(isSystemAdmin(currentUser) || hasPermission('canManageDailySpecial') || hasPermission('canOverrideDailySpecial')) && (
                    <Link href="/restaurant/daily-special" className={getLinkClasses('/restaurant/daily-special')}>
                      <span className="text-lg">⭐</span>
                      <span>Today&apos;s Special</span>
                    </Link>
                  )}
                  {(isSystemAdmin(currentUser) || hasPermission('canManageMenu')) && (
                    <Link href="/restaurant/manage/menu-numbers" className={getLinkClasses('/restaurant/manage/menu-numbers')}>
                      <span className="text-lg">🔢</span>
                      <span>Menu Numbers</span>
                    </Link>
                  )}
                {(isSystemAdmin(currentUser) || hasPermission('canManageInventory')) && (
                  <Link href="/restaurant/inventory" className={getLinkClasses('/restaurant/inventory')}>
                    <span className="text-lg">📦</span>
                    <span>Inventory</span>
                  </Link>
                )}
                {/* Prep Inventory */}
                {(isSystemAdmin(currentUser) || hasPermission('canManageInventory')) && (
                  <Link href="/restaurant/inventory/initialize" className={getLinkClasses('/restaurant/inventory/initialize')}>
                    <span className="text-lg">🍳</span>
                    <span>Prep Initialization</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canManageInventory')) && (
                  <Link href="/restaurant/inventory/config" className={getLinkClasses('/restaurant/inventory/config')}>
                    <span className="text-lg">⚙️</span>
                    <span>Prep Track Config</span>
                  </Link>
                )}
                {/* Business Services */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewServices')) && (
                  <Link href="/services/list" className={getLinkClasses('/services/list')}>
                    <span className="text-lg">🔧</span>
                    <span>Services</span>
                  </Link>
                )}
                {/* ESP32 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && esp32IntegrationEnabled && (
                  <Link href="/restaurant/wifi-tokens" className={getLinkClasses('/restaurant/wifi-tokens')}>
                    <span className="text-lg">📡</span>
                    <span>ESP32 Menu Config</span>
                  </Link>
                )}
                {/* R710 Menu Config - Requires canConfigureWifiTokens (NOT canSellWifiTokens) */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && r710IntegrationEnabled && (
                  <Link href="/restaurant/r710-tokens" className={getLinkClasses('/restaurant/r710-tokens')}>
                    <span className="text-lg">📶</span>
                    <span>R710 Menu Config</span>
                  </Link>
                )}
                {/* ESP32 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && esp32IntegrationEnabled && esp32HasMenuItems && (
                  <Link href="/wifi-portal/sales" className={getLinkClasses('/wifi-portal/sales')}>
                    <span className="text-lg">🎫</span>
                    <span>ESP32 WiFi Sales</span>
                  </Link>
                )}
                {/* R710 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems && (
                  <Link href="/r710-portal/sales" className={getLinkClasses('/r710-portal/sales')}>
                    <span className="text-lg">💵</span>
                    <span>R710 WiFi Sales</span>
                  </Link>
                )}
                {/* Meal Program — management links only for managers/admins */}
                {(isSystemAdmin(currentUser) || hasPermission('canManageEmployees') || hasPermission('canManageMenu') || hasPermission('canManageInventory')) && (
                  <>
                    <Link href="/restaurant/meal-program/participants" className={getLinkClasses('/restaurant/meal-program/participants')}>
                      <span className="text-lg">👥</span>
                      <span>Meal Program · Participants</span>
                    </Link>
                    <Link href="/restaurant/meal-program/eligible-items" className={getLinkClasses('/restaurant/meal-program/eligible-items')}>
                      <span className="text-lg">🍱</span>
                      <span>Meal Program · Items</span>
                    </Link>
                  </>
                )}
                {showLivestock && (isSystemAdmin(currentUser) || hasPermission('canManageInventory') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/restaurant/livestock-purchase" className={getLinkClasses('/restaurant/livestock-purchase')}>
                    <span className="text-lg">⚖️</span>
                    <span>Vendor Purchase</span>
                    {isScaleAvailable && scaleStatus.status !== 'connected' && (
                      <span className="ml-auto w-2 h-2 rounded-full bg-yellow-400 shrink-0" title="Scale not connected" />
                    )}
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/restaurant/settings/pos" className={getLinkClasses('/restaurant/settings/pos')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/restaurant/manage/customer-display" className={getLinkClasses('/restaurant/manage/customer-display')}>
                    <span className="text-lg">📺</span>
                    <span>Customer Display Ads</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/business/settings/display" className={getLinkClasses('/business/settings/display')}>
                    <span className="text-lg">⚙️</span>
                    <span>Display Settings</span>
                  </Link>
                )}
              </>
            )}

            {/* Grocery Features */}
            {currentBusiness.businessType === 'grocery' && (
              <>
                <Link href="/grocery/pos" className={getLinkClasses('/grocery/pos')}>
                  <span className="text-lg">🛒</span>
                  <span>POS System</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/grocery/product-availability" className={getLinkClasses('/grocery/product-availability')}>
                    <span className="text-lg">🚫</span>
                    <span>Product Availability</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canManagePromotions')) && (
                  <Link href="/grocery/promotions" className={getLinkClasses('/grocery/promotions')}>
                    <span className="text-lg">🏷️</span>
                    <span>Promotional Sales</span>
                  </Link>
                )}
                {/* Sales Reports - Only for managers/admins */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/grocery/reports" className={getLinkClasses('/grocery/reports')}>
                    <span className="text-lg">📊</span>
                    <span>Sales Reports</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canRunCashAllocationReport')) && canApproveCashAllocSys && (
                  <Link href="/grocery/reports/cash-allocation" className={getLinkClasses('/grocery/reports/cash-allocation')}>
                    <span className="text-lg">💰</span>
                    <span>Cash Allocation</span>
                  </Link>
                )}
                <Link href="/grocery/products" className={getLinkClasses('/grocery/products')}>
                  <span className="text-lg">📦</span>
                  <span>Products</span>
                </Link>
                <Link href="/grocery/inventory?tab=bales" className={getLinkClasses('/grocery/inventory')}>
                  <span className="text-lg">📦</span>
                  <span>Bales Inventory</span>
                </Link>
                {/* Business Services */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewServices')) && (
                  <Link href="/services/list" className={getLinkClasses('/services/list')}>
                    <span className="text-lg">🔧</span>
                    <span>Services</span>
                  </Link>
                )}
                {/* ESP32 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && esp32IntegrationEnabled && (
                  <Link href="/grocery/wifi-tokens" className={getLinkClasses('/grocery/wifi-tokens')}>
                    <span className="text-lg">📡</span>
                    <span>ESP32 Menu Config</span>
                  </Link>
                )}
                {/* R710 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && r710IntegrationEnabled && (
                  <Link href="/grocery/r710-tokens" className={getLinkClasses('/grocery/r710-tokens')}>
                    <span className="text-lg">📶</span>
                    <span>R710 Menu Config</span>
                  </Link>
                )}
                {/* ESP32 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && esp32IntegrationEnabled && esp32HasMenuItems && (
                  <Link href="/wifi-portal/sales" className={getLinkClasses('/wifi-portal/sales')}>
                    <span className="text-lg">🎫</span>
                    <span>ESP32 WiFi Sales</span>
                  </Link>
                )}
                {/* R710 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems && (
                  <Link href="/r710-portal/sales" className={getLinkClasses('/r710-portal/sales')}>
                    <span className="text-lg">💵</span>
                    <span>R710 WiFi Sales</span>
                  </Link>
                )}
                {showLivestock && (isSystemAdmin(currentUser) || hasPermission('canManageInventory') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/grocery/livestock-purchase" className={getLinkClasses('/grocery/livestock-purchase')}>
                    <span className="text-lg">⚖️</span>
                    <span>Vendor Purchase</span>
                    {isScaleAvailable && scaleStatus.status !== 'connected' && (
                      <span className="ml-auto w-2 h-2 rounded-full bg-yellow-400 shrink-0" title="Scale not connected" />
                    )}
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/grocery/settings/pos" className={getLinkClasses('/grocery/settings/pos')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/grocery/manage/customer-display" className={getLinkClasses('/grocery/manage/customer-display')}>
                    <span className="text-lg">📺</span>
                    <span>Customer Display</span>
                  </Link>
                )}
              </>
            )}

            {/* Clothing Features */}
            {currentBusiness.businessType === 'clothing' && (
              <>
                <Link href="/clothing/pos" className={getLinkClasses('/clothing/pos')}>
                  <span className="text-lg">👕</span>
                  <span>POS System</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/clothing/product-availability" className={getLinkClasses('/clothing/product-availability')}>
                    <span className="text-lg">🚫</span>
                    <span>Product Availability</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canManagePromotions')) && (
                  <Link href="/clothing/promotions" className={getLinkClasses('/clothing/promotions')}>
                    <span className="text-lg">🏷️</span>
                    <span>Promotional Sales</span>
                  </Link>
                )}
                {/* Sales Reports - Only for managers/admins */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/clothing/reports" className={getLinkClasses('/clothing/reports')}>
                    <span className="text-lg">📊</span>
                    <span>Sales Reports</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canRunCashAllocationReport')) && canApproveCashAllocSys && (
                  <Link href="/clothing/reports/cash-allocation" className={getLinkClasses('/clothing/reports/cash-allocation')}>
                    <span className="text-lg">💰</span>
                    <span>Cash Allocation</span>
                  </Link>
                )}
                <Link href="/clothing/products" className={getLinkClasses('/clothing/products')}>
                  <span className="text-lg">👗</span>
                  <span>Products</span>
                </Link>
                <Link href="/clothing/inventory?tab=bales" className={getLinkClasses('/clothing/inventory')}>
                  <span className="text-lg">📦</span>
                  <span>Bales Inventory</span>
                </Link>
                {/* Business Services */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewServices')) && (
                  <Link href="/services/list" className={getLinkClasses('/services/list')}>
                    <span className="text-lg">🔧</span>
                    <span>Services</span>
                  </Link>
                )}
                {/* ESP32 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && esp32IntegrationEnabled && (
                  <Link href="/clothing/wifi-tokens" className={getLinkClasses('/clothing/wifi-tokens')}>
                    <span className="text-lg">📡</span>
                    <span>ESP32 Menu Config</span>
                  </Link>
                )}
                {/* R710 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && r710IntegrationEnabled && (
                  <Link href="/clothing/r710-tokens" className={getLinkClasses('/clothing/r710-tokens')}>
                    <span className="text-lg">📶</span>
                    <span>R710 Menu Config</span>
                  </Link>
                )}
                {/* ESP32 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && esp32IntegrationEnabled && esp32HasMenuItems && (
                  <Link href="/wifi-portal/sales" className={getLinkClasses('/wifi-portal/sales')}>
                    <span className="text-lg">🎫</span>
                    <span>ESP32 WiFi Sales</span>
                  </Link>
                )}
                {/* R710 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems && (
                  <Link href="/r710-portal/sales" className={getLinkClasses('/r710-portal/sales')}>
                    <span className="text-lg">💵</span>
                    <span>R710 WiFi Sales</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/clothing/settings/pos" className={getLinkClasses('/clothing/settings/pos')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/clothing/manage/customer-display" className={getLinkClasses('/clothing/manage/customer-display')}>
                    <span className="text-lg">📺</span>
                    <span>Customer Display</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewCustomerDisplay') || hasPermission('canManageCustomerDisplay')) && (
                  <Link href="/business/settings/display" className={getLinkClasses('/business/settings/display')}>
                    <span className="text-lg">⚙️</span>
                    <span>Display Settings</span>
                  </Link>
                )}
              </>
            )}

            {/* Hardware Features */}
            {currentBusiness.businessType === 'hardware' && (
              <>
                <Link href="/hardware/pos" className={getLinkClasses('/hardware/pos')}>
                  <span className="text-lg">🔧</span>
                  <span>POS System</span>
                </Link>
                {/* Sales Reports - Only for managers/admins */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/hardware/reports" className={getLinkClasses('/hardware/reports')}>
                    <span className="text-lg">📊</span>
                    <span>Sales Reports</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canRunCashAllocationReport')) && canApproveCashAllocSys && (
                  <Link href="/hardware/reports/cash-allocation" className={getLinkClasses('/hardware/reports/cash-allocation')}>
                    <span className="text-lg">💰</span>
                    <span>Cash Allocation</span>
                  </Link>
                )}
                <Link href="/hardware/products" className={getLinkClasses('/hardware/products')}>
                  <span className="text-lg">🛠️</span>
                  <span>Products</span>
                </Link>
                {/* Business Services */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewServices')) && (
                  <Link href="/services/list" className={getLinkClasses('/services/list')}>
                    <span className="text-lg">🔧</span>
                    <span>Services</span>
                  </Link>
                )}
                {/* ESP32 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && esp32IntegrationEnabled && (
                  <Link href="/hardware/wifi-tokens" className={getLinkClasses('/hardware/wifi-tokens')}>
                    <span className="text-lg">📡</span>
                    <span>ESP32 Menu Config</span>
                  </Link>
                )}
                {/* R710 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && r710IntegrationEnabled && (
                  <Link href="/hardware/r710-tokens" className={getLinkClasses('/hardware/r710-tokens')}>
                    <span className="text-lg">📶</span>
                    <span>R710 Menu Config</span>
                  </Link>
                )}
                {/* ESP32 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && esp32IntegrationEnabled && esp32HasMenuItems && (
                  <Link href="/wifi-portal/sales" className={getLinkClasses('/wifi-portal/sales')}>
                    <span className="text-lg">🎫</span>
                    <span>ESP32 WiFi Sales</span>
                  </Link>
                )}
                {/* R710 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems && (
                  <Link href="/r710-portal/sales" className={getLinkClasses('/r710-portal/sales')}>
                    <span className="text-lg">💵</span>
                    <span>R710 WiFi Sales</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/hardware/settings/pos" className={getLinkClasses('/hardware/settings/pos')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
              </>
            )}

            {/* Vehicle Service Features */}
            {currentBusiness.businessType === 'vehicle_service' && (
              <>
                <Link href="/universal/pos" className={getLinkClasses('/universal/pos')}>
                  <span className="text-lg">🚗</span>
                  <span>POS System</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/universal/pos/settings" className={getLinkClasses('/universal/pos/settings')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/vehicle-service/reports" className={getLinkClasses('/vehicle-service/reports')}>
                    <span className="text-lg">📊</span>
                    <span>Sales Reports</span>
                  </Link>
                )}
                <Link href="/vehicle-service/jobs" className={getLinkClasses('/vehicle-service/jobs')}>
                  <span className="text-lg">🛠️</span>
                  <span>Jobs</span>
                </Link>
                <Link href="/vehicle-service/customers" className={getLinkClasses('/vehicle-service/customers')}>
                  <span className="text-lg">🧑‍🤝‍🧑</span>
                  <span>Customers</span>
                </Link>
                <Link href="/vehicle-service/parts" className={getLinkClasses('/vehicle-service/parts')}>
                  <span className="text-lg">🧰</span>
                  <span>Parts Inventory</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canManageEmployees')) && (
                  <Link href="/vehicle-service/contractors" className={getLinkClasses('/vehicle-service/contractors')}>
                    <span className="text-lg">🔧</span>
                    <span>Contractors</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canManageInventory')) && (
                  <Link href="/vehicle-service/parts-requests" className={getLinkClasses('/vehicle-service/parts-requests')}>
                    <span className="text-lg">📦</span>
                    <span>Parts Requests</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canAccessFinancialData')) && (
                  <Link href="/vehicle-service/labour-rates" className={getLinkClasses('/vehicle-service/labour-rates')}>
                    <span className="text-lg">💵</span>
                    <span>Labour Rates</span>
                  </Link>
                )}
                {/* R710 Menu Config - Requires canConfigureWifiTokens. R710-only (no ESP32) — vehicle_service is a new type with no ESP32 use case. */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && r710IntegrationEnabled && (
                  <Link href="/vehicle-service/r710-tokens" className={getLinkClasses('/vehicle-service/r710-tokens')}>
                    <span className="text-lg">📶</span>
                    <span>R710 Menu Config</span>
                  </Link>
                )}
                {/* R710 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems && (
                  <Link href="/r710-portal/sales" className={getLinkClasses('/r710-portal/sales')}>
                    <span className="text-lg">💵</span>
                    <span>R710 WiFi Sales</span>
                  </Link>
                )}
              </>
            )}

            {/* Services Features */}
            {currentBusiness.businessType === 'services' && (
              <>
                <Link href="/universal/pos" className={getLinkClasses('/universal/pos')}>
                  <span className="text-lg">💼</span>
                  <span>POS System</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/universal/pos/settings" className={getLinkClasses('/universal/pos/settings')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
                {/* Sales Reports - Only for managers/admins */}
                {(isSystemAdmin(currentUser) || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <Link href="/restaurant/reports" className={getLinkClasses('/restaurant/reports')}>
                    <span className="text-lg">📊</span>
                    <span>Sales Reports</span>
                  </Link>
                )}
                {(isSystemAdmin(currentUser) || hasPermission('canViewServices')) && (
                  <>
                    <Link href="/services/list" className={getLinkClasses('/services/list')}>
                      <span className="text-lg">📋</span>
                      <span>Services List</span>
                    </Link>
                    <Link href="/services/categories" className={getLinkClasses('/services/categories')}>
                      <span className="text-lg">📂</span>
                      <span>Categories</span>
                    </Link>
                    <Link href="/services/suppliers" className={getLinkClasses('/services/suppliers')}>
                      <span className="text-lg">🤝</span>
                      <span>Suppliers</span>
                    </Link>
                  </>
                )}
                {/* ESP32 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && esp32IntegrationEnabled && (
                  <Link href="/services/wifi-tokens" className={getLinkClasses('/services/wifi-tokens')}>
                    <span className="text-lg">📡</span>
                    <span>ESP32 Menu Config</span>
                  </Link>
                )}
                {/* R710 Menu Config - Requires canConfigureWifiTokens */}
                {(isSystemAdmin(currentUser) || hasPermission('canConfigureWifiTokens')) && r710IntegrationEnabled && (
                  <Link href="/services/r710-tokens" className={getLinkClasses('/services/r710-tokens')}>
                    <span className="text-lg">📶</span>
                    <span>R710 Menu Config</span>
                  </Link>
                )}
                {/* ESP32 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && esp32IntegrationEnabled && esp32HasMenuItems && (
                  <Link href="/wifi-portal/sales" className={getLinkClasses('/wifi-portal/sales')}>
                    <span className="text-lg">🎫</span>
                    <span>ESP32 WiFi Sales</span>
                  </Link>
                )}
                {/* R710 WiFi Sales - For users who can sell tokens; only when menu items configured */}
                {(isSystemAdmin(currentUser) || hasPermission('canSellWifiTokens')) && r710IntegrationEnabled && r710HasMenuItems && (
                  <Link href="/r710-portal/sales" className={getLinkClasses('/r710-portal/sales')}>
                    <span className="text-lg">💵</span>
                    <span>R710 WiFi Sales</span>
                  </Link>
                )}
              </>
            )}

            {/* Default Features for Other Business Types (retail, consulting,
                construction, and anything else). construction has no
                dedicated block of its own despite being excluded here
                historically — that left it with NOTHING business-specific at
                all, not even this fallback; folding it in is strictly
                better than the gap it had before. */}
            {!['restaurant', 'grocery', 'clothing', 'hardware', 'services', 'vehicle_service'].includes(currentBusiness.businessType) && (
              <>
                <Link href="/dashboard" className={getLinkClasses('/dashboard')}>
                  <span className="text-lg">📊</span>
                  <span>Dashboard</span>
                </Link>
                <Link href="/universal/pos" className={getLinkClasses('/universal/pos')}>
                  <span className="text-lg">🧾</span>
                  <span>POS System</span>
                </Link>
                {(isSystemAdmin(currentUser) || hasPermission('canViewBusiness')) && (
                  <Link href="/universal/pos/settings" className={getLinkClasses('/universal/pos/settings')}>
                    <span className="text-lg">⚙️</span>
                    <span>POS Settings</span>
                  </Link>
                )}
                <Link href="/business/manage" className={getLinkClasses('/business/manage')}>
                  <span className="text-lg">⚙️</span>
                  <span>Business Settings</span>
                </Link>
                <div className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
                  <div className="flex items-center gap-2 mb-2">
                    <span>{getBusinessTypeIcon(currentBusiness.businessType)}</span>
                    <span className="capitalize">{getBusinessTypeName(currentBusiness.businessType)} Business</span>
                  </div>
                  <p className="text-gray-500">
                    Dedicated features for {getBusinessTypeName(currentBusiness.businessType).toLowerCase()} businesses are coming soon.
                  </p>
                </div>
              </>
            )}

            {/* Coupon Management — shown for business types with a coupons page
                (clothing/grocery/restaurant only). The link used to build its
                href from the raw businessType string, which 404'd for any
                type whose route slug doesn't match 1:1 (e.g. vehicle_service
                -> /vehicle_service/coupons instead of /vehicle-service/...,
                and hardware/construction/services have no coupons page at all). */}
            {currentBusiness.couponsEnabled &&
              ['clothing', 'grocery', 'restaurant'].includes(currentBusiness.businessType) &&
              (isSystemAdmin(currentUser) || hasPermission('canManageCoupons')) && (
              <Link href={`/${currentBusiness.businessType}/coupons`} className={getLinkClasses(`/${currentBusiness.businessType}/coupons`)}>
                <span className="text-lg">🏷️</span>
                <span>Coupon Management</span>
              </Link>
            )}

            {/* Customer Promos — shown for any business type with promos enabled */}
            {currentBusiness.promosEnabled && currentBusinessId && (isSystemAdmin(currentUser) || hasPermission('canManageCoupons')) && (
              <Link
                href={`/universal/promos?businessId=${currentBusinessId}`}
                className={getLinkClasses('/universal/promos')}
              >
                <span className="text-lg">🎁</span>
                <span>Customer Promos</span>
              </Link>
            )}

            {/* Custom Bulk Products — shown for users who can manage inventory */}
            {(isSystemAdmin(currentUser) || hasPermission('canManageInventory')) && (
              <Link href="/inventory/custom-bulk" className={getLinkClasses('/inventory/custom-bulk')}>
                <span className="text-lg">📦</span>
                <span>Custom Bulk Products</span>
              </Link>
            )}

            {/* MBM-296: Pricing/Value Intelligence Reports — supersedes the old
                Missing Cost Price link (that page now just redirects here) */}
            {(isSystemAdmin(currentUser) || hasPermission('canManageInventory') || hasPermission('canAccessFinancialData')) && (
              <>
                <Link href="/inventory/reports/pricing-exceptions" className={getLinkClasses('/inventory/reports/pricing-exceptions')}>
                  <span className="text-lg">⚠️</span>
                  <span>Pricing &amp; Value Exceptions</span>
                </Link>
                <Link href="/inventory/reports/inventory-value" className={getLinkClasses('/inventory/reports/inventory-value')}>
                  <span className="text-lg">💰</span>
                  <span>Inventory Value</span>
                </Link>
                <Link href="/inventory/reports/performance" className={getLinkClasses('/inventory/reports/performance')}>
                  <span className="text-lg">📈</span>
                  <span>Product Performance</span>
                </Link>
                <Link href="/inventory/reports/poor-performers" className={getLinkClasses('/inventory/reports/poor-performers')}>
                  <span className="text-lg">📉</span>
                  <span>Poor-Performing Stock</span>
                </Link>
              </>
            )}

            {/* Expiry Management — shown for users who can view stock alerts or manage expiry actions */}
            {(isSystemAdmin(currentUser) || hasPermission('canViewStockAlerts') || hasPermission('canManageExpiryActions')) && (
              <Link href="/expiry" className={getLinkClasses('/expiry')}>
                <span className="text-lg">🗓️</span>
                <span>Expiry Management</span>
              </Link>
            )}

            {/* Salesperson EOD — submit + history links */}
            {currentBusiness?.requireSalespersonEod && (
              currentBusiness?.role === 'salesperson' ||
              (currentBusiness?.role === 'grocery-associate' && currentBusiness?.businessType === 'grocery')
            ) && (
              <>
                <Link href="/eod/submit" className={getLinkClasses('/eod/submit')}>
                  <span className="text-lg">📤</span>
                  <span>Submit EOD Report</span>
                </Link>
                <Link href="/eod/history" className={getLinkClasses('/eod/history')}>
                  <span className="text-lg">📋</span>
                  <span>My EOD History</span>
                </Link>
              </>
            )}

            {/* Staff EOD Status — manager/admin view */}
            {(isSystemAdmin(currentUser) || hasPermission('canCloseBooks')) && currentBusiness?.requireSalespersonEod && (
              <Link href="/eod/manager" className={getLinkClasses('/eod/manager')}>
                <span className="text-lg">📋</span>
                <span>Staff EOD Status</span>
              </Link>
            )}

            {/* EOD Discrepancy Report */}
            {(isSystemAdmin(currentUser) || hasPermission('canCloseBooks') || hasPermission('canAccessFinancialData')) && currentBusiness?.requireSalespersonEod && (
              <Link href="/reports/eod-discrepancy" className={getLinkClasses('/reports/eod-discrepancy')}>
                <span className="text-lg">📊</span>
                <span>EOD Discrepancy</span>
              </Link>
            )}

            {/* Salesperson Shortfall Report */}
            {(isSystemAdmin(currentUser) || hasPermission('canCloseBooks') || hasPermission('canAccessFinancialData')) && currentBusiness?.requireSalespersonEod && (
              <Link href="/reports/salesperson-shortfall" className={getLinkClasses('/reports/salesperson-shortfall')}>
                <span className="text-lg">📉</span>
                <span>SP Shortfall</span>
              </Link>
            )}

            {/* Petty Cash — shown for users with petty_cash.approve OR petty_cash.request permission */}
            {(canApprovePettyCashSys || canRequestPettyCashSys) && (
              <Link
                href="/petty-cash"
                className={getLinkClasses('/petty-cash')}
              >
                <span className="text-lg">💵</span>
                <span>Petty Cash</span>
                {pendingPettyCashCount > 0 && (
                  <span className="ml-auto bg-orange-500 text-white text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center leading-tight">
                    {pendingPettyCashCount > 99 ? '99+' : pendingPettyCashCount}
                  </span>
                )}
              </Link>
            )}

            {/* Chicken Run */}
            {hasPermission('canManageChickenRun') && (
              <>
                <Link
                  href="/chicken-run"
                  className={getLinkClasses('/chicken-run')}
                >
                  <span className="text-lg">🐔</span>
                  <span>Chicken Run</span>
                </Link>
                {pathname.startsWith('/chicken-run') && (
                  <div className="ml-4 space-y-0.5">
                    <Link
                      href="/chicken-run"
                      className={getLinkClasses('/chicken-run')}
                    >
                      <span className="text-base">📊</span>
                      <span>Dashboard</span>
                    </Link>
                    <Link
                      href="/chicken-run/batches/new"
                      className={getLinkClasses('/chicken-run/batches/new')}
                    >
                      <span className="text-base">➕</span>
                      <span>New Batch</span>
                    </Link>
                    <Link
                      href="/chicken-run/inventory"
                      className={getLinkClasses('/chicken-run/inventory')}
                    >
                      <span className="text-base">🧊</span>
                      <span>Inventory</span>
                    </Link>
                    <Link
                      href="/chicken-run/reports"
                      className={getLinkClasses('/chicken-run/reports')}
                    >
                      <span className="text-base">📈</span>
                      <span>Reports</span>
                    </Link>
                    <Link
                      href="/chicken-run/costs"
                      className={getLinkClasses('/chicken-run/costs')}
                    >
                      <span className="text-base">💰</span>
                      <span>Costs</span>
                    </Link>
                    <Link
                      href="/chicken-run/settings"
                      className={getLinkClasses('/chicken-run/settings')}
                    >
                      <span className="text-base">⚙️</span>
                      <span>Settings</span>
                    </Link>
                  </div>
                )}
              </>
            )}
            </>)}

            {/* Asset Management */}
            {(isSystemAdmin(currentUser) || hasPermission('canManageAssets')) && (
              <Link
                href="/assets"
                className={getLinkClasses('/assets')}
              >
                <span className="text-lg">🏷️</span>
                <span>Assets</span>
              </Link>
            )}

            {/* Policy Management */}
            {(isSystemAdmin(currentUser) || hasPermission('canManagePolicies')) && (
              <Link
                href="/policies"
                className={getLinkClasses('/policies')}
              >
                <span className="text-lg">📋</span>
                <span>Policies</span>
              </Link>
            )}
          </>
        )}

        {/* Only show Finance & Operations section if the user has at least one item inside */}
        {(() => {
          const hasFinanceOpsItems =
            hasPermission('canAccessPersonalFinance') ||
            hasPermission('canAccessVehicles') || hasPermission('canLogDriverTrips') || hasPermission('canLogDriverMaintenance') ||
            hasPermission('canManagePersonalContractors') ||
            hasPermission('canManageEmployees') || hasPermission('canEditEmployees') || hasPermission('canManageBusinessUsers') ||
            isSystemAdmin(currentUser) || hasPermission('canAccessPayroll') || hasPermission('canAccessPayrollAccount') ||
            hasPermission('canViewExpenseReports') ||
            (hasPermission('canAccessExpenseAccount') && grantedAccounts.length > 0) ||
            hasPermission('canViewPayees') ||
            hasPermission('canSetupPortalIntegration') ||
            hasPermission('canAccessFinancialData') ||
            hasPermission('canSubmitSupplierPaymentRequests') ||
            hasPermission('canViewSupplierPaymentQueue')
          if (!hasFinanceOpsItems) return null
          return (
        <button
          type="button"
          onClick={() => toggleSection('financeOps')}
          className="w-full flex items-center justify-between pt-4 pb-2 text-left"
        >
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Finance &amp; Operations</h3>
          <span className="text-gray-500 dark:text-gray-400 text-xs">{financeOpsSectionExpanded ? '▼' : '▶'}</span>
        </button>
          )
        })()}

        {financeOpsSectionExpanded && (<>
        {/* Business and Personal Finances - User-level permissions (business-agnostic) */}
  {hasPermission('canAccessPersonalFinance') && (
          <div className="pt-2">
            <button
              onClick={() => navigateTo('/personal')}
              className={getLinkClasses('/personal')}
            >
              <span className="text-lg">💰</span>
              <span>Business and Personal Finances</span>
            </button>
          </div>
        )}

        {/* Fleet Management - User-level permissions (business-agnostic) */}
  {(hasPermission('canAccessVehicles') || hasPermission('canLogDriverTrips') || hasPermission('canLogDriverMaintenance')) && (
          <div className="pt-1">
            <button
              onClick={() => {
                // Drivers go to driver portal, others go to full vehicle management
                const isDriver = currentUser &&
                  hasUserPermission(currentUser, 'canLogDriverTrips') &&
                  hasUserPermission(currentUser, 'canLogDriverMaintenance') &&
                  !hasUserPermission(currentUser, 'canAccessPersonalFinance') &&
                  !isSystemAdmin(currentUser)

                navigateTo(isDriver ? '/driver' : '/vehicles')
              }}
              className={getLinkClasses('/vehicles')}
            >
              <span className="text-lg">🚗</span>
              <span>Fleet Management</span>
            </button>
          </div>
        )}

        {/* Contractor Management - User-level permissions (business-agnostic) */}
  {hasPermission('canManagePersonalContractors') && (
          <div className="pt-1">
            <button
              onClick={() => navigateTo('/contractors')}
              className={getLinkClasses('/contractors')}
            >
              <span className="text-lg">👷</span>
              <span>Contractor Management</span>
            </button>
          </div>
        )}

        {/* Individual Access Items - Only for actual managers and system admins, NOT promoted drivers */}

        {/* Employees - Only for users with management permissions, not just viewing */}
        {/* Employees link moved to Employee Management submenu */}

        {/* Warehouse - Only for users with warehouse permission */}
        {(isSystemAdmin(currentUser) || hasPermission('canAccessWarehouse')) && (
          <Link
            href="/warehouse"
            className={getLinkClasses('/warehouse')}
          >
            <span className="text-lg">🏭</span>
            <span>Warehouse</span>
          </Link>
        )}

        {/* Payroll - Only for users with payroll permissions */}
        {(isSystemAdmin(currentUser) || hasPermission('canAccessPayroll')) && (
          <Link
            href="/payroll"
            className={getLinkClasses('/payroll')}
          >
            <span className="text-lg">💵</span>
            <span>Payroll</span>
          </Link>
        )}

        {/* Payroll Account - Only for users with payroll account permissions */}
        {(isSystemAdmin(currentUser) || hasPermission('canAccessPayrollAccount')) && (
          <>
            <Link
              href="/payroll/account"
              className={getLinkClasses('/payroll/account')}
            >
              <span className="text-lg">💰</span>
              <span>Payroll Account</span>
            </Link>

            {/* Payroll Account Sub-menu - Show when on payroll account pages */}
            {pathname.startsWith('/payroll/account') && (
              <div className="ml-8 space-y-1 mt-1">
                {(isSystemAdmin(currentUser) || hasPermission('canMakePayrollDeposits')) && (
                  <Link
                    href="/payroll/account/deposits"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>💸</span>
                    <span>Deposits</span>
                  </Link>
                )}

                {(isSystemAdmin(currentUser) || hasPermission('canMakePayrollPayments')) && (
                  <>
                    <Link
                      href="/payroll/account/payments"
                      className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                    >
                      <span>💳</span>
                      <span>Batch Payments</span>
                    </Link>

                    <Link
                      href="/payroll/account/payments/advance"
                      className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                    >
                      <span>⚡</span>
                      <span>Salary Advance</span>
                    </Link>
                  </>
                )}

                {(isSystemAdmin(currentUser) || hasPermission('canViewPayrollHistory')) && (
                  <Link
                    href="/payroll/account/payments/history"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>📜</span>
                    <span>Payment History</span>
                  </Link>
                )}
              </div>
            )}
          </>
        )}

        {/* Tax Tables - all payroll users can view; manage requires canManagePayroll */}
        {(isSystemAdmin(currentUser) || hasPermission('canAccessPayroll')) && (
          <Link
            href="/payroll/tax-tables"
            className={getLinkClasses('/payroll/tax-tables')}
          >
            <span className="text-lg">📊</span>
            <span>Tax Tables</span>
          </Link>
        )}

        {/* Expense Accounts - Only for managers/admins who can view reports */}
        {hasPermission('canViewExpenseReports') && (
          <>
            <Link
              href="/expense-accounts"
              className={getLinkClasses('/expense-accounts')}
            >
              <span className="text-lg">💳</span>
              <span>Expense Accounts</span>
              {pendingPaymentRequestCount > 0 && (
                <span className="ml-auto bg-indigo-500 text-white text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center leading-tight">
                  {pendingPaymentRequestCount > 99 ? '99+' : pendingPaymentRequestCount}
                </span>
              )}
            </Link>

            {/* Expense Accounts Sub-menu - Always visible when Finance & Ops is expanded */}
            {(
              <div className="ml-8 space-y-1 mt-1">
                {hasPermission('canCreateExpenseAccount') && (
                  <Link
                    href="/expense-accounts/new"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>➕</span>
                    <span>Create Account</span>
                  </Link>
                )}

                {hasPermission('canViewExpenseReports') && (
                  <Link
                    href="/expense-accounts/lenders"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>🏦</span>
                    <span>Lenders</span>
                  </Link>
                )}

                {(isSystemAdmin(currentUser) || hasPermission('canAccessExpenseAccount')) && (
                  <Link
                    href="/expense-accounts/auto-deposits"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>💳</span>
                    <span>EOD Auto-Deposits</span>
                  </Link>
                )}

                {(isSystemAdmin(currentUser) || hasPermission('canSubmitPaymentBatch')) && (
                  <Link
                    href="/expense-accounts/payment-batches"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>📋</span>
                    <span>Payment Batches</span>
                    {pendingPaymentRequestCount > 0 && (
                      <span className="ml-auto bg-amber-500 text-white text-xs font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center">
                        {pendingPaymentRequestCount}
                      </span>
                    )}
                  </Link>
                )}

                {(isSystemAdmin(currentUser) || hasPermission('canSubmitPaymentBatch')) && (
                  <Link
                    href="/cash-bucket"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>🪣</span>
                    <span>Cash Bucket</span>
                  </Link>
                )}

                {(isSystemAdmin(currentUser) || hasPermission('canViewCashBucketReport')) && (
                  <Link
                    href="/cash-bucket/report"
                    className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                  >
                    <span>📊</span>
                    <span>Cash Bucket Report</span>
                  </Link>
                )}

                {hasPermission('canViewExpenseReports') && (
                  <>
                    <Link
                      href="/expense-accounts/reports"
                      className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                    >
                      <span>📊</span>
                      <span>Reports Hub</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/accounts-overview"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>🏦</span>
                      <span>Accounts Overview</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/loans"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>💼</span>
                      <span>Loan Portfolio</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/lending"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>🤝</span>
                      <span>Lending Portfolio</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/categories"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>🏷️</span>
                      <span>Category Analysis</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/payees"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>👥</span>
                      <span>Payee Analysis</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/trends"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>📈</span>
                      <span>Monthly Trends</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/transfers"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>🔄</span>
                      <span>Transfer Report</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/payee-history"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>🧾</span>
                      <span>Payee History</span>
                    </Link>
                    <Link
                      href="/expense-accounts/reports/payee-insights"
                      className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 pl-7 pr-3 py-1.5 rounded flex items-center space-x-2"
                    >
                      <span>📊</span>
                      <span>Payee Insights</span>
                    </Link>
                  </>
                )}

                {hasTransferrableAccounts && (
                  <Link
                    href="/expense-accounts/transfer"
                    className={`text-sm px-3 py-2 rounded flex items-center space-x-2 ${pathname === '/expense-accounts/transfer' ? 'bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800'}`}
                  >
                    <span>🔄</span>
                    <span>Transfer Funds</span>
                  </Link>
                )}
              </div>
            )}

          </>
        )}

        {/* Business Accounts */}
        {(isSystemAdmin(currentUser) || hasPermission('canAccessFinancialData')) && (
          <Link
            href="/business-accounts"
            className={getLinkClasses('/business-accounts')}
          >
            <span className="text-lg">🏦</span>
            <span>Business Accounts</span>
          </Link>
        )}

        {/* Supplier Payments */}
        {(hasPermission('canViewSupplierPaymentQueue') || hasPermission('canSubmitSupplierPaymentRequests')) && (
          <>
            <Link
              href={hasPermission('canViewSupplierPaymentQueue') ? '/supplier-payments' : '/supplier-payments/my-requests'}
              className={getLinkClasses('/supplier-payments')}
            >
              <span className="text-lg">🧾</span>
              <span>Supplier Payments</span>
              {pendingPaymentRequestCount > 0 && (
                <span className="ml-auto bg-red-500 text-white text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center leading-tight">
                  {pendingPaymentRequestCount > 99 ? '99+' : pendingPaymentRequestCount}
                </span>
              )}
            </Link>
            <div className="ml-8 space-y-1 mt-1">
              {hasPermission('canViewSupplierPaymentQueue') && (
                <Link
                  href="/supplier-payments"
                  className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                >
                  <span>📋</span>
                  <span>Approval Queue</span>
                </Link>
              )}
              {hasPermission('canViewSupplierPaymentReports') && (
                <Link
                  href="/supplier-payments/reports"
                  className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                >
                  <span>📊</span>
                  <span>Reports</span>
                </Link>
              )}
              {hasPermission('canSubmitSupplierPaymentRequests') && (
                <Link
                  href="/supplier-payments/request"
                  className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                >
                  <span>➕</span>
                  <span>Submit Request</span>
                </Link>
              )}
              {hasPermission('canSubmitSupplierPaymentRequests') && (
                <Link
                  href="/supplier-payments/my-requests"
                  className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center space-x-2"
                >
                  <span>📄</span>
                  <span>My Requests</span>
                </Link>
              )}
            </div>
          </>
        )}

        {/* Cross-business granted accounts — visible to anyone with expense account access */}
        {hasPermission('canAccessExpenseAccount') && grantedAccounts.length > 0 && (
          <div className="ml-8 space-y-1 mt-1">
            <p className="text-xs text-gray-500 px-3 py-1 uppercase tracking-wide">My Accounts</p>
            {grantedAccounts.map(acct => (
              <Link
                key={acct.id}
                href={`/expense-accounts/${acct.id}`}
                className="text-sm text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-gray-800 px-3 py-2 rounded flex items-center justify-between"
              >
                <span className="truncate">{acct.accountName}</span>
                {acct.permissionLevel === 'VIEW' && (
                  <span className="ml-1 text-xs text-gray-500 flex-shrink-0">view</span>
                )}
              </Link>
            ))}
          </div>
        )}

        {/* Payee Management - Only for users with payee permissions */}
        {hasPermission('canViewPayees') && (
          <Link
            href="/payees"
            className={getLinkClasses('/payees')}
          >
            <span className="text-lg">👥</span>
            <span>Payee Management</span>
          </Link>
        )}

        {/* Loan Repayments - for assigned managers/lenders */}
        {(hasPermission('canAccessPersonalFinance') || hasPermission('canManageBusinessLoans')) && (
          <Link
            href="/loans"
            className={getLinkClasses('/loans')}
          >
            <span className="text-lg">🏦</span>
            <span>Loan Repayments</span>
          </Link>
        )}

        {/* ESP32 WiFi Portal - Only for admins/managers who can setup integration */}
        {(isSystemAdmin(currentUser) || hasPermission('canSetupPortalIntegration')) && (
          <Link
            href="/wifi-portal"
            className={getLinkClasses('/wifi-portal')}
          >
            <span className="text-lg">📡</span>
            <span>ESP32 WiFi Portal</span>
          </Link>
        )}

        {/* R710 WiFi Portal - Only for admins/managers who can setup integration */}
        {(isSystemAdmin(currentUser) || hasPermission('canSetupPortalIntegration')) && (
          <Link
            href="/r710-portal"
            className={getLinkClasses('/r710-portal')}
          >
            <span className="text-lg">📶</span>
            <span>R710 WiFi Portal</span>
          </Link>
        )}

        {/* Workstation Agents (MBM-275) - pairs a workstation's scale AND/OR
            printer relay to this business; same gate as the page itself
            (isSystemAdmin || isBusinessOwner). Previously only reachable via
            a buried link inside Settings -> POS Settings -> Scale & Weighing
            — real discoverability gap, since printer setup has nothing to do
            with scale settings. */}
        {(isSystemAdmin(currentUser) || isBusinessOwner) && (
          <Link
            href="/admin/workstation-agents"
            className={getLinkClasses('/admin/workstation-agents')}
          >
            <span className="text-lg">🔌</span>
            <span>Workstation Agents</span>
          </Link>
        )}

        {/* Farm Cameras (MBM-331) - Farm Control connection, camera businesses, user links */}
        {hasUserPermission(currentUser, 'canManageFarmControl') && (
          <Link
            href="/admin/farm-control"
            className={getLinkClasses('/admin/farm-control')}
          >
            <span className="text-lg">📷</span>
            <span>Farm Cameras</span>
          </Link>
        )}

        {/* Printer Connection Mode (MBM-275) - system admin only, printers are a global resource */}
        {isSystemAdmin(currentUser) && (
          <Link
            href="/admin/network-printers"
            className={getLinkClasses('/admin/network-printers')}
          >
            <span className="text-lg">🖨️</span>
            <span>Printer Connection Mode</span>
          </Link>
        )}

        {/* Reports - Only for managers and admins, not drivers */}
        {(hasPermission('canManageBusinessUsers') || hasPermission('canAccessFinancialData')) && (
          <Link
            href="/reports"
            className="sidebar-link flex items-center space-x-3"
          >
            <span className="text-lg">📈</span>
            <span>Reports</span>
          </Link>
        )}

        {/* HR Reports - Only for users with actual employee management permissions */}
        {(hasPermission('canManageEmployees') || hasPermission('canEditEmployees')) && (
          <Link
            href="/admin/reports"
            className="sidebar-link flex items-center space-x-3"
          >
            <span className="text-lg">📊</span>
            <span>HR Reports</span>
          </Link>
        )}

        {/* Cash Allocation Summary - admin / canViewExpenseReports */}
        {(isSystemAdmin || hasPermission('canManageAllBusinesses') || hasPermission('canViewExpenseReports')) && (
          <Link
            href="/admin/reports/cash-allocation-summary"
            className="sidebar-link flex items-center space-x-3"
          >
            <span className="text-lg">💰</span>
            <span>Cash Allocation</span>
            {pendingCashAllocCount > 0 && (
              <span className="ml-auto bg-blue-500 text-white text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center leading-tight">
                {pendingCashAllocCount > 99 ? '99+' : pendingCashAllocCount}
              </span>
            )}
          </Link>
        )}
        </>)}

        {/* Invoices & Quotations */}
        {(isSystemAdmin(currentUser) || hasPermission('canManageBusinessSettings') || hasPermission('canManageAllBusinesses') || hasPermission('canAccessFinancialData') || hasPermission('canManageEmployees')) && (
          <Link
            href="/admin/invoices"
            className={getLinkClasses('/admin/invoices')}
          >
            <span className="text-lg">📄</span>
            <span>Invoices & Quotes</span>
          </Link>
        )}

        <button
          type="button"
          onClick={() => toggleSection('tools')}
          className="w-full flex items-center justify-between pt-4 pb-2 text-left"
        >
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Tools</h3>
          <span className="text-gray-500 dark:text-gray-400 text-xs">{toolsSectionExpanded ? '▼' : '▶'}</span>
        </button>

        {toolsSectionExpanded && (<>
        {/* Receipt History - Universal receipt search and reprint */}
        <Link
          href={`/universal/receipts${currentBusinessId ? `?businessId=${currentBusinessId}` : ''}`}
          className={getLinkClasses('/universal/receipts')}
        >
          <span className="text-lg">🧾</span>
          <span>Receipt History</span>
        </Link>

        {/* My Cameras (MBM-331; in Tools since MBM-339, so everyone with cameras finds it) */}
        {hasFarmCameras && (
          <Link href="/cameras" className={getLinkClasses('/cameras')}>
            <span className="text-lg">📹</span>
            <span>My Cameras</span>
          </Link>
        )}


{/* Business Categories - Cross-business functionality */}
        {(hasPermission('canCreateBusinessCategories') ||
          hasPermission('canEditBusinessCategories') ||
          hasPermission('canDeleteBusinessCategories')) && (
          <Link
            href="/business/categories"
            className={getLinkClasses('/business/categories')}
          >
            <span className="text-lg">📁</span>
            <span>Business Categories</span>
          </Link>
        )}

        {/* Inventory Categories - Business-specific inventory category management */}
        {(hasPermission('canCreateInventoryCategories') ||
          hasPermission('canEditInventoryCategories') ||
          hasPermission('canDeleteInventoryCategories')) && (
          <Link
            href="/business/inventory-categories"
            className={getLinkClasses('/business/inventory-categories')}
          >
            <span className="text-lg">📦</span>
            <span>Inventory Categories</span>
          </Link>
        )}

        {/* Barcode Management - Universal barcode template and print job management */}
        {(isSystemAdmin(currentUser) || hasPermission('canViewBarcodeTemplates') || hasPermission('canManageBarcodeTemplates') || hasUserPermission(currentUser, 'canViewBarcodeTemplates') || hasUserPermission(currentUser, 'canManageBarcodeTemplates')) && (
          <Link
            href={`/universal/barcode-management${currentBusinessId ? `?businessId=${currentBusinessId}` : ''}`}
            className={getLinkClasses('/universal/barcode-management')}
          >
            <span className="text-lg">🏷️</span>
            <span>Barcode Management</span>
          </Link>
        )}

        {/* Image Gallery - Business-wide image browsing + inventory linkage (MBM-294).
            Opened to clothing (2026-09-06), then grocery + hardware (2026-09-08) --
            see GALLERY_ENABLED_BUSINESS_TYPES. Gated on business membership, not a
            specific permission — matches the API's own auth model. */}
        {!!currentBusiness && GALLERY_ENABLED_BUSINESS_TYPES.includes(currentBusiness.businessType) && (isSystemAdmin(currentUser) || !!currentBusinessId) && (
          <Link
            href="/universal/image-gallery"
            className={getLinkClasses('/universal/image-gallery')}
          >
            <span className="text-lg">🖼️</span>
            <span>Image Gallery</span>
          </Link>
        )}

        {/* Supplier Management - Business-specific supplier management */}
        {(hasPermission('canViewSuppliers') ||
          hasPermission('canCreateSuppliers') ||
          hasPermission('canEditSuppliers')) && (
          <Link
            href="/business/suppliers"
            className={getLinkClasses('/business/suppliers')}
          >
            <span className="text-lg">🚚</span>
            <span>Suppliers</span>
          </Link>
        )}

        {/* Individuals Management - Payee individuals (cross-business) */}
        {(isSystemAdmin(currentUser) ||
          hasPermission('canViewPayees') ||
          hasPermission('canCreatePayees') ||
          hasPermission('canEditPayees')) && (
          <Link
            href="/payees"
            className={getLinkClasses('/payees')}
          >
            <span className="text-lg">🧑</span>
            <span>Individuals</span>
          </Link>
        )}

        {/* Contractors Management */}
        {(isSystemAdmin(currentUser) ||
          hasPermission('canManagePersonalContractors') ||
          hasUserPermission(currentUser, 'canManagePersonalContractors')) && (
          <Link
            href="/contractors"
            className={getLinkClasses('/contractors')}
          >
            <span className="text-lg">👷</span>
            <span>Contractors</span>
          </Link>
        )}

        {/* Location Management - Business-specific location management */}
        {(hasPermission('canViewLocations') ||
          hasPermission('canCreateLocations') ||
          hasPermission('canEditLocations')) && (
          <Link
            href="/business/locations"
            className={getLinkClasses('/business/locations')}
          >
            <span className="text-lg">📍</span>
            <span>Locations</span>
          </Link>
        )}

        {/* Customer Management - Cross-business functionality */}
        {(hasPermission('canAccessCustomers') || hasPermission('canManageCustomers')) && (
          <Link
            href="/customers"
            className={getLinkClasses('/customers')}
          >
            <span className="text-lg">👥</span>
            <span>Customer Management</span>
          </Link>
        )}

        {/* Customer Reports */}
        {(hasPermission('canAccessCustomers') || hasPermission('canManageCustomers')) && (
          <Link
            href="/customers/reports"
            className={getLinkClasses('/customers/reports')}
          >
            <span className="text-lg">📊</span>
            <span>Customer Reports</span>
          </Link>
        )}

        {/* Layby Management - Cross-business functionality */}
        {hasPermission('canManageLaybys') && (
          <Link
            href="/business/laybys"
            className={getLinkClasses('/business/laybys')}
          >
            <span className="text-lg">🛍️</span>
            <span>Layby Management</span>
          </Link>
        )}

        {/* Project Management - Cross-business functionality */}
  {(isSystemAdmin(currentUser) || hasPermission('canViewProjects') || hasPermission('canAccessPersonalFinance')) && (
          <Link
            href="/projects"
            className={getLinkClasses('/projects')}
          >
            <span className="text-lg">📋</span>
            <span>Project Management</span>
          </Link>
        )}


        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('chat:open'))}
          className="sidebar-link flex items-center space-x-3 w-full text-left"
        >
          <span className="text-lg">💬</span>
          <span>Team Chat</span>
        </button>
        </>)}

        {/* Employee Management Section - Only for users with actual management permissions */}
        {(hasPermission('canManageEmployees') ||
          hasPermission('canManageJobTitles') ||
          hasPermission('canEditEmployees') ||
          hasPermission('canManageBenefitTypes') ||
          hasPermission('canManageCompensationTypes') ||
          hasPermission('canManageDisciplinaryActions')) && (
          <>
            <button
              type="button"
              onClick={() => toggleSection('employee')}
              className="w-full flex items-center justify-between pt-4 pb-2 text-left"
            >
              <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Employee Management</h3>
              <span className="text-gray-500 dark:text-gray-400 text-xs">{employeeSectionExpanded ? '▼' : '▶'}</span>
            </button>

            {employeeSectionExpanded && (<>
                        {(hasPermission('canManageEmployees') || hasPermission('canEditEmployees') || hasPermission('canManageBusinessUsers')) && (
                          <Link
                            href="/employees"
                            className="sidebar-link flex items-center space-x-3"
                          >
                            <span className="text-lg">👤</span>
                            <span>Employees</span>
                          </Link>
                        )}
            {hasPermission('canManageJobTitles') && (
              <Link
                href="/admin/job-titles"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">💼</span>
                <span>Job Titles</span>
              </Link>
            )}

            {hasPermission('canEditEmployees') && (
              <Link
                href="/admin/hierarchy"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">🌳</span>
                <span>Hierarchy</span>
              </Link>
            )}

            {(hasPermission('canManageBenefitTypes') || hasPermission('canManageCompensationTypes')) && (
              <Link
                href="/admin/benefits"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">💰</span>
                <span>Benefits & Compensation</span>
              </Link>
            )}

            {hasPermission('canManageDisciplinaryActions') && (
              <Link
                href="/admin/disciplinary"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">⚠️</span>
                <span>Disciplinary Actions</span>
              </Link>
            )}

            {(hasPermission('canManageEmployees') || hasPermission('canEditEmployees')) && (
              <Link
                href="/employees/clock-in"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">🕐</span>
                <span>Clock-In Management</span>
              </Link>
            )}

            {(hasPermission('canManageEmployees') || hasPermission('canEditEmployees')) && (
              <Link
                href="/employees/absences"
                className={getLinkClasses('/employees/absences')}
              >
                <span className="text-lg">📋</span>
                <span>Absences</span>
              </Link>
            )}


            {(isSystemAdmin(currentUser) || hasPermission('canAccessPerDiem') || hasPermission('canAccessPayroll')) && (
              <Link
                href="/employees/per-diem"
                className={getLinkClasses('/employees/per-diem')}
              >
                <span className="text-lg">🗂️</span>
                <span>Per Diem</span>
              </Link>
            )}
            </>)}
          </>
        )}

  {(hasPermission('canManageBusinessUsers') || hasPermission('canManageBusinessSettings') || canManageSessions) && (
          <>
            <button
              type="button"
              onClick={() => toggleSection('admin')}
              className="w-full flex items-center justify-between pt-4 pb-2 text-left"
            >
              <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Administration</h3>
              <span className="text-gray-500 dark:text-gray-400 text-xs">{adminSectionExpanded ? '▼' : '▶'}</span>
            </button>

            {adminSectionExpanded && (<>
            {isSystemAdmin(currentUser) && (
              <Link
                href="/admin"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">🛠️</span>
                <span>System Administration</span>
              </Link>
            )}

            {isSystemAdmin(currentUser) && (
              <Link
                href="/admin/petty-cash-permissions"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">💵</span>
                <span>Petty Cash Permissions</span>
              </Link>
            )}

            {(isSystemAdmin(currentUser) || hasPermission('canReversePaymentsToPettyCash')) && (
              <Link
                href="/admin/reverse-payments"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">↩️</span>
                <span>Reverse Payments</span>
              </Link>
            )}

            {(isSystemAdmin(currentUser) || hasPermission('canManageWifiPortal')) && (
              <Link
                href={
                  pathname.startsWith('/r710-portal')
                    ? '/admin/connected-clients?system=R710'
                    : pathname.startsWith('/wifi-portal')
                    ? '/admin/connected-clients?system=ESP32'
                    : '/admin/connected-clients'
                }
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">📡</span>
                <span>Connected Clients</span>
              </Link>
            )}

            {isSystemAdmin(currentUser) && (
              <Link
                href="/admin/personal-finance"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">💰</span>
                <span>Global Finance</span>
              </Link>
            )}

            {isSystemAdmin(currentUser) && (
              <Link
                href="/admin/contractors"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">👷</span>
                <span>Global Contractors</span>
              </Link>
            )}

            {isSystemAdmin(currentUser) && (
              <Link
                href="/admin/policy-templates"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">📋</span>
                <span>Policy Templates</span>
              </Link>
            )}
            
            {/* MBM-351: who is signed in where; sign out / suspend */}
            {canManageSessions && (
              <Link
                href="/admin/user-sessions"
                className={getLinkClasses('/admin/user-sessions')}
              >
                <span className="text-lg">🔐</span>
                <span>Signed-in Users</span>
              </Link>
            )}

            {hasPermission('canManageBusinessUsers') && (
              <Link 
                href="/admin/users" 
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">👥</span>
                <span>User Management</span>
              </Link>
            )}
            
            {hasPermission('canManageBusinessSettings') && (
              <Link 
                href="/admin/settings" 
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">⚙️</span>
                <span>System Settings</span>
              </Link>
            )}
            
            {hasPermission('canManageBusinessUsers') && (
              <Link 
                href="/business/manage" 
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">🏢</span>
                <span>Business Management</span>
              </Link>
            )}
            
            {hasPermission('canAccessFinancialData') && (
              <Link
                href="/business/manage/loans"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">💰</span>
                <span>Business Loans</span>
              </Link>
            )}

            {hasPermission('canAccessFinancialData') && (
              <Link
                href="/business/manage/allocation-backlog"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">⏳</span>
                <span>Allocation Backlog</span>
              </Link>
            )}

            {hasPermission('canManageBusinessLoans') && (
              <Link
                href="/admin/loans"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">🏦</span>
                <span>Loan Repayments</span>
                {pendingLoanLockCount > 0 && (
                  <span className="ml-auto bg-yellow-500 text-white text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center leading-tight">
                    {pendingLoanLockCount > 99 ? '99+' : pendingLoanLockCount}
                  </span>
                )}
              </Link>
            )}

            {hasPermission('canManageBusinessSettings') && (
              <Link
                href="/admin/umbrella-business"
                className="sidebar-link flex items-center space-x-3"
              >
                <span className="text-lg">🏢</span>
                <span>Umbrella Business</span>
              </Link>
            )}
            </>)}

          </>
        )}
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