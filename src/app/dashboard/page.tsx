'use client'


// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';
import { ProtectedRoute } from '@/components/auth/protected-route'
import type { BusinessSalesComparison } from '@/lib/sales-performance/calculate-sales-period-comparison'
import { useSession } from 'next-auth/react'
import { MainLayout } from '@/components/layout/main-layout'
import { ContentLayout } from '@/components/layout/content-layout'
import Link from 'next/link'
import { useState, useEffect, Suspense } from 'react'
import { ExpenseDetailModal } from '@/components/personal/expense-detail-modal'
import { OrderDetailModal } from '@/components/restaurant/order-detail-modal'
import { ProjectDetailModal } from '@/components/construction/project-detail-modal'
import { TransactionDetailModal } from '@/components/construction/transaction-detail-modal'
import { BusinessOrderDetailModal } from '@/components/business/business-order-detail-modal'
import { UserEditModal } from '@/components/user-management/user-edit-modal'
import { hasUserPermission, isSystemAdmin, SessionUser } from '@/lib/permission-utils'
import { LaybyAlertsWidget } from '@/components/laybys/layby-alerts-widget'
import { LowBalanceAlert } from '@/components/expense-account/low-balance-alert'
import { R710AlertsWidget } from '@/components/r710/r710-alerts-widget'
import { WorkstationAgentStatusWidget } from '@/components/workstation-agents/workstation-agent-status-widget'
import { FirstSystemAdminNote } from '@/components/system/first-system-admin-note'
import { CashPositionCards, type CashPositionData } from '@/components/cash-position/cash-position-cards'
import { BusinessBalanceDisplay } from '@/components/business/business-balance-display'
import { LoanBreakdownCard } from '@/components/business/loan-breakdown-card'
import { LoanPendingActionsWidget } from '@/components/loans/loan-pending-actions-widget'
import { BusinessLoansWidget } from '@/components/loans/business-loans-widget'
import { EodAccountsWidget } from '@/components/dashboard/eod-accounts-widget'
import { InternalLoansCard } from '@/components/dashboard/internal-loans-card'
import { ExpiryAlertsWidget } from '@/components/inventory/expiry-alerts-widget'
import { SalespersonEodStatusCard } from '@/components/eod/salesperson-eod-status-card'
import { ManagerEodStatusWidget } from '@/components/eod/manager-eod-status-widget'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useAlert } from '@/components/ui/confirm-modal'
import { useRouter, useSearchParams } from 'next/navigation'
import { usePendingActionsCount } from '@/hooks/use-pending-actions-count'
import { SalesExpenseSnapshot } from '@/components/reports/sales-expense-snapshot'
import { ModalPortal } from '@/components/ui/modal-portal'
import { DailySummaryDetail } from '@/components/dashboard/daily-summary-detail'

// Sales Balance: green when zero or above, red when below zero (shown as -$101.90).
function salesBalanceClass(v: number | null | undefined) {
  return (v ?? 0) < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'
}
function formatSalesBalance(v: number | null | undefined) {
  const n = v ?? 0
  return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export default function Dashboard() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <DashboardContent />
    </Suspense>
  )
}

function DashboardContent() {
  const { data: session } = useSession()
  const customAlert = useAlert()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { currentBusiness, switchBusiness, activeBusinesses, loading: businessesLoading, hasPermission, hasPermissionInBusiness, isSystemAdmin: isSysAdmin } = useBusinessPermissionsContext()
  const pendingActionsCount = usePendingActionsCount()
  const currentUser = session?.user as any
  const businessId = currentBusiness?.businessId
  const [stats, setStats] = useState({
    activeProjects: 0,
    totalRevenue: 0,
    completedRevenue: 0,
    pendingRevenue: 0,
    teamMembers: 1,
    pendingTasks: 0
  })
  const [statsLoading, setStatsLoading] = useState<boolean>(true)
  // MBM-287: same Opening/Cash In/Set Aside/Expenses/Available/Closing
  // summary the Cash Bucket page shows, from the same API — GET
  // /api/cash-bucket, not revenue-breakdown-detailed, since that's the one
  // route that returns the shared calculateCashPosition() result.
  const [cashPosition, setCashPosition] = useState<CashPositionData | null>(null)
  const [cashPositionPeriod, setCashPositionPeriod] = useState<{ start: string; end: string } | null>(null)
  const [showPendingTasks, setShowPendingTasks] = useState<boolean>(false)
  const [pendingTasks, setPendingTasks] = useState<any[]>([])
  const [showRevenueBreakdown, setShowRevenueBreakdown] = useState<boolean>(false)
  const [revenueBreakdown, setRevenueBreakdown] = useState<any>(null)
  const [dailySummary, setDailySummary] = useState<any>(null)
  const [revenueBreakdownFilter, setRevenueBreakdownFilter] = useState<string | null>(null)
  const [recentActivity, setRecentActivity] = useState<any[]>([])
  const [activityLoading, setActivityLoading] = useState<boolean>(true)
  const [activitySearchTerm, setActivitySearchTerm] = useState<string>('')
  const [activityFinancialSummary, setActivityFinancialSummary] = useState<any>(null)
  const [activityScopeLabel, setActivityScopeLabel] = useState<string>('Last 7 days')
  const [activityExpanded, setActivityExpanded] = useState<boolean>(false)

  // Activity filter states — today/yesterday/day-before comparison per
  // business, computed server-side (see src/lib/sales-performance) in one
  // call instead of 3 raw fetches per business. Typed straight off the
  // shared service rather than a hand-copied shape, so this can't silently
  // drift out of sync with it again.
  const [salesComparisons, setSalesComparisons] = useState<Record<string, BusinessSalesComparison>>({})
  const [loadingTodayStats, setLoadingTodayStats] = useState(false)

  const [activityFilterScope, setActivityFilterScope] = useState<string>('my') // 'my', 'all', 'user', 'business'
  const [activityFilterUserId, setActivityFilterUserId] = useState<string>('')
  const [activityFilterBusinessId, setActivityFilterBusinessId] = useState<string>('')
  const [availableUsers, setAvailableUsers] = useState<any[]>([])
  const [availableBusinesses, setAvailableBusinesses] = useState<any[]>([])
  const [activityDisplayLimit, setActivityDisplayLimit] = useState<number>(8)
  const [showTeamBreakdown, setShowTeamBreakdown] = useState<boolean>(false)
  const [teamBreakdown, setTeamBreakdown] = useState<any>(null)
  const [showActiveProjects, setShowActiveProjects] = useState<boolean>(false)
  const [activeProjects, setActiveProjects] = useState<any>(null)
  const [projectsFilter, setProjectsFilter] = useState<string>('all')

  // Modal states for detail views
  const [selectedExpense, setSelectedExpense] = useState<any>(null)
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [selectedTransactionId, setSelectedTransactionId] = useState<string | null>(null)
  const [selectedBusinessOrderId, setSelectedBusinessOrderId] = useState<string | null>(null)
  const [selectedUser, setSelectedUser] = useState<any>(null)
  const [showExpenseModal, setShowExpenseModal] = useState<boolean>(false)
  const [showOrderModal, setShowOrderModal] = useState<boolean>(false)
  const [showProjectModal, setShowProjectModal] = useState<boolean>(false)
  const [showTransactionModal, setShowTransactionModal] = useState<boolean>(false)
  const [showBusinessOrderModal, setShowBusinessOrderModal] = useState<boolean>(false)
  const [showUserModal, setShowUserModal] = useState<boolean>(false)
  const [showBizSalesModal, setShowBizSalesModal] = useState<boolean>(false)
  const [bizSalesModalData, setBizSalesModalData] = useState<{ businessId: string; businessName: string; businessType: string } | null>(null)

  // Fetch available users for filtering (admin only)
  const fetchAvailableUsers = async () => {
    if (session?.user?.role !== 'admin') return

    try {
      const response = await fetch('/api/admin/users')
      if (response.ok) {
        const users = await response.json()
        // API returns users directly as array, not wrapped in an object
        setAvailableUsers(Array.isArray(users) ? users : [])
      }
    } catch (error) {
      console.error('Failed to fetch available users:', error)
    }
  }

  // Fetch available businesses for filtering
  const fetchAvailableBusinesses = async () => {
    try {
      const response = await fetch('/api/businesses')
      if (response.ok) {
        const data = await response.json()
        // API returns different structures for admin vs regular users
        // Admin: { businesses: [...] }, Regular: [...] directly
        if (Array.isArray(data)) {
          setAvailableBusinesses(data)
        } else if (data.businesses && Array.isArray(data.businesses)) {
          setAvailableBusinesses(data.businesses)
        } else {
          setAvailableBusinesses([])
        }
      }
    } catch (error) {
      console.error('Failed to fetch available businesses:', error)
    }
  }

  // Fetch dashboard stats
  useEffect(() => {
    const fetchStats = async () => {
      try {
        const response = await fetch('/api/dashboard/stats')
        if (response.ok) {
          const data = await response.json()
          setStats(data)
        }
      } catch (error) {
        console.error('Failed to fetch dashboard stats:', error)
      } finally {
        setStatsLoading(false)
      }
    }

    const fetchRevenueBreakdown = async () => {
      try {
        const response = await fetch('/api/dashboard/revenue-breakdown-detailed')
        if (response.ok) {
          const data = await response.json()
          setRevenueBreakdown(data)
        }
      } catch (error) {
        console.error('Failed to fetch revenue breakdown:', error)
      }
    }

    const fetchDailySummary = async () => {
      try {
        // Same fix as sales-period-comparison below: the server process's
        // own OS timezone doesn't necessarily match the browser's (dev runs
        // the server under Africa/Harare to mirror prod), so "today"/
        // "yesterday" must be computed against the browser's timezone, sent
        // explicitly, not the server's default.
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
        const response = await fetch(`/api/dashboard/daily-business-summary?timezone=${encodeURIComponent(timezone)}`)
        if (response.ok) {
          const data = await response.json()
          setDailySummary(data)
        }
      } catch (error) {
        console.error('Failed to fetch daily business summary:', error)
      }
    }

    if (currentUser) {
      fetchStats()
      fetchRevenueBreakdown()
      fetchDailySummary()
      fetchRecentActivity()
      fetchAvailableUsers()
      fetchAvailableBusinesses()
    }
  }, [session, currentBusiness])

  // MBM-287: same-shaped fetch as the Cash Bucket page — scoped to the
  // currently selected business, or combined across all when none is
  // selected (e.g. the umbrella "All" view), matching GET /api/cash-bucket's
  // existing optional businessId behavior.
  useEffect(() => {
    if (!currentUser) return
    const fetchCashPosition = async () => {
      try {
        const params = new URLSearchParams()
        if (businessId) params.set('businessId', businessId)
        const response = await fetch(`/api/cash-bucket?${params}`, { credentials: 'include' })
        if (response.ok) {
          const json = await response.json()
          setCashPosition(json.data?.cashPosition ?? null)
          setCashPositionPeriod(json.data?.cashPositionPeriod ?? null)
        }
      } catch (error) {
        console.error('Failed to fetch cash position:', error)
      }
    }
    fetchCashPosition()
  }, [currentUser, businessId])

  // Auto-apply filter when scope changes
  useEffect(() => {
    if (currentUser) {
      setActivityLoading(true)
      setActivityDisplayLimit(8) // Reset display limit when filter changes
      fetchRecentActivity()
    }
  }, [activityFilterScope, activityFilterUserId, activityFilterBusinessId, currentBusiness])

  // Fetch detailed pending tasks when modal is opened
  const fetchPendingTasksDetails = async () => {
    try {
      const response = await fetch('/api/pending-tasks')
      if (response.ok) {
        const data = await response.json()
        setPendingTasks(data.tasks || [])
      }
    } catch (error) {
      console.error('Failed to fetch pending tasks details:', error)
    }
  }

  // Fetch detailed revenue breakdown when modal is opened
  const fetchRevenueBreakdown = async () => {
    try {
      const response = await fetch('/api/dashboard/revenue-breakdown-detailed')
      if (response.ok) {
        const data = await response.json()
        setRevenueBreakdown(data)
      }
    } catch (error) {
      console.error('Failed to fetch revenue breakdown:', error)
    }
  }

  // Fetch recent activity
  const fetchRecentActivity = async () => {
    try {
      // Build query parameters for filtering
      const params = new URLSearchParams()
      params.append('scope', activityFilterScope)

      if (activityFilterScope === 'user' && activityFilterUserId) {
        params.append('userId', activityFilterUserId)
      }

      if (activityFilterScope === 'business' && activityFilterBusinessId) {
        params.append('businessId', activityFilterBusinessId)
      }

      const apiUrl = `/api/dashboard/recent-activity?${params.toString()}`

      // Debug logging
      console.log('🔍 Frontend fetchRecentActivity called with:')
      console.log('  - activityFilterScope:', activityFilterScope)
      console.log('  - activityFilterUserId:', activityFilterUserId)
      console.log('  - activityFilterBusinessId:', activityFilterBusinessId)
      console.log('  - apiUrl:', apiUrl)

      const response = await fetch(apiUrl)
      if (response.ok) {
        const data = await response.json()
        console.log('✅ Recent activity API response received:', data)
        setRecentActivity(data.activities || [])
        setActivityFinancialSummary(data.financialSummary || null)
        setActivityScopeLabel(data.financialSummary?.scopeLabel ?? 'Last 7 days')
      } else {
        console.error('❌ Recent activity API response failed:', response.status, response.statusText)
      }
    } catch (error) {
      console.error('Failed to fetch recent activity:', error)
    } finally {
      setActivityLoading(false)
    }
  }

  // Reset activity filters to default values
  const resetActivityFilters = () => {
    setActivityFilterScope('my')
    setActivityFilterUserId('')
    setActivityFilterBusinessId('')
    setActivityDisplayLimit(8) // Reset display limit as well
  }

  // Fetch team breakdown when modal is opened
  const fetchTeamBreakdown = async () => {
    try {
      const response = await fetch('/api/dashboard/team-breakdown')
      if (response.ok) {
        const data = await response.json()
        setTeamBreakdown(data)
      }
    } catch (error) {
      console.error('Failed to fetch team breakdown:', error)
    }
  }

  const fetchActiveProjects = async (filter: string = 'all') => {
    try {
      const url = `/api/dashboard/active-projects${filter !== 'all' ? `?filter=${filter}` : ''}`
      const response = await fetch(url)
      if (response.ok) {
        const data = await response.json()
        setActiveProjects(data)
      }
    } catch (error) {
      console.error('Failed to fetch active projects:', error)
    }
  }

  // Helper function to open appropriate modal based on activity type
  const handleActivityClick = async (activity: any) => {
    // Check if user has access to this activity
    if (activity.linkAccess && !activity.linkAccess.hasAccess) {
      await customAlert({ title: 'Access Denied', description: activity.linkAccess.reason || 'You do not have permission to view this item.' })
      return
    }

    // Extract ID from activity.id (format: "type-id")
    const parts = activity.id.split('-')
    const entityId = parts.slice(1).join('-') // Handle IDs that might contain dashes

    switch (activity.type) {
      case 'expense':
      case 'income':
        // Fetch full expense data on demand before opening modal
        try {
          const response = await fetch(`/api/personal/expenses/${entityId}`)
          if (response.ok) {
            const fullExpenseData = await response.json()
            setSelectedExpense(fullExpenseData)
            setShowExpenseModal(true)
          } else if (response.status === 403) {
            await customAlert({ title: 'Access Denied', description: 'You do not have permission to view this expense.' })
          } else if (response.status === 404) {
            await customAlert({ title: 'Not Found', description: 'Expense not found or has been deleted.' })
          } else {
            await customAlert({ title: 'Load Failed', description: 'Failed to load expense details. Please try again.' })
            console.error('Failed to fetch expense details')
          }
        } catch (error) {
    await customAlert({ title: 'Network Error', description: 'Please check your connection and try again.' })
    console.error('Error fetching expense details:', error)
        }
        break
      case 'order':
        // Check business access for orders
        if (activity.businessInfo && !activity.businessInfo.userHasAccess) {
          await customAlert({ title: 'Access Denied', description: `You do not have access to ${activity.businessInfo.businessName} orders.` })
          return
        }
        setSelectedOrderId(entityId)
        setShowOrderModal(true)
        break
      case 'project':
        setSelectedProjectId(entityId)
        setShowProjectModal(true)
        break
      case 'transaction':
        setSelectedTransactionId(entityId)
        setShowTransactionModal(true)
        break
      case 'business_order':
        setSelectedBusinessOrderId(entityId)
        setShowBusinessOrderModal(true)
        break
      case 'stock_addition':
        // Navigate to the stock additions report for the relevant business
        if (activity.link) {
          router.push(activity.link)
        }
        break
      case 'user_created':
        // Fetch user data and open UserEditModal
        try {
          const response = await fetch(`/api/admin/users/${entityId}`)
          if (response.ok) {
            const userData = await response.json()
            setSelectedUser(userData)
            setShowUserModal(true)
            } else if (response.status === 403) {
            await customAlert({ title: 'Access Denied', description: 'You do not have permission to view this user.' })
          } else if (response.status === 404) {
            await customAlert({ title: 'Not Found', description: 'User not found or has been deleted.' })
          } else {
            await customAlert({ title: 'Load Failed', description: 'Failed to load user details. Please try again.' })
            console.error('Failed to fetch user details')
          }
        } catch (error) {
    await customAlert({ title: 'Network Error', description: 'Please check your connection and try again.' })
    console.error('Error fetching user details:', error)
        }
        break
      default:
        console.warn('Unknown activity type:', activity.type)
        // Fallback to link navigation if available
        if (activity.link) {
          window.open(activity.link, '_blank')
        }
    }
  }

  // Helper functions to close modals
  const closeExpenseModal = () => {
    setShowExpenseModal(false)
    setSelectedExpense(null)
  }

  const closeOrderModal = () => {
    setShowOrderModal(false)
    setSelectedOrderId(null)
  }

  const closeProjectModal = () => {
    setShowProjectModal(false)
    setSelectedProjectId(null)
  }

  const closeTransactionModal = () => {
    setShowTransactionModal(false)
    setSelectedTransactionId(null)
  }

  const closeBusinessOrderModal = () => {
    setShowBusinessOrderModal(false)
    setSelectedBusinessOrderId(null)
  }

  const closeUserModal = () => {
    setShowUserModal(false)
    setSelectedUser(null)
  }

  // Fetch today/yesterday/day-before sales comparison for each active
  // POS-type business — one server-side call (src/lib/sales-performance)
  // instead of 3 raw per-business fetches with client-side date math.
  useEffect(() => {
    if (!activeBusinesses.length || businessesLoading) return
    const posBizTypes = ['restaurant', 'grocery', 'clothing', 'hardware']
    const eligible = activeBusinesses.filter(b =>
      b.isActive &&
      posBizTypes.includes(b.businessType) &&
      (isSysAdmin || hasPermissionInBusiness('canEnterManualOrders', b.businessId) || hasPermissionInBusiness('canAccessFinancialData', b.businessId))
    )
    if (!eligible.length) return
    setLoadingTodayStats(true)

    const businessIds = eligible.map(b => b.businessId).join(',')
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone

    fetch(`/api/dashboard/sales-period-comparison?businessIds=${encodeURIComponent(businessIds)}&timezone=${encodeURIComponent(timezone)}`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(json => {
        const map: Record<string, any> = {}
        for (const row of json?.data || []) map[row.businessId] = row
        setSalesComparisons(map)
      })
      .catch(() => {})
      .finally(() => setLoadingTodayStats(false))
  }, [activeBusinesses, businessesLoading, isSysAdmin])

  // Auto-refresh stats every 60 seconds
  useEffect(() => {
    if (!session?.user) return

    const interval = setInterval(async () => {
      try {
        const response = await fetch('/api/dashboard/stats')
        if (response.ok) {
          const data = await response.json()
          setStats(data)
        }
      } catch (error) {
        console.error('Failed to refresh stats:', error)
      }

      // Also refresh revenue breakdown
      try {
        const response = await fetch('/api/dashboard/revenue-breakdown-detailed')
        if (response.ok) {
          const data = await response.json()
          setRevenueBreakdown(data)
        }
      } catch (error) {
        console.error('Failed to refresh revenue breakdown:', error)
      }
    }, 60000) // 60 seconds

    return () => clearInterval(interval)
  }, [session])

  // Check for URL parameters to auto-open modals
  useEffect(() => {
    const showRevenueBreakdownParam = searchParams.get('showRevenueBreakdown')
    const businessTypeFilterParam = searchParams.get('businessType')
    if (showRevenueBreakdownParam === 'true' && !showRevenueBreakdown) {
      if (businessTypeFilterParam) {
        setRevenueBreakdownFilter(businessTypeFilterParam)
      }
      setShowRevenueBreakdown(true)
      fetchRevenueBreakdown()
      // Clean up the URL parameters
      const newSearchParams = new URLSearchParams(searchParams)
      newSearchParams.delete('showRevenueBreakdown')
      newSearchParams.delete('businessType')
      const newUrl = newSearchParams.toString()
      router.replace(newUrl ? `?${newUrl}` : window.location.pathname)
    }
  }, [searchParams, showRevenueBreakdown, router])

  // Check if user is a driver (only has driver trip/maintenance permissions)
  const isDriver = currentUser &&
    hasUserPermission(currentUser, 'canLogDriverTrips') &&
    hasUserPermission(currentUser, 'canLogDriverMaintenance') &&
    !hasUserPermission(currentUser, 'canAccessPersonalFinance') &&
    !isSystemAdmin(currentUser)

  return (
    <ProtectedRoute>
      <MainLayout>
        <ContentLayout
          title={`🏠 Welcome back, ${session?.user?.name}!`}
          subtitle={isDriver
            ? "Your driver dashboard - log trips and maintenance for your authorized vehicles."
            : "Here's what's happening across your business operations today."
          }
          breadcrumb={[
            { label: 'Business Hub', href: '/dashboard' },
            { label: 'Home', isActive: true }
          ]}
        >

        {/* Workstation Agent (scale/printer) issues — offline or outdated on
            this machine. Placed immediately below the page title, not
            further down with the other alert widgets, since this is
            specifically about "is anything even working right now" and
            should be visible without scrolling. */}
        {/* MBM-389: after the upgrade, an admin creates the system administrator here */}
        <FirstSystemAdminNote isAdmin={isSystemAdmin(currentUser)} />

        <WorkstationAgentStatusWidget />

        {/* MBM-287: same Cash Position card row as the Cash Bucket page —
            Opening/Cash In/Set Aside/Expenses/Available/Closing, always in
            agreement since both pull from the same calculateCashPosition().
            Silently omitted for users without cash-bucket access (the fetch
            above just leaves cashPosition null on a 403) and for drivers,
            who have no use for it. */}
        {!isDriver && cashPosition && (
          <div className="mb-6">
            <CashPositionCards cashPosition={cashPosition} period={cashPositionPeriod} title="Cash Position — Today" />
          </div>
        )}

        {isDriver ? (
          // Driver-specific dashboard
          <>
            {/* Driver Quick Actions */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 mb-8">
              <Link href="/driver/trips" className="card p-6 hover:shadow-lg transition-shadow text-center">
                <div className="text-4xl mb-3">🚗</div>
                <h3 className="text-lg font-semibold text-primary mb-2">Log Trip</h3>
                <p className="text-sm text-secondary">Record a new trip for your assigned vehicle</p>
              </Link>

              <Link href="/driver/maintenance" className="card p-6 hover:shadow-lg transition-shadow text-center">
                <div className="text-4xl mb-3">🔧</div>
                <h3 className="text-lg font-semibold text-primary mb-2">Log Maintenance</h3>
                <p className="text-sm text-secondary">Report maintenance needs or completed services</p>
              </Link>

              <Link href="/driver" className="card p-6 hover:shadow-lg transition-shadow text-center">
                <div className="text-4xl mb-3">📋</div>
                <h3 className="text-lg font-semibold text-primary mb-2">Driver Portal</h3>
                <p className="text-sm text-secondary">Access your authorized vehicles and portal</p>
              </Link>
            </div>

            {/* Driver Info */}
            <div className="card p-6 mb-6">
              <h3 className="text-lg font-semibold text-primary mb-4">Driver Information</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-secondary mb-1">Driver Name</p>
                  <p className="font-medium text-primary">{session?.user?.name}</p>
                </div>
                <div>
                  <p className="text-sm text-secondary mb-1">Account Type</p>
                  <p className="font-medium text-primary">Driver Account</p>
                </div>
              </div>
            </div>

            {/* Team Chat Section */}
            <div className="card p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-primary">Team Chat</h3>
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('chat:open'))}
                  className="btn-primary"
                >
                  Open Chat
                </button>
              </div>
              <p className="text-secondary">
                Stay connected with your team. Report issues, ask questions, or coordinate with fleet managers.
              </p>
            </div>
          </>
        ) : (
          // Regular dashboard for non-drivers
          <>
            {/* Quick Action - Go to Current Business or Create First Business */}
            {!businessesLoading && (
              <>
                {activeBusinesses.length === 0 ? (
                  <div className="mb-6">
                    <Link
                      href="/business/manage"
                      className="inline-flex items-center gap-3 px-6 py-4 bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white font-semibold rounded-lg shadow-lg hover:shadow-xl transition-all duration-200 transform hover:scale-[1.02]"
                    >
                      <span className="text-2xl">✨</span>
                      <div className="text-left">
                        <div className="text-sm opacity-90">Get Started</div>
                        <div className="text-lg">Click here to create your first business</div>
                      </div>
                      <svg className="w-5 h-5 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </Link>
                  </div>
                ) : currentBusiness && (
                  <div className="mb-6">
                    <Link
                      href={(() => {
                        const primaryBusinessTypes = ['restaurant', 'grocery', 'clothing', 'hardware', 'construction', 'services']
                        const hasDedicatedPages = primaryBusinessTypes.includes(currentBusiness.businessType)
                        return hasDedicatedPages ? `/${currentBusiness.businessType}` : '/dashboard'
                      })()}
                      className="inline-flex items-center gap-3 px-6 py-4 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white font-semibold rounded-lg shadow-lg hover:shadow-xl transition-all duration-200 transform hover:scale-[1.02]"
                    >
                      <span className="text-2xl">🏢</span>
                      <div className="text-left">
                        <div className="text-sm opacity-90">Go to Business</div>
                        <div className="text-lg">{currentBusiness.businessName}</div>
                      </div>
                      <svg className="w-5 h-5 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </Link>
                  </div>
                )}
              </>
            )}

            {/* Quick Stats */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 sm:gap-6">
          {/* Umbrella "All" totals card */}
          {hasPermission('canAccessFinancialData') && revenueBreakdown && (
            <div className="card overflow-hidden">
              <div className="p-4 sm:p-5">
                <div className="flex items-center">
                  <div className="p-2 bg-purple-100 dark:bg-purple-900/30 rounded-lg shrink-0">
                    <span className="text-2xl">🏢</span>
                  </div>
                  <div className="ml-3 flex-1 min-w-0">
                    <p className="text-xs font-semibold text-secondary uppercase tracking-wide">All</p>
                    <p
                      className="text-[10px] text-secondary mt-1 flex items-center gap-0.5 cursor-help"
                      title="Revenue retained across all payment methods (cash, card, EcoCash) — not physical cash. See Cash Box below for cash on hand."
                    >
                      💰 Sales Balance
                    </p>
                    <p className={`text-lg font-bold leading-tight truncate ${salesBalanceClass(revenueBreakdown.summary.totalAccountBalance)}`}>
                      {formatSalesBalance(revenueBreakdown.summary.totalAccountBalance)}
                    </p>
                    <p className="text-[11px] text-secondary mt-0.5">
                      Sales: ${(revenueBreakdown.summary.totalRevenue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                    {(revenueBreakdown.summary.totalEcocashRevenue ?? 0) > 0 && (
                      <div className="pl-1 space-y-0">
                        <div className="flex items-center justify-between text-[10px] text-secondary">
                          <span>💵</span>
                          <span>${(revenueBreakdown.summary.totalCashRevenue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-secondary">
                          <span>📱</span>
                          <span className="text-teal-600 dark:text-teal-400">${(revenueBreakdown.summary.totalEcocashRevenue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <div className="bg-gray-50 dark:bg-gray-800/60 border-t border-gray-100 dark:border-gray-700 px-4 py-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-secondary flex items-center gap-1" title="Cash and EcoCash on hand, not yet earmarked for any purpose">🪣 Cash Box (Free)</span>
                  <span className={`font-semibold ${(revenueBreakdown.summary.totalCashBoxBalance ?? 0) > 0 ? 'text-blue-600 dark:text-blue-400' : 'text-secondary'}`}>
                    ${Math.max(0, revenueBreakdown.summary.totalCashBoxBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
                {(revenueBreakdown.summary.totalEarmarked ?? 0) > 0 && (
                  <Link
                    href={`/reports/earmarked-breakdown?returnTo=${encodeURIComponent('/dashboard')}`}
                    className="flex items-center justify-between text-xs hover:underline"
                  >
                    <span className="text-secondary flex items-center gap-1" title="Cash still in the box but reserved for allocation or payroll funding, not yet disbursed">🔒 Earmarked</span>
                    <span className="font-semibold text-amber-600 dark:text-amber-400">
                      ${(revenueBreakdown.summary.totalEarmarked ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </Link>
                )}
                {(revenueBreakdown.summary.totalExpenseAccountBalance ?? 0) > 0 && (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-secondary flex items-center gap-1">🏦 Expense Account</span>
                    <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                      ${(revenueBreakdown.summary.totalExpenseAccountBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                )}
                {(revenueBreakdown.summary.totalEcocashBalance ?? 0) > 0 && (
                  <div className="pl-3 space-y-0.5">
                    <div className="flex items-center justify-between text-xs text-secondary">
                      <span>💵 Cash</span>
                      <span>${Math.max(0, revenueBreakdown.summary.totalCashBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs text-secondary">
                      <span>📱 EcoCash</span>
                      <span className="text-teal-600 dark:text-teal-400">${(revenueBreakdown.summary.totalEcocashBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                  </div>
                )}
                {(revenueBreakdown.summary.totalInventoryValue ?? 0) > 0 && (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-secondary flex items-center gap-1">📦 Inventory</span>
                    <span className="font-semibold text-purple-600 dark:text-purple-400">
                      ${(revenueBreakdown.summary.totalInventoryValue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </span>
                  </div>
                )}
                {revenueBreakdown.summary.hasRentConfig && (() => {
                  const allRentPct = (revenueBreakdown.summary.totalMonthlyRent ?? 0) > 0
                    ? Math.min(100, Math.round(((revenueBreakdown.summary.totalRentContributed ?? 0) / (revenueBreakdown.summary.totalMonthlyRent ?? 1)) * 100))
                    : 0
                  const allRentColor = allRentPct >= 100 ? 'text-emerald-600 dark:text-emerald-400' : allRentPct >= 75 ? 'text-amber-500 dark:text-amber-400' : 'text-red-500 dark:text-red-400'
                  const allRentBarColor = allRentPct >= 100 ? 'bg-emerald-500' : allRentPct >= 75 ? 'bg-amber-400' : 'bg-red-500'
                  return (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-secondary flex items-center gap-1">🏠 Rent</span>
                        <span className={`font-semibold ${allRentColor}`}>
                          ${(revenueBreakdown.summary.totalRentContributed ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          <span className="text-secondary font-normal"> / ${(revenueBreakdown.summary.totalMonthlyRent ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </span>
                      </div>
                      <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-1">
                        <div className={`${allRentBarColor} h-1 rounded-full transition-all`} style={{ width: `${allRentPct}%` }} />
                      </div>
                    </div>
                  )
                })()}
                {dailySummary?.all && (
                  <DailySummaryDetail
                    today={dailySummary.all.today}
                    yesterday={dailySummary.all.yesterday}
                    businessIds={dailySummary.all.businessIds}
                  />
                )}
              </div>
            </div>
          )}

          {/* Business Type Revenue Cards - only for roles with financial data access */}
          {hasPermission('canAccessFinancialData') && revenueBreakdown ? Object.entries(revenueBreakdown.byType).sort(([a], [b]) => a.localeCompare(b)).map(([businessType, typeData]: [string, any]) => {
              const rentPct = typeData.totalMonthlyRent > 0
                ? Math.min(100, Math.round((typeData.totalRentContributed / typeData.totalMonthlyRent) * 100))
                : 0
              const rentColor = rentPct >= 100 ? 'text-emerald-600 dark:text-emerald-400' : rentPct >= 75 ? 'text-amber-500 dark:text-amber-400' : 'text-red-500 dark:text-red-400'
              const rentBarColor = rentPct >= 100 ? 'bg-emerald-500' : rentPct >= 75 ? 'bg-amber-400' : 'bg-red-500'
              return (
                <div
                  key={businessType}
                  className="card overflow-hidden cursor-pointer hover:shadow-lg transition-shadow"
                  onClick={() => {
                    setRevenueBreakdownFilter(businessType)
                    setShowRevenueBreakdown(true)
                    fetchRevenueBreakdown()
                  }}
                >
                  {/* Main section */}
                  <div className="p-4 sm:p-5">
                    <div className="flex items-center">
                      <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg shrink-0">
                        <span className="text-2xl">
                          {businessType === 'restaurant' ? '🍽️' :
                           businessType === 'grocery' ? '🛒' :
                           businessType === 'clothing' ? '👕' :
                           businessType === 'hardware' ? '🔧' :
                           '🏪'}
                        </span>
                      </div>
                      <div className="ml-3 flex-1 min-w-0">
                        <p className="text-xs font-semibold text-secondary uppercase tracking-wide capitalize">{businessType}</p>
                        <p
                          className="text-[10px] text-secondary mt-1 flex items-center gap-0.5 cursor-help"
                          title="Revenue retained across all payment methods (cash, card, EcoCash) — not physical cash. See Cash Box below for cash on hand."
                        >
                          💰 Sales Balance
                        </p>
                        <p className={`text-lg font-bold leading-tight truncate ${salesBalanceClass(typeData.totalAccountBalance)}`}>
                          {formatSalesBalance(typeData.totalAccountBalance)}
                        </p>
                        <p className="text-[11px] text-secondary mt-0.5">
                          Sales: ${typeData.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </p>
                        {(typeData.totalEcocashRevenue ?? 0) > 0 && (
                          <div className="pl-1 space-y-0">
                            <div className="flex items-center justify-between text-[10px] text-secondary">
                              <span>💵</span>
                              <span>${(typeData.totalCashRevenue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                            <div className="flex items-center justify-between text-[10px] text-secondary">
                              <span>📱</span>
                              <span className="text-teal-600 dark:text-teal-400">${(typeData.totalEcocashRevenue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Footer strip — cash box + rent */}
                  <div className="bg-gray-50 dark:bg-gray-800/60 border-t border-gray-100 dark:border-gray-700 px-4 py-2.5 space-y-1.5">
                    {/* Cash Box */}
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-secondary flex items-center gap-1" title="Cash and EcoCash on hand, not yet earmarked for any purpose">🪣 Cash Box (Free)</span>
                      <span className={`font-semibold ${typeData.totalCashBoxBalance > 0 ? 'text-blue-600 dark:text-blue-400' : 'text-secondary'}`}>
                        ${Math.max(0, typeData.totalCashBoxBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    {(typeData.totalEarmarked ?? 0) > 0 && (
                      <Link
                        href={`/reports/earmarked-breakdown?businessType=${encodeURIComponent(businessType)}&returnTo=${encodeURIComponent('/dashboard')}`}
                        className="flex items-center justify-between text-xs hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-secondary flex items-center gap-1" title="Cash still in the box but reserved for allocation or payroll funding, not yet disbursed">🔒 Earmarked</span>
                        <span className="font-semibold text-amber-600 dark:text-amber-400">
                          ${(typeData.totalEarmarked ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </Link>
                    )}
                    {(typeData.totalExpenseAccountBalance ?? 0) > 0 && (
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-secondary flex items-center gap-1">🏦 Expense Account</span>
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          ${(typeData.totalExpenseAccountBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    )}
                    {(typeData.totalEcocashBalance ?? 0) > 0 && (
                      <div className="pl-3 space-y-0.5">
                        <div className="flex items-center justify-between text-xs text-secondary">
                          <span>💵 Cash</span>
                          <span>${Math.max(0, typeData.totalCashBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                        <div className="flex items-center justify-between text-xs text-secondary">
                          <span>📱 EcoCash</span>
                          <span className="text-teal-600 dark:text-teal-400">${(typeData.totalEcocashBalance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                      </div>
                    )}

                    {/* Inventory value */}
                    {(typeData.totalInventoryValue ?? 0) > 0 && (
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-secondary flex items-center gap-1">📦 Inventory</span>
                        <span className="font-semibold text-purple-600 dark:text-purple-400">
                          ${(typeData.totalInventoryValue ?? 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                        </span>
                      </div>
                    )}
                    {/* Rent — only shown when configured */}
                    {typeData.hasRentConfig && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-secondary flex items-center gap-1">🏠 Rent</span>
                          <span className={`font-semibold ${rentColor}`}>
                            ${typeData.totalRentContributed.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            <span className="text-secondary font-normal"> / ${typeData.totalMonthlyRent.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </span>
                        </div>
                        <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-1">
                          <div className={`${rentBarColor} h-1 rounded-full transition-all`} style={{ width: `${rentPct}%` }} />
                        </div>
                      </div>
                    )}
                    {dailySummary?.byType?.[businessType] && (
                      <DailySummaryDetail
                        today={dailySummary.byType[businessType].today}
                        yesterday={dailySummary.byType[businessType].yesterday}
                        businessIds={dailySummary.byType[businessType].businessIds}
                      />
                    )}
                  </div>
                </div>
              )
            }) : hasPermission('canAccessFinancialData') ? (
            // Loading state for revenue cards
            <>
              {['clothing', 'grocery', 'restaurant', 'hardware'].map((businessType) => (
                <div key={businessType} className="card p-4 sm:p-6">
                  <div className="flex items-center">
                    <div className="p-2 bg-blue-100 rounded-lg">
                      <span className="text-2xl">
                        {businessType === 'restaurant' ? '🍽️' :
                         businessType === 'grocery' ? '🛒' :
                         businessType === 'clothing' ? '👕' :
                         businessType === 'hardware' ? '🔧' :
                         '🏪'}
                      </span>
                    </div>
                    <div className="ml-4 flex-1">
                      <p className="text-sm font-medium text-secondary capitalize">{businessType}</p>
                      <p className="text-2xl font-bold text-primary">...</p>
                    </div>
                  </div>
                </div>
              ))}
            </>
          ) : null}

          <div
            onClick={() => {
              setShowActiveProjects(true)
              fetchActiveProjects(projectsFilter)
            }}
            className="card p-4 sm:p-6 cursor-pointer hover:shadow-lg transition-shadow"
          >
            <div className="flex items-center">
              <div className="p-2 bg-green-100 rounded-lg">
                <span className="text-2xl">✅</span>
              </div>
              <div className="ml-4">
                <p className="text-sm font-medium text-secondary">Active Projects</p>
                <p className="text-2xl font-bold text-primary">
                  {statsLoading ? '...' : stats.activeProjects}
                </p>
              </div>
            </div>
            {stats.activeProjects > 0 && (
              <div className="mt-2 text-xs text-green-600">
                Click to view details
              </div>
            )}
          </div>
          
          <div
            className="card p-4 sm:p-6 cursor-pointer hover:shadow-lg transition-shadow"
            onClick={() => router.push('/admin/pending-actions')}
          >
            <div className="flex items-center">
              <div className="p-2 bg-yellow-100 rounded-lg">
                <span className="text-2xl">⏰</span>
              </div>
              <div className="ml-4">
                <p className="text-sm font-medium text-secondary">Pending Tasks</p>
                <p className="text-2xl font-bold text-primary">
                  {pendingActionsCount}
                </p>
              </div>
            </div>
            {pendingActionsCount > 0 && (
              <div className="mt-2 text-xs text-yellow-600">
                Click to view details
              </div>
            )}
          </div>

          <div
            className="card p-4 sm:p-6 cursor-pointer hover:shadow-lg transition-shadow"
            onClick={() => {
              setShowTeamBreakdown(true)
              fetchTeamBreakdown()
            }}
          >
            <div className="flex items-center">
              <div className="p-2 bg-purple-100 rounded-lg">
                <span className="text-2xl">👥</span>
              </div>
              <div className="ml-4">
                <p className="text-sm font-medium text-secondary">Team Members</p>
                <p className="text-2xl font-bold text-primary">
                  {statsLoading ? '...' : stats.teamMembers}
                </p>
              </div>
            </div>
            {stats.teamMembers > 0 && (
              <div className="mt-2 text-xs text-purple-600">
                Click to view breakdown
              </div>
            )}
          </div>
        </div>

        {/* Today's Performance — per business */}
        {!businessesLoading && activeBusinesses.some(b =>
          b.isActive && ['restaurant','grocery','clothing','hardware'].includes(b.businessType) &&
          (isSysAdmin || hasPermissionInBusiness('canEnterManualOrders', b.businessId) || hasPermissionInBusiness('canAccessFinancialData', b.businessId))
        ) && (
          <div className="mt-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold text-primary flex items-center gap-2">
                <span>📅</span> Today&apos;s Performance
              </h2>
              {loadingTodayStats && <span className="text-xs text-secondary animate-pulse">Refreshing...</span>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {activeBusinesses
                .filter(b =>
                  b.isActive &&
                  ['restaurant','grocery','clothing','hardware'].includes(b.businessType) &&
                  (isSysAdmin || hasPermissionInBusiness('canEnterManualOrders', b.businessId) || hasPermissionInBusiness('canAccessFinancialData', b.businessId))
                )
                .map(b => {
                  const icon = b.businessType === 'restaurant' ? '🍽️' : b.businessType === 'grocery' ? '🛒' : b.businessType === 'clothing' ? '👕' : '🔧'
                  const href = `/${b.businessType}`
                  const comparison = salesComparisons[b.businessId]
                  const canFinancial = isSysAdmin || hasPermissionInBusiness('canAccessFinancialData', b.businessId)
                  const isActive = currentBusiness?.businessId === b.businessId
                  const fmt = (n: number) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
                  // All figures and % deltas below are computed server-side
                  // (src/lib/sales-performance/calculate-sales-period-comparison.ts)
                  const todaySales = comparison?.today.totalAmount ?? 0
                  const ystSales = comparison?.yesterday.totalAmount ?? 0
                  const dayBeforeSales = comparison?.dayBeforeYesterday.totalAmount ?? 0
                  const todayItems = comparison?.today.totalItemsSold ?? 0
                  const ystItems = comparison?.yesterday.totalItemsSold ?? 0
                  const dayBeforeItems = comparison?.dayBeforeYesterday.totalItemsSold ?? 0
                  const todayVsYst = comparison?.todaySalesDeltaPct ?? null
                  const ystVsDayBefore = comparison?.yesterdaySalesDeltaPct ?? null
                  const todayItemsVsYst = comparison?.todayItemsDeltaPct ?? null
                  const ystItemsVsDayBefore = comparison?.yesterdayItemsDeltaPct ?? null
                  const DeltaBadge = ({ pct }: { pct: number | null }) => {
                    if (pct === null) return null
                    const up = pct >= 0
                    return (
                      <span className={`text-[10px] font-semibold px-1 py-0.5 rounded ${up ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400' : 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400'}`}>
                        {up ? '▲' : '▼'} {Math.abs(pct).toFixed(0)}%
                      </span>
                    )
                  }
                  return (
                    // Not a plain <Link> — the target page reads whichever business is
                    // currently active from context, so navigating there without first
                    // switching to *this* card's business showed the currently-active
                    // business's data under a mismatched breadcrumb for the one just
                    // clicked. Switch first, then navigate, mirroring how the header's
                    // business switcher and mobile sidebar already do this.
                    <div
                      key={b.businessId}
                      role="link"
                      tabIndex={0}
                      onClick={async () => { await switchBusiness(b.businessId); router.push(href) }}
                      onKeyDown={async (e) => { if (e.key === 'Enter') { await switchBusiness(b.businessId); router.push(href) } }}
                      className={`card p-4 hover:shadow-lg transition-all cursor-pointer ${
                        isActive ? 'ring-2 ring-blue-500 dark:ring-blue-400' : ''
                      }`}>
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <span className="text-2xl">{icon}</span>
                            <div>
                              <p className="font-semibold text-primary text-sm leading-tight">{b.businessName}</p>
                              <p className="text-xs text-secondary capitalize">{b.businessType}</p>
                            </div>
                          </div>
                          {isActive && (
                            <span className="text-xs bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded-full">Active</span>
                          )}
                        </div>
                        {loadingTodayStats ? (
                          <div className="space-y-1.5 mt-2">
                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded animate-pulse w-24" />
                            {canFinancial && <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded animate-pulse w-16" />}
                          </div>
                        ) : (
                          <div className="mt-2 space-y-1">
                            {/* Today orders + items sold */}
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-xs text-secondary shrink-0">Today orders</span>
                              <div className="flex items-center gap-1.5">
                                {todayItems > 0 && (
                                  <div className="flex items-center gap-0.5">
                                    <DeltaBadge pct={todayItemsVsYst} />
                                    <span className="text-xs text-gray-500 dark:text-gray-400">{todayItems} items</span>
                                  </div>
                                )}
                                <span className="text-sm font-bold text-blue-600 dark:text-blue-400">{comparison?.today.totalOrders ?? 0}</span>
                              </div>
                            </div>
                            {canFinancial && (
                              <>
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-xs text-secondary shrink-0">Today sales</span>
                                  <div className="flex items-center gap-1">
                                    <DeltaBadge pct={todayVsYst} />
                                    <span className="text-sm font-bold text-green-600 dark:text-green-400">{fmt(todaySales)}</span>
                                  </div>
                                </div>
                                {/* Yesterday */}
                                <div className="flex items-center justify-between gap-1 border-t border-gray-100 dark:border-gray-700/50 pt-1">
                                  <span className="text-xs text-secondary shrink-0">Yesterday</span>
                                  <div className="flex items-center gap-1">
                                    {ystItems > 0 && (
                                      <div className="flex items-center gap-0.5">
                                        <DeltaBadge pct={ystItemsVsDayBefore} />
                                        <span className="text-[10px] text-gray-400 dark:text-gray-500">{ystItems} items</span>
                                      </div>
                                    )}
                                    <DeltaBadge pct={ystVsDayBefore} />
                                    <span className="text-xs text-gray-500 dark:text-gray-400">{fmt(ystSales)}</span>
                                  </div>
                                </div>
                                {/* Day before yesterday */}
                                {(dayBeforeSales > 0 || dayBeforeItems > 0) && (
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="text-xs text-secondary shrink-0">2 days ago</span>
                                    <div className="flex items-center gap-1">
                                      {dayBeforeItems > 0 && <span className="text-[10px] text-gray-400 dark:text-gray-500">{dayBeforeItems} items</span>}
                                      <span className="text-xs text-gray-400 dark:text-gray-500">{fmt(dayBeforeSales)}</span>
                                    </div>
                                  </div>
                                )}
                                {(comparison?.todayPendingOrders ?? 0) > 0 && (
                                  <div className="flex items-center justify-between border-t border-gray-100 dark:border-gray-700/50 pt-1">
                                    <span className="text-xs text-secondary">Pending</span>
                                    <span className="text-xs text-orange-600 dark:text-orange-400">
                                      {comparison!.todayPendingOrders} · {fmt(comparison!.todayPendingRevenue)}
                                    </span>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                  )
                })
              }
            </div>
          </div>
        )}

        {/* Pending Actions Widget — self-hides when nothing to action */}
        <LoanPendingActionsWidget />

        {/* Expense Account Low Balance Alerts - only for roles with financial data access */}
        {hasPermission('canAccessFinancialData') && (
          <div className="mt-6">
            <LowBalanceAlert />
          </div>
        )}

        {/* MBM-403: money still owed between this business's own accounts (hides when none) */}
        {businessId && hasPermission('canAccessFinancialData') && (
          <div className="mt-4">
            <InternalLoansCard businessId={businessId} />
          </div>
        )}

        {/* Salesperson EOD Status Card — shown for salespersons when feature is enabled */}
        {businessId && currentBusiness?.role === 'salesperson' && currentBusiness?.requireSalespersonEod && (
          <SalespersonEodStatusCard businessId={businessId} />
        )}

        {/* Manager EOD Status Widget — shown for canCloseBooks users when feature is enabled */}
        {businessId && (hasPermission('canCloseBooks') || isSysAdmin) && currentBusiness?.requireSalespersonEod && currentBusiness?.role !== 'salesperson' && (
          <div className="mt-4">
            <ManagerEodStatusWidget businessId={businessId} deadlineTime={currentBusiness?.eodDeadlineTime} />
          </div>
        )}

        {/* Layby Alerts Widget */}
        <div className="mt-6">
          <LaybyAlertsWidget businessId={businessId} />
        </div>

        {/* Expiry Alerts Widget — shown when user can view stock alerts or manage expiry actions */}
        {(hasPermission('canViewStockAlerts') || hasPermission('canManageExpiryActions')) && (
          <ExpiryAlertsWidget businessId={businessId} />
        )}

        {/* R710 WiFi Portal Alerts */}
        <div className="mt-6">
          <R710AlertsWidget />
        </div>

        {/* Business Balance & Loans Section - only for roles with financial data access */}
        {businessId && hasPermission('canAccessFinancialData') && (
          <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <BusinessBalanceDisplay
              businessId={businessId}
              businessName={currentBusiness?.businessName || 'Current Business'}
              showRefreshButton={true}
              variant="full"
              isAdmin={isSysAdmin}
            />
            <LoanBreakdownCard businessId={businessId} />
          </div>
        )}

        {/* Business Loan Repayments - only for roles with financial data access */}
        {hasPermission('canAccessFinancialData') && (
          <div className="mt-6">
            <BusinessLoansWidget />
          </div>
        )}

        {/* EOD Auto-Deposit Account Balances */}
        {hasPermission('canAccessFinancialData') && (
          <div className="mt-6">
            <EodAccountsWidget />
          </div>
        )}

        {/* Main Content Grid */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 lg:gap-8 mt-6">
          <div className="card overflow-hidden">
            <button
              onClick={() => setActivityExpanded(v => !v)}
              className="w-full flex flex-wrap items-center justify-between gap-2 p-4 sm:p-6 text-left hover:bg-gray-50 dark:hover:bg-gray-700/30 transition-colors"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-lg font-semibold text-primary">Recent Activity</span>
                <span className="text-sm text-gray-500">{activityScopeLabel}</span>
                {activityFilterScope === 'business' && !activityFilterBusinessId ? (
                  <span className="text-sm text-gray-400 italic">Select a business to see its figures</span>
                ) : activityFinancialSummary && hasPermission('canAccessFinancialData') && (() => {
                  const selectedBiz = activityFilterScope === 'business' && activityFilterBusinessId
                    ? availableBusinesses.find(b => b.id === activityFilterBusinessId)
                    : null
                  const openSalesModal = selectedBiz
                    ? (e: React.MouseEvent) => {
                        e.stopPropagation()
                        setBizSalesModalData({ businessId: selectedBiz.id, businessName: selectedBiz.name, businessType: selectedBiz.type })
                        setShowBizSalesModal(true)
                      }
                    : undefined
                  return (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                      {openSalesModal ? (
                        <button onClick={openSalesModal} className="hover:underline underline-offset-2">
                          Revenue: <span className="text-green-600 dark:text-green-400 font-medium">${activityFinancialSummary.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </button>
                      ) : (
                        <span>Revenue: <span className="text-green-600 dark:text-green-400 font-medium">${activityFinancialSummary.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></span>
                      )}
                      <span className="hidden sm:inline text-gray-300 dark:text-gray-600">|</span>
                      {openSalesModal ? (
                        <button onClick={openSalesModal} className="hover:underline underline-offset-2">
                          Expenses: <span className="text-red-600 dark:text-red-400 font-medium">${activityFinancialSummary.totalExpenses.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </button>
                      ) : (
                        <span>Expenses: <span className="text-red-600 dark:text-red-400 font-medium">${activityFinancialSummary.totalExpenses.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></span>
                      )}
                      <span className="hidden sm:inline text-gray-300 dark:text-gray-600">|</span>
                      <span>Net: <span className={`font-medium ${activityFinancialSummary.netAmount >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>${activityFinancialSummary.netAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></span>
                    </div>
                  )
                })()}
              </div>
              <svg className={`w-4 h-4 text-gray-400 transition-transform flex-shrink-0 ${activityExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {activityExpanded && (
            <div className="p-4 sm:p-6 pt-0">

            {/* Search Input */}
            {recentActivity.length > 0 && (
              <div className="mb-4">
                <div className="relative">
                  <input
                    type="text"
                    placeholder="Search activity..."
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                    value={activitySearchTerm}
                    onChange={(e) => setActivitySearchTerm(e.target.value)}
                  />
                  <div className="absolute inset-y-0 right-0 pr-3 flex items-center">
                    <span className="text-gray-400 text-sm">🔍</span>
                  </div>
                </div>
              </div>
            )}

            {/* Filter Controls */}
            <div className="mb-4 p-3 sm:p-4 card space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <span className="text-lg">🔽</span>
                  <span className="text-sm font-medium text-secondary">Filter Activities</span>
                </div>
                <div className="flex items-center space-x-2">
                  <button
                    onClick={resetActivityFilters}
                    className="px-2 py-1 text-xs text-gray-600 hover:text-blue-600 hover:bg-blue-50 rounded-md transition-colors duration-200 border border-gray-200 hover:border-blue-300"
                    title="Reset filters to default"
                  >
                    Reset
                  </button>
                  <span className="text-xs text-secondary">Auto-updates</span>
                </div>
              </div>

              {/* Main Filter Scope */}
              <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-3">
                <label className="text-sm font-medium text-primary flex-shrink-0">View:</label>
                <select
                  value={activityFilterScope}
                  onChange={(e) => {
                    const newScope = e.target.value
                    setActivityFilterScope(newScope)
                    if (newScope !== 'user') {
                      setActivityFilterUserId('')
                    }
                    if (newScope !== 'business') {
                      setActivityFilterBusinessId('')
                    }
                  }}
                  className="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                >
                  <option value="my">My Activities</option>
                  {session?.user?.role === 'admin' && <option value="all">All Activities</option>}
                  {session?.user?.role === 'admin' && <option value="user">By User</option>}
                  <option value="business">By Business</option>
                </select>
              </div>

              {/* User Selector (when scope is 'user') */}
              {activityFilterScope === 'user' && session?.user?.role === 'admin' && (
                <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-3">
                  <label className="text-sm font-medium text-primary flex-shrink-0">User:</label>
                  <select
                    value={activityFilterUserId}
                    onChange={(e) => setActivityFilterUserId(e.target.value)}
                    className="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  >
                    <option value="">Select a user...</option>
                    {availableUsers.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.name} ({user.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Business Selector (when scope is 'business') */}
              {activityFilterScope === 'business' && (
                <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-3">
                  <label className="text-sm font-medium text-primary flex-shrink-0">Business:</label>
                  <select
                    value={activityFilterBusinessId}
                    onChange={(e) => setActivityFilterBusinessId(e.target.value)}
                    className="flex-1 min-w-0 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  >
                    <option value="">Select a business...</option>
                    {availableBusinesses.map((business) => (
                      <option key={business.id} value={business.id}>
                        {business.name} ({business.type})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Filter Status Indicator */}
              {(activityFilterScope !== 'my' || (activityFilterScope === 'user' && activityFilterUserId) || (activityFilterScope === 'business' && activityFilterBusinessId)) && (
                <div className="pt-2 border-t border-gray-100">
                  <div className="text-xs text-blue-600 flex items-center space-x-1">
                    <span>📊</span>
                    <span>
                      {activityFilterScope === 'all' ? 'Showing all system activities' :
                       activityFilterScope === 'user' && activityFilterUserId ? 'Showing activities for selected user' :
                       activityFilterScope === 'business' && activityFilterBusinessId ? 'Showing activities for selected business' :
                       'Custom filter active'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-4">
              {activityLoading ? (
                <div className="text-center py-8">
                  <div className="text-4xl mb-4">⏳</div>
                  <p className="text-sm text-gray-500">Loading recent activity...</p>
                </div>
              ) : recentActivity.length === 0 ? (
                <div className="flex items-center space-x-3 py-3 border-b border-gray-100 last:border-b-0">
                  <div className="w-8 h-8 bg-gray-100 rounded-full flex items-center justify-center">
                    <span className="text-sm">🎯</span>
                  </div>
                  <div className="flex-1">
                    <p className="text-sm font-medium text-primary">System initialized</p>
                    <p className="text-xs text-gray-500">Welcome to your new business management platform</p>
                  </div>
                  <span className="text-xs text-gray-400">Today</span>
                </div>
              ) : (
                (() => {
                  // Filter activities based on search term
                  const filteredActivities = recentActivity.filter(activity =>
                    activitySearchTerm === '' ||
                    activity.title.toLowerCase().includes(activitySearchTerm.toLowerCase()) ||
                    activity.description.toLowerCase().includes(activitySearchTerm.toLowerCase()) ||
                    activity.module.toLowerCase().includes(activitySearchTerm.toLowerCase()) ||
                    activity.status.toLowerCase().includes(activitySearchTerm.toLowerCase())
                  )

                  const displayActivities = filteredActivities.slice(0, activityDisplayLimit)

                  if (filteredActivities.length === 0 && activitySearchTerm !== '') {
                    return (
                      <div className="text-center py-8">
                        <div className="text-4xl mb-4">🔍</div>
                        <p className="text-sm text-gray-500">No activities found matching "{activitySearchTerm}"</p>
                        <button
                          onClick={() => setActivitySearchTerm('')}
                          className="text-xs text-blue-600 hover:text-blue-700 mt-2"
                        >
                          Clear search
                        </button>
                      </div>
                    )
                  }

                  return displayActivities.map((activity) => {
                    // Check if this activity has modal support
                    const hasModalSupport = ['expense', 'income', 'order', 'project', 'transaction', 'business_order'].includes(activity.type)
                    const isClickable = hasModalSupport || !!activity.link

                    return (
                      <div
                        key={activity.id}
                        onClick={() => isClickable ? handleActivityClick(activity) : undefined}
                        className={`flex items-center space-x-3 py-3 border-b border-gray-100 dark:border-gray-700 last:border-b-0 ${
                          isClickable ? 'hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer transition-colors rounded-md px-2 -mx-2' : ''
                        }`}
                      >
                        <div className="w-8 h-8 bg-gray-100 rounded-full flex items-center justify-center flex-shrink-0">
                          <span className="text-sm">{activity.icon}</span>
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className={`text-sm font-medium text-primary truncate ${isClickable ? 'group-hover:text-blue-600' : ''}`}>
                            {activity.title}
                          </p>
                          {activity.type === 'stock_addition' ? (() => {
                            const match = activity.description.match(/^(\d+)\s+units?\s+of\s+(.+?)\s+received$/i)
                            if (match) {
                              return (
                                <>
                                  <p className="text-xs truncate">
                                    <span className="font-semibold text-teal-600 dark:text-teal-400">{match[1]} units</span>
                                    <span className="text-gray-500"> of </span>
                                    <span className="font-medium text-indigo-600 dark:text-indigo-400">{match[2]}</span>
                                    <span className="text-gray-500"> received</span>
                                  </p>
                                  {activity.sku && (
                                    <p className="text-xs font-mono text-amber-600 dark:text-amber-400 truncate">{activity.sku}</p>
                                  )}
                                </>
                              )
                            }
                            return <p className="text-xs text-gray-500 truncate">{activity.description}</p>
                          })() : (() => {
                            // Highlight dollar amounts in description (e.g. "COMPLETED order from HXI Fashions - $17.00")
                            const parts: string[] = activity.description.split(/(\$[\d,]+\.?\d*)/)
                            const amountColorClass = (() => {
                              const palette = [
                                'text-indigo-600 dark:text-indigo-400',
                                'text-emerald-600 dark:text-emerald-400',
                                'text-amber-600 dark:text-amber-400',
                                'text-orange-600 dark:text-orange-400',
                                'text-cyan-600 dark:text-cyan-400',
                                'text-violet-600 dark:text-violet-400',
                              ]
                              const businessKey = activity.businessInfo?.businessId || activity.businessInfo?.businessName || activity.module || ''
                              let hash = 0
                              for (let index = 0; index < businessKey.length; index++) {
                                hash = businessKey.charCodeAt(index) + ((hash << 5) - hash)
                              }
                              return palette[Math.abs(hash) % palette.length]
                            })()
                            const highlightedDescription: Array<string | JSX.Element> = parts.map((part, index) =>
                              /^\$[\d,]+\.?\d*$/.test(part)
                                ? <span key={index} className={`font-mono font-semibold ${amountColorClass}`}>{part}</span>
                                : part
                            )
                            return (
                              <p className="text-xs text-gray-500 truncate">
                                {highlightedDescription}
                              </p>
                            )
                          })()}
                          <p className="text-xs text-blue-600 capitalize">{activity.module}</p>
                        </div>
                        <div className="text-right flex-shrink-0">
                          <span className="text-xs text-gray-400">
                            {new Date(activity.createdAt).toLocaleDateString()}
                          </span>
                          <div className="text-xs">
                            <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                              activity.status === 'completed' ? 'bg-green-100 text-green-800' :
                              activity.status === 'pending' ? 'bg-yellow-100 text-yellow-800' :
                              activity.status === 'active' ? 'bg-blue-100 text-blue-800' :
                              'bg-gray-100 text-gray-800'
                            }`}>
                              {activity.status}
                            </span>
                          </div>
                          {isClickable && (
                            <div className="text-xs text-gray-400 mt-1">
                              {hasModalSupport ? 'Click to view details →' : 'Click to view →'}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })
                })()
              )}

              {(() => {
                const filteredActivities = recentActivity.filter(activity =>
                  activitySearchTerm === '' ||
                  activity.title.toLowerCase().includes(activitySearchTerm.toLowerCase()) ||
                  activity.description.toLowerCase().includes(activitySearchTerm.toLowerCase()) ||
                  activity.module.toLowerCase().includes(activitySearchTerm.toLowerCase()) ||
                  activity.status.toLowerCase().includes(activitySearchTerm.toLowerCase())
                )

                if (filteredActivities.length > activityDisplayLimit || (activitySearchTerm && filteredActivities.length > 0)) {
                  return (
                    <div className="text-center pt-4 border-t border-gray-100">
                      {activitySearchTerm ? (
                        <div className="text-sm text-gray-600">
                          Showing {Math.min(activityDisplayLimit, filteredActivities.length)} of {filteredActivities.length} matching activities
                          {filteredActivities.length > activityDisplayLimit && (
                            <div className="mt-2">
                              <button
                                onClick={() => setActivityDisplayLimit(prev => prev + 10)}
                                className="text-sm text-blue-600 hover:text-blue-700 font-medium"
                              >
                                Load 10 more activities →
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <button
                          onClick={() => setActivityDisplayLimit(prev => prev + 10)}
                          className="text-sm text-blue-600 hover:text-blue-700 font-medium"
                        >
                          Load 10 more activities →
                        </button>
                      )}
                    </div>
                  )
                }
                return null
              })()}
            </div>
            </div>
            )}
          </div>
          
          <div className="card p-4 sm:p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-primary">Quick Actions</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Link href="/projects/new" className="p-4 border-2 border-dashed border-gray-200 dark:border-gray-600 rounded-lg hover:border-blue-300 dark:hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors text-center">
                <div className="text-2xl mb-2">🏗️</div>
                <p className="text-sm font-medium text-primary">New Project</p>
              </Link>
              <Link href="/personal/new" className="p-4 border-2 border-dashed border-gray-200 dark:border-gray-600 rounded-lg hover:border-green-300 dark:hover:border-green-500 hover:bg-green-50 dark:hover:bg-green-900/20 transition-colors text-center">
                <div className="text-2xl mb-2">📝</div>
                <p className="text-sm font-medium text-primary">Add Transaction</p>
              </Link>
              <Link href="/contractors" className="p-4 border-2 border-dashed border-gray-200 dark:border-gray-600 rounded-lg hover:border-orange-300 dark:hover:border-orange-500 hover:bg-orange-50 dark:hover:bg-orange-900/20 transition-colors text-center">
                <div className="text-2xl mb-2">🔨</div>
                <p className="text-sm font-medium text-primary">Manage Contractors</p>
              </Link>
              <Link href="/reports" className="p-4 border-2 border-dashed border-gray-200 dark:border-gray-600 rounded-lg hover:border-yellow-300 dark:hover:border-yellow-500 hover:bg-yellow-50 dark:hover:bg-yellow-900/20 transition-colors text-center">
                <div className="text-2xl mb-2">📊</div>
                <p className="text-sm font-medium text-primary">View Reports</p>
              </Link>
            </div>
          </div>
        </div>
            </>
          )}
        </ContentLayout>
      </MainLayout>

      {/* Pending Tasks Modal */}
      {showPendingTasks && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                Pending Tasks ({pendingActionsCount})
              </h2>
              <button
                onClick={() => setShowPendingTasks(false)}
                className="text-gray-400 hover:text-gray-600 dark:text-gray-300 dark:hover:text-gray-100 text-2xl"
              >
                ×
              </button>
            </div>
            <div className="p-6 overflow-y-auto max-h-[calc(90vh-140px)]">
              {pendingTasks.length === 0 ? (
                <div className="text-center py-8">
                  <div className="text-6xl mb-4">🎉</div>
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">All caught up!</h3>
                  <p className="text-gray-500 dark:text-gray-400">You have no pending tasks at the moment.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {pendingTasks.map((task) => (
                    <div
                      key={task.id}
                      className="border border-gray-200 dark:border-gray-600 rounded-lg p-4 hover:shadow-md transition-shadow"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 mb-2">
                            <span className={`px-2 py-1 text-xs font-medium rounded-full ${
                              task.priority === 'high'
                                ? 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300'
                                : task.priority === 'medium'
                                ? 'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-800 dark:text-yellow-300'
                                : 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300'
                            }`}>
                              {task.priority}
                            </span>
                            <span className="px-2 py-1 text-xs font-medium bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300 rounded-full">
                              {task.module}
                            </span>
                            <span className="px-2 py-1 text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200 rounded-full">
                              {task.type.replace('_', ' ')}
                            </span>
                          </div>
                          <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-1">{task.title}</h4>
                          <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">{task.description}</p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            Created: {new Date(task.createdAt).toLocaleDateString()} at {' '}
                            {new Date(task.createdAt).toLocaleTimeString()}
                          </p>
                        </div>
                        <div className="ml-4 flex flex-col gap-2">
                          {task.type === 'order' && (
                            <Link
                              href={`/restaurant/orders`}
                              className="px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
                              onClick={() => setShowPendingTasks(false)}
                            >
                              View Order
                            </Link>
                          )}
                          {(task.type === 'project_stage' || task.type === 'project_transaction') && (
                            <Link
                              href={`/projects/${task.projectId}`}
                              className="px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
                              onClick={() => setShowPendingTasks(false)}
                            >
                              View Project
                            </Link>
                          )}
                          {(task.type === 'leave_request' || task.type === 'contract_renewal') && (
                            <Link
                              href={`/employees/${task.employeeId}`}
                              className="px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
                              onClick={() => setShowPendingTasks(false)}
                            >
                              View Employee
                            </Link>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Revenue Breakdown Modal */}
      {showRevenueBreakdown && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                {revenueBreakdownFilter ? (
                  <>
                    {revenueBreakdownFilter.charAt(0).toUpperCase() + revenueBreakdownFilter.slice(1)} Revenue Breakdown - ${revenueBreakdown.byType[revenueBreakdownFilter]?.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    {revenueBreakdown.byType[revenueBreakdownFilter] && (
                      <span className="text-sm font-normal text-gray-600 dark:text-gray-400 ml-2">
                        (<span className="text-green-600 dark:text-green-400">${revenueBreakdown.byType[revenueBreakdownFilter].completedRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span> completed,
                        <span className="text-orange-600 dark:text-orange-400">${revenueBreakdown.byType[revenueBreakdownFilter].pendingRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span> pending)
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    Business Revenue Breakdown - ${stats.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    {revenueBreakdown && (
                      <span className="text-sm font-normal text-gray-600 dark:text-gray-400 ml-2">
                        (<span className="text-green-600 dark:text-green-400">${revenueBreakdown.summary.completedRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span> completed,
                        <span className="text-orange-600 dark:text-orange-400">${revenueBreakdown.summary.pendingRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span> pending)
                      </span>
                    )}
                  </>
                )}
              </h2>
              <button
                onClick={() => {
                  setShowRevenueBreakdown(false)
                  setRevenueBreakdownFilter(null)
                }}
                className="text-gray-400 hover:text-gray-600 dark:text-gray-300 dark:hover:text-gray-100 text-2xl"
              >
                ×
              </button>
            </div>
            <div className="p-6 overflow-y-auto max-h-[calc(90vh-140px)]">
              {!revenueBreakdown ? (
                <div className="text-center py-8">
                  <div className="text-4xl mb-4">📊</div>
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">Loading business breakdown...</h3>
                  <p className="text-gray-500 dark:text-gray-400">Please wait while we analyze your business revenue sources.</p>
                </div>
              ) : revenueBreakdown.total === 0 ? (
                <div className="text-center py-8">
                  <div className="text-6xl mb-4">💰</div>
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">No business revenue yet</h3>
                  <p className="text-gray-500 dark:text-gray-400">Start generating revenue by creating and managing orders in your businesses.</p>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Legend */}
                  <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3">
                    <div className="flex items-center justify-center space-x-6">
                      <div className="flex items-center space-x-2">
                        <div className="w-3 h-3 bg-green-500 rounded-full"></div>
                        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Completed Orders</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <div className="w-3 h-3 bg-orange-500 rounded-full"></div>
                        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Pending Orders</span>
                      </div>
                    </div>
                  </div>

                  {/* Business Type Breakdown */}
                  {Object.entries(revenueBreakdown.byType)
                    .filter(([businessType]) => !revenueBreakdownFilter || businessType === revenueBreakdownFilter)
                    .map(([businessType, typeData]: [string, any]) => (
                    <div key={businessType} className="border border-gray-200 dark:border-gray-600 rounded-lg p-4">
                      <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center space-x-2">
                          <span className="text-2xl">
                            {businessType === 'restaurant' ? '🍽️' :
                             businessType === 'grocery' ? '🛒' :
                             businessType === 'clothing' ? '👕' :
                             businessType === 'hardware' ? '🔧' :
                             '🏪'}
                          </span>
                          <h4 className="font-medium text-gray-900 dark:text-gray-100 capitalize">
                            {businessType} Businesses
                          </h4>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-bold text-gray-900 dark:text-gray-100">
                            ${typeData.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">
                            {typeData.totalOrders} orders • {typeData.percentage.toFixed(1)}%
                          </div>
                          <div className="flex items-center space-x-2 mt-1">
                            <div className="flex items-center space-x-1">
                              <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                              <span className="text-xs text-green-600 dark:text-green-400">
                                ${typeData.completedRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </span>
                            </div>
                            <div className="flex items-center space-x-1">
                              <div className="w-2 h-2 bg-orange-500 rounded-full"></div>
                              <span className="text-xs text-orange-600 dark:text-orange-400">
                                ${typeData.pendingRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Individual Businesses */}
                      <div className="space-y-3">
                        {typeData.businesses.map((business: any) => (
                          <div
                            key={business.id}
                            className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700 rounded-lg cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors"
                            onClick={async () => {
                              try {
                                await switchBusiness(business.id)
                                setShowRevenueBreakdown(false)
                                // Show success message
                                await customAlert({
                                  title: 'Business Switched',
                                  description: `Successfully switched to ${business.name}. The dashboard will now show data for this business.`
                                })
                                // Refresh stats after switching
                                setStatsLoading(true)
                                const response = await fetch('/api/dashboard/stats')
                                if (response.ok) {
                                  const data = await response.json()
                                  setStats(data)
                                }
                                setStatsLoading(false)
                                // Navigate to the business orders page
                                const primaryBusinessTypes = ['restaurant', 'grocery', 'clothing', 'hardware', 'construction', 'services']
                                const hasDedicatedPages = primaryBusinessTypes.includes(business.type)
                                const targetPath = hasDedicatedPages ? `/${business.type}/orders` : '/dashboard'
                                router.push(targetPath)
                              } catch (error) {
                                console.error('Failed to switch business:', error)
                                await customAlert({
                                  title: 'Error',
                                  description: 'Failed to switch business. Please try again.'
                                })
                              }
                            }}
                          >
                            <div className="flex items-center space-x-3">
                              <div className="w-3 h-3 bg-blue-500 rounded-full"></div>
                              <div>
                                <div className="font-medium text-gray-900 dark:text-gray-100">
                                  {business.name}
                                </div>
                                <div className="text-sm text-gray-500 dark:text-gray-400">
                                  {business.orderCount} orders ({business.completedOrders} completed, {business.pendingOrders} pending)
                                </div>
                                <div className="flex items-center space-x-2 mt-1">
                                  <div className="flex items-center space-x-1">
                                    <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                                    <span className="text-xs text-green-600 dark:text-green-400">
                                      ${business.completedRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                    </span>
                                  </div>
                                  <div className="flex items-center space-x-1">
                                    <div className="w-2 h-2 bg-orange-500 rounded-full"></div>
                                    <span className="text-xs text-orange-600 dark:text-orange-400">
                                      ${business.pendingRevenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                    </span>
                                  </div>
                                </div>
                                {((business.earmarkedTotal ?? 0) > 0 || (business.expenseAccountBalance ?? 0) > 0) && (
                                  <div className="flex items-center space-x-3 mt-1">
                                    {(business.earmarkedTotal ?? 0) > 0 && (
                                      <span className="text-xs text-amber-600 dark:text-amber-400" title="Earmarked, last 7 days">
                                        🔒 ${business.earmarkedTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                      </span>
                                    )}
                                    {(business.expenseAccountBalance ?? 0) > 0 && (
                                      <span className="text-xs text-indigo-600 dark:text-indigo-400" title={business.expenseAccountName ?? 'Expense Account'}>
                                        🏦 ${business.expenseAccountBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="font-bold text-gray-900 dark:text-gray-100">
                                ${business.revenue.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                Click to switch
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Progress bar for business type */}
                      <div className="mt-4">
                        <div className="w-full bg-gray-200 dark:bg-gray-600 rounded-full h-2">
                          <div
                            className={`h-2 rounded-full ${
                              businessType === 'restaurant' ? 'bg-orange-500' :
                              businessType === 'grocery' ? 'bg-green-500' :
                              businessType === 'clothing' ? 'bg-blue-500' :
                              businessType === 'hardware' ? 'bg-yellow-500' :
                              'bg-purple-500'
                            }`}
                            style={{ width: `${typeData.percentage}%` }}
                          ></div>
                        </div>
                      </div>
                    </div>
                  ))}

                  {/* Summary Section */}
                  <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4 mt-6">
                    <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-3">
                      {revenueBreakdownFilter ? `${revenueBreakdownFilter.charAt(0).toUpperCase() + revenueBreakdownFilter.slice(1)} Summary` : 'Revenue Summary'}
                    </h4>
                    <div className="grid grid-cols-2 md:grid-cols-6 gap-4 text-center">
                      {revenueBreakdownFilter ? (() => {
                        const filteredData = revenueBreakdown.byType[revenueBreakdownFilter]
                        return (
                          <>
                            <div>
                              <div className="text-2xl font-bold text-orange-600">
                                ${filteredData.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">Total Revenue</div>
                            </div>
                            <div>
                              <div className="text-2xl font-bold text-blue-600">
                                {filteredData.totalOrders}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">Total Orders</div>
                            </div>
                            <div>
                              <div className="flex items-center justify-center space-x-1">
                                <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                                <div className="text-center">
                                  <div className="text-lg font-bold text-green-600">
                                    ${filteredData.completedRevenue.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                  </div>
                                  <div className="text-xs text-gray-500 dark:text-gray-400">Completed</div>
                                </div>
                              </div>
                            </div>
                            <div>
                              <div className="flex items-center justify-center space-x-1">
                                <div className="w-2 h-2 bg-orange-500 rounded-full"></div>
                                <div className="text-center">
                                  <div className="text-lg font-bold text-orange-600">
                                    ${filteredData.pendingRevenue.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                  </div>
                                  <div className="text-xs text-gray-500 dark:text-gray-400">Pending</div>
                                </div>
                              </div>
                            </div>
                            <div>
                              <div className="text-2xl font-bold text-green-600">
                                {filteredData.businesses.length}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">Businesses</div>
                            </div>
                            <div>
                              <div className="text-2xl font-bold text-purple-600">
                                1
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">Business Type</div>
                            </div>
                          </>
                        )
                      })() : (
                        <>
                          <div>
                            <div className="text-2xl font-bold text-orange-600">
                              ${revenueBreakdown.summary.totalRevenue.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                            </div>
                            <div className="text-xs text-gray-500 dark:text-gray-400">Total Revenue</div>
                          </div>
                          <div>
                            <div className="text-2xl font-bold text-blue-600">
                              {revenueBreakdown.summary.totalOrders}
                            </div>
                            <div className="text-xs text-gray-500 dark:text-gray-400">Total Orders</div>
                          </div>
                          <div>
                            <div className="flex items-center justify-center space-x-1">
                              <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                              <div className="text-center">
                                <div className="text-lg font-bold text-green-600">
                                  ${revenueBreakdown.summary.completedRevenue.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                </div>
                                <div className="text-xs text-gray-500 dark:text-gray-400">Completed</div>
                              </div>
                            </div>
                          </div>
                          <div>
                            <div className="flex items-center justify-center space-x-1">
                              <div className="w-2 h-2 bg-orange-500 rounded-full"></div>
                              <div className="text-center">
                                <div className="text-lg font-bold text-orange-600">
                                  ${revenueBreakdown.summary.pendingRevenue.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                </div>
                                <div className="text-xs text-gray-500 dark:text-gray-400">Pending</div>
                              </div>
                            </div>
                          </div>
                          <div>
                            <div className="text-2xl font-bold text-green-600">
                              {revenueBreakdown.summary.businesses}
                            </div>
                            <div className="text-xs text-gray-500 dark:text-gray-400">Businesses</div>
                          </div>
                          <div>
                            <div className="text-2xl font-bold text-purple-600">
                              {revenueBreakdown.summary.businessTypes}
                            </div>
                            <div className="text-xs text-gray-500 dark:text-gray-400">Business Types</div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Team Breakdown Modal */}
      {showTeamBreakdown && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-6xl w-full max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                Team Members Breakdown ({stats.teamMembers} total)
              </h2>
              <button
                onClick={() => setShowTeamBreakdown(false)}
                className="text-gray-400 hover:text-gray-600 dark:text-gray-300 dark:hover:text-gray-100 text-2xl"
              >
                ×
              </button>
            </div>
            <div className="p-6 overflow-y-auto max-h-[calc(90vh-140px)]">
              {!teamBreakdown ? (
                <div className="text-center py-8">
                  <div className="text-4xl mb-4">👥</div>
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">Loading team breakdown...</h3>
                  <p className="text-gray-500 dark:text-gray-400">Please wait while we analyze your team structure.</p>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Summary Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg p-4 text-center">
                      <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">{teamBreakdown.summary?.totalUsers || 0}</div>
                      <div className="text-sm text-blue-800 dark:text-blue-300">Team Members</div>
                    </div>
                    <div className="bg-purple-50 dark:bg-purple-900/20 rounded-lg p-4 text-center">
                      <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">{teamBreakdown.summary?.businessCount || 0}</div>
                      <div className="text-sm text-purple-800 dark:text-purple-300">Active Businesses</div>
                    </div>
                    <div className="bg-orange-50 dark:bg-orange-900/20 rounded-lg p-4 text-center">
                      <div className="text-2xl font-bold text-orange-600 dark:text-orange-400">{teamBreakdown.summary?.averageTeamSizePerBusiness || 0}</div>
                      <div className="text-sm text-orange-800 dark:text-orange-300">Avg per Business</div>
                    </div>
                  </div>

                  {/* Business Breakdown */}
                  {teamBreakdown.breakdown?.businessBreakdown && Object.keys(teamBreakdown.breakdown.businessBreakdown).length > 0 && (
                    <div>
                      <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-4">Team by Business</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {Object.entries(teamBreakdown.breakdown.businessBreakdown).map(([businessId, business]: [string, any]) => (
                          <div key={businessId} className="border border-gray-200 dark:border-gray-600 rounded-lg p-4">
                            <div className="flex items-center justify-between mb-3">
                              <div>
                                <h5 className="font-medium text-gray-900 dark:text-gray-100">{business.businessName}</h5>
                                <p className="text-sm text-gray-500 dark:text-gray-400 capitalize">{business.businessType}</p>
                              </div>
                              <div className="text-right">
                                <div className="text-lg font-bold text-gray-900 dark:text-gray-100">{business.users + business.employees}</div>
                                <div className="text-xs text-gray-500 dark:text-gray-400">Total Members</div>
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-sm">
                              <div className="bg-blue-50 dark:bg-blue-900/20 rounded p-2 text-center">
                                <div className="font-medium text-blue-600 dark:text-blue-400">{business.users}</div>
                                <div className="text-blue-800 dark:text-blue-300 text-xs">Users</div>
                              </div>
                              <div className="bg-green-50 dark:bg-green-900/20 rounded p-2 text-center">
                                <div className="font-medium text-green-600 dark:text-green-400">{business.employees}</div>
                                <div className="text-green-800 dark:text-green-300 text-xs">Employees</div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Role Distribution */}
                  {teamBreakdown.breakdown?.roles && Object.keys(teamBreakdown.breakdown.roles).length > 0 && (
                    <div>
                      <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-4">Role Distribution</h4>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {Object.entries(teamBreakdown.breakdown.roles).map(([role, count]: [string, any]) => (
                          <div key={role} className="bg-gray-50 dark:bg-gray-700 rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-gray-900 dark:text-gray-100">{count}</div>
                            <div className="text-xs text-gray-600 dark:text-gray-400 capitalize">{role}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Enhanced System Users List */}
                  {teamBreakdown.breakdown?.users?.list && teamBreakdown.breakdown.users.list.length > 0 && (
                    <div>
                      <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-4">Team Members ({teamBreakdown.breakdown.users.count})</h4>
                      <div className="bg-gray-50 dark:bg-gray-700 rounded-lg max-h-96 overflow-y-auto">
                        <div className="space-y-3 p-4">
                          {teamBreakdown.breakdown.users.list.map((user: any) => {
                            // Derive a unified list of businesses to render. Keep backwards compatibility with `user.businesses`.
                            const allBusinesses = (user.businesses && user.businesses.length > 0)
                              ? user.businesses.map((b: any, i: number) => ({
                                  id: b.businessName ? `${b.businessName}-${i}` : `b-${i}`,
                                  name: b.businessName,
                                  type: b.businessType,
                                  role: b.role,
                                  isPrimary: user.primaryBusiness && user.primaryBusiness.name === b.businessName
                                }))
                              : [
                                  // primary first (if present)
                                  ...(user.primaryBusiness ? [{
                                    id: user.primaryBusiness.id || `p-${user.id}`,
                                    name: user.primaryBusiness.name,
                                    type: user.primaryBusiness.type,
                                    role: user.primaryBusiness.role,
                                    isPrimary: true
                                  }] : []),
                                  // then other businesses (if any)
                                  ...(user.otherBusinesses || []).map((b: any, i: number) => ({
                                    id: b.id || `${b.name}-${i}`,
                                    name: b.name,
                                    type: b.type,
                                    role: b.role,
                                    isPrimary: false
                                  }))
                                ]

                            return (
                              <div key={user.id} className="bg-white dark:bg-gray-800 rounded-lg p-3 border border-gray-200 dark:border-gray-600">
                                {/* User Header */}
                                <div className="flex items-center justify-between mb-2">
                                  <div className="flex-1">
                                    <div className="font-medium text-gray-900 dark:text-gray-100">{user.name}</div>
                                    <div className="text-sm text-gray-500 dark:text-gray-400">{user.email}</div>
                                  </div>
                                  <div className="text-right">
                                    <div className="text-sm font-medium text-blue-600 dark:text-blue-400 capitalize">{user.role}</div>
                                    <div className="text-xs text-gray-500 dark:text-gray-400">
                                      {user.businessCount} business{user.businessCount !== 1 ? 'es' : ''}
                                    </div>
                                  </div>
                                </div>

                                {/* Business Assignments - unified list */}
                                <div className="space-y-1">
                                  {allBusinesses && allBusinesses.length > 0 ? (
                                    allBusinesses.map((business: any, idx: number) => (
                                      <div
                                        key={business.id || idx}
                                        className={`${business.isPrimary ? 'flex items-center justify-between p-2 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-700 rounded-md' : 'flex items-center justify-between p-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-md'}`}
                                      >
                                        <div className="flex items-center space-x-2">
                                          <span className={`text-xs px-2 py-1 rounded-full ${business.isPrimary ? 'bg-blue-600 text-white' : 'bg-gray-500 text-white'}`}>{business.isPrimary ? 'PRIMARY' : 'OTHER'}</span>
                                          <span className={`text-sm ${business.isPrimary ? 'text-blue-900 dark:text-blue-100' : 'text-gray-700 dark:text-gray-300'}`}>{business.name}</span>
                                        </div>
                                        <div className="text-right">
                                          <div className="text-xs text-gray-600 dark:text-gray-400 capitalize">{business.type}</div>
                                          <div className="text-xs text-gray-500 dark:text-gray-400 capitalize">{business.role}</div>
                                        </div>
                                      </div>
                                    ))
                                  ) : (
                                    <div className="p-2 bg-gray-100 dark:bg-gray-600 border border-gray-300 dark:border-gray-500 rounded-md text-center">
                                      <span className="text-xs text-gray-500 dark:text-gray-400">No business assignments</span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                          {teamBreakdown.breakdown.users.list.length > 10 && (
                            <div className="text-center pt-2">
                              <Link
                                href="/admin/users"
                                className="text-sm text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 font-medium"
                                onClick={() => setShowTeamBreakdown(false)}
                              >
                                View all {teamBreakdown.breakdown.users.count} users →
                              </Link>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Employees Section Hidden - Now consolidated under Team Members above */}

                  {/* No data state */}
                  {(!teamBreakdown.breakdown?.users?.list || teamBreakdown.breakdown.users.list.length === 0) &&
                   (!teamBreakdown.breakdown?.employees?.list || teamBreakdown.breakdown.employees.list.length === 0) && (
                    <div className="text-center py-8">
                      <div className="text-6xl mb-4">👥</div>
                      <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">No team members found</h3>
                      <p className="text-gray-500 dark:text-gray-400">Start by adding users or employees to your businesses.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Active Projects Modal */}
      {showActiveProjects && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg max-w-6xl w-full max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                Active Projects ({stats.activeProjects} total)
              </h2>
              <button
                onClick={() => setShowActiveProjects(false)}
                className="text-gray-400 hover:text-gray-600 dark:text-gray-300 dark:hover:text-gray-100 text-2xl"
              >
                ×
              </button>
            </div>
            <div className="overflow-y-auto max-h-[calc(90vh-80px)]">
              {!activeProjects ? (
                <div className="flex items-center justify-center py-12">
                  <div className="text-center">
                    <div className="text-4xl mb-4">⏳</div>
                    <p className="text-gray-500 dark:text-gray-400">Loading active projects...</p>
                  </div>
                </div>
              ) : (
                <div className="p-6 space-y-6">
                  {/* Filter Buttons */}
                  <div className="flex flex-wrap gap-2 mb-4">
                    {['all', 'own', 'business', 'personal'].map((filter) => (
                      <button
                        key={filter}
                        onClick={() => {
                          setProjectsFilter(filter)
                          fetchActiveProjects(filter)
                        }}
                        className={`px-3 py-1 rounded-full text-sm font-medium transition-colors ${
                          projectsFilter === filter
                            ? 'bg-blue-600 text-white'
                            : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                        }`}
                      >
                        {filter === 'all' ? 'All Projects' :
                         filter === 'own' ? 'My Projects' :
                         filter === 'business' ? 'Business Projects' :
                         'Personal Projects'}
                      </button>
                    ))}
                  </div>
                  {/* Summary Statistics */}
                  {activeProjects.summary && (
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
                      <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-lg">
                        <div className="text-sm font-medium text-blue-700 dark:text-blue-300">Total Budget</div>
                        <div className="text-2xl font-bold text-blue-900 dark:text-blue-100">
                          ${activeProjects.summary.totalBudget.toLocaleString()}
                        </div>
                      </div>
                      <div className="bg-green-50 dark:bg-green-900/20 p-4 rounded-lg">
                        <div className="text-sm font-medium text-green-700 dark:text-green-300">Total Spent</div>
                        <div className="text-2xl font-bold text-green-900 dark:text-green-100">
                          ${activeProjects.summary.totalSpent.toLocaleString()}
                        </div>
                      </div>
                      <div className="bg-yellow-50 dark:bg-yellow-900/20 p-4 rounded-lg">
                        <div className="text-sm font-medium text-yellow-700 dark:text-yellow-300">Total Received</div>
                        <div className="text-2xl font-bold text-yellow-900 dark:text-yellow-100">
                          ${activeProjects.summary.totalReceived.toLocaleString()}
                        </div>
                      </div>
                      <div className="bg-purple-50 dark:bg-purple-900/20 p-4 rounded-lg">
                        <div className="text-sm font-medium text-purple-700 dark:text-purple-300">Avg Progress</div>
                        <div className="text-2xl font-bold text-purple-900 dark:text-purple-100">
                          {activeProjects.summary.averageProgress.toFixed(1)}%
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Projects List */}
                  {activeProjects.projects && activeProjects.projects.length > 0 ? (
                    <div className="space-y-4">
                      {activeProjects.projects.map((project: any) => (
                        <div key={project.id} className="border border-gray-200 dark:border-gray-600 rounded-lg p-4">
                          <div className="flex items-start justify-between mb-3">
                            <div className="flex-1">
                              <h3 className="font-semibold text-gray-900 dark:text-gray-100">{project.name}</h3>
                              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">{project.description || 'No description'}</p>
                              <div className="flex items-center mt-2 space-x-4">
                                {project.business ? (
                                  <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200">
                                    {project.business.name} ({project.business.type})
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200">
                                    Personal Project
                                  </span>
                                )}
                                <span className="text-xs text-gray-500 dark:text-gray-400">
                                  {project.transactionCount} transaction{project.transactionCount !== 1 ? 's' : ''}
                                </span>
                                {project.createdBy && (
                                  <span className="text-xs text-gray-500 dark:text-gray-400">
                                    Created by: {project.createdBy.name}
                                    {project.isOwnProject && <span className="text-green-600 dark:text-green-400 ml-1">(You)</span>}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="text-right ml-4">
                              <div className="text-lg font-bold text-gray-900 dark:text-gray-100">
                                ${project.totalCost.toLocaleString()}
                              </div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Budget</div>
                            </div>
                          </div>

                          {/* Progress Bar */}
                          <div className="mb-3">
                            <div className="flex justify-between text-sm text-gray-600 dark:text-gray-400 mb-1">
                              <span>Progress</span>
                              <span>{project.progressPercentage.toFixed(1)}%</span>
                            </div>
                            <div className="w-full bg-gray-200 dark:bg-gray-600 rounded-full h-2">
                              <div
                                className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                                style={{ width: `${Math.min(project.progressPercentage, 100)}%` }}
                              ></div>
                            </div>
                          </div>

                          {/* Financial Summary */}
                          <div className="grid grid-cols-3 gap-4 text-sm">
                            <div>
                              <div className="font-medium text-gray-700 dark:text-gray-300">Spent</div>
                              <div className="text-red-600 dark:text-red-400">${project.totalSpent.toLocaleString()}</div>
                            </div>
                            <div>
                              <div className="font-medium text-gray-700 dark:text-gray-300">Received</div>
                              <div className="text-green-600 dark:text-green-400">${project.totalReceived.toLocaleString()}</div>
                            </div>
                            <div>
                              <div className="font-medium text-gray-700 dark:text-gray-300">Remaining</div>
                              <div className={project.remainingBudget >= 0 ? 'text-blue-600 dark:text-blue-400' : 'text-red-600 dark:text-red-400'}>
                                ${project.remainingBudget.toLocaleString()}
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <div className="text-6xl mb-4">📂</div>
                      <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">No active projects</h3>
                      <p className="text-gray-500 dark:text-gray-400">Start by creating your first project to track progress and finances.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Detail Modals */}
      <ExpenseDetailModal
        expense={selectedExpense}
        isOpen={showExpenseModal}
        onClose={closeExpenseModal}
        onUpdate={() => {
          // Refresh recent activity after update
          fetchRecentActivity()
        }}
      />

      <OrderDetailModal
        orderId={selectedOrderId}
        isOpen={showOrderModal}
        onClose={closeOrderModal}
        onUpdate={() => {
          // Refresh recent activity after update
          fetchRecentActivity()
        }}
      />

      <ProjectDetailModal
        projectId={selectedProjectId}
        isOpen={showProjectModal}
        onClose={closeProjectModal}
        onUpdate={() => {
          // Refresh recent activity after update
          fetchRecentActivity()
        }}
      />

      <TransactionDetailModal
        transactionId={selectedTransactionId}
        isOpen={showTransactionModal}
        onClose={closeTransactionModal}
        onUpdate={() => {
          // Refresh recent activity after update
          fetchRecentActivity()
        }}
      />

      <BusinessOrderDetailModal
        orderId={selectedBusinessOrderId}
        isOpen={showBusinessOrderModal}
        onClose={closeBusinessOrderModal}
        onUpdate={() => {
          // Refresh recent activity after update
          fetchRecentActivity()
        }}
      />

      {selectedUser && session?.user && (
        <UserEditModal
          user={selectedUser}
          currentUser={session.user}
          onClose={closeUserModal}
          onSuccess={(message) => {
            // Refresh recent activity after update
            fetchRecentActivity()
            // Could show success message if needed
            console.log('User updated:', message)
          }}
          onError={async (error) => {
            // Handle error - show modal alert
            await customAlert({ title: 'Error', description: String(error) })
            console.error('User update error:', error)
          }}
        />
      )}

      {showBizSalesModal && bizSalesModalData && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60"
            onClick={() => setShowBizSalesModal(false)}
          >
            <div
              className="bg-white dark:bg-gray-900 rounded-xl shadow-2xl w-full max-w-3xl mx-auto flex flex-col overflow-hidden"
              style={{ maxHeight: 'min(85vh, calc(100dvh - 2rem))' }}
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-gray-700">
                <div>
                  <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                    📈 {bizSalesModalData.businessName}
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Last 7 days — Sales &amp; Expenses</p>
                </div>
                <button
                  onClick={() => setShowBizSalesModal(false)}
                  className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded"
                >
                  ✕
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4">
                <SalesExpenseSnapshot
                  businessId={bizSalesModalData.businessId}
                  businessType={bizSalesModalData.businessType}
                  initialPeriod="7d"
                />
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </ProtectedRoute>
  )
}