'use client'


// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useSession } from 'next-auth/react'
import { useRouter, useSearchParams } from 'next/navigation'
import ReceiptDetailModal from '@/components/receipts/receipt-detail-modal'
import CrossBusinessAlert from '@/components/receipts/cross-business-alert'
import { ManagerOverrideModal, type OrderSummary as CancelOrderSummary } from '@/components/manager-override/manager-override-modal'
import { ReassignSalespersonModal, type ReassignResult } from '@/components/receipts/reassign-salesperson-modal'
import { ReassignmentHistoryBadge, type ReassignmentHistoryEntry } from '@/components/receipts/reassignment-history-badge'
import { useTimeDisplay } from '@/hooks/use-time-display'
import { ContentLayout } from '@/components/layout/content-layout'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { ListSearchFilterBar } from '@/components/ui/list-search-filter-bar'
import { DateRangeSelector, DateRange } from '@/components/reports/date-range-selector'
import { Pagination } from '@/components/ui/pagination'
import { usePageSize, PAGE_SIZE_OPTIONS } from '@/hooks/use-page-size-preference'
import { useElementHeight } from '@/hooks/use-element-height'
import { TableFillerRows } from '@/components/ui/table-filler-rows'
import { ReceiptItemsCell, ReceiptHoverCard, ItemThumb, type ReceiptPreviewItem } from '@/components/receipts/receipt-items-preview'
import { CopyButton, WifiCodePill } from '@/components/wifi/wifi-code'

interface ReceiptListItem {
  id: string
  orderNumber: string
  customerId: string | null
  customerName: string
  customerPhone: string | null
  salespersonName: string | null
  totalAmount: number
  discountAmount: number
  rewardCouponCode: string | null
  mealProgram?: boolean
  hasCombo?: boolean
  // Most-expensive-first (server-sorted) — see /api/universal/receipts/search
  items?: ReceiptPreviewItem[]
  directWifiSale?: boolean
  businessType: string
  paymentMethod: string | null
  status: string
  createdAt: string
  cancellationOutcome: 'CANCELLED' | 'DENIED' | null
  refundAmount: number | null
  reassignmentHistory: ReassignmentHistoryEntry[]
}

interface PaginationInfo {
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

// MBM-359: Group by
interface ReceiptGroup { key: string; label: string; count: number; cancelled: number; total: number; average: number; top: { id: string; orderNumber: string; amount: number } | null }
interface ReceiptGroupSummary { count: number; cancelled: number; total: number; average: number }
const GROUP_BY_OPTIONS: Array<[string, string]> = [
  ['', 'No grouping'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year'],
  ['salesperson', 'Salesperson'], ['payment', 'Payment method'],
]
const GROUP_BY_STORAGE = 'receiptHistory.groupBy'
const browserTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } }
const money = (n: number) => '$' + n.toFixed(2)

function toISODate(d: Date) {
  return d.toISOString().split('T')[0]
}

// Default view is the last 2 days (today + yesterday) rather than the
// business's whole history — most lookups are for a recent sale, and
// "All time" / any other range is always one click away via the standard
// DateRangeSelector header above the table.
function defaultDateRange(): DateRange {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - 1)
  start.setHours(0, 0, 0, 0)
  return { start, end }
}

export default function ReceiptHistoryPage() {
  return (
    <Suspense fallback={<div className="flex justify-center items-center min-h-screen"><div className="animate-spin rounded-full h-32 w-32 border-b-2 border-blue-600"></div></div>}>
      <ReceiptHistoryPageContent />
    </Suspense>
  )
}

function ReceiptHistoryPageContent() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const searchParams = useSearchParams()

  const [receipts, setReceipts] = useState<ReceiptListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(null)
  const [showDetailModal, setShowDetailModal] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [businessId, setBusinessId] = useState<string | null>(null)
  const [pagination, setPagination] = useState<PaginationInfo | null>(null)
  const [crossBusinessResults, setCrossBusinessResults] = useState<any[]>([])
  const [showCrossBusinessAlert, setShowCrossBusinessAlert] = useState(false)
  const [cancelTarget, setCancelTarget] = useState<CancelOrderSummary | null>(null)
  const [cancelBusinessId, setCancelBusinessId] = useState<string>('')
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [cancelLoading, setCancelLoading] = useState<string | null>(null) // receiptId being loaded
  // ISO yyyy-mm-dd for API — '' means allTime. Initialized to the last-2-days
  // default (see defaultDateRange above) rather than empty, so the very
  // first load is already scoped instead of fetching the business's entire
  // receipt history.
  const [dateFrom, setDateFrom] = useState(() => toISODate(defaultDateRange().start))
  const [dateTo, setDateTo] = useState(() => toISODate(defaultDateRange().end))
  const [allTime, setAllTime] = useState(false)
  const [dateRange, setDateRange] = useState<DateRange>(defaultDateRange())
  const [filterResetKey, setFilterResetKey] = useState(0)
  // MBM-359: Group by — the receipts folded into one row per period /
  // salesperson / payment method (totals from the server, for the whole
  // range); one group open at a time, listing its receipts as usual
  // Day by default (set below, once we know the user may group); a choice
  // made on this device (No grouping too) is kept
  const [groupBy, setGroupByState] = useState('')
  const [groups, setGroups] = useState<ReceiptGroup[] | null>(null)
  const [groupSummary, setGroupSummary] = useState<ReceiptGroupSummary | null>(null)
  const [groupsLoading, setGroupsLoading] = useState(false)
  const [groupsError, setGroupsError] = useState<string | null>(null)
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const groupRef = useRef<{ by: string; key: string } | null>(null)
  const { useServerTime } = useTimeDisplay()
  const { hasPermissionInBusiness, isSystemAdmin, currentBusinessId } = useBusinessPermissionsContext()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  // Mobile receipt cards — which ones have their "+N more items" expanded
  const [expandedItemsIds, setExpandedItemsIds] = useState<Set<string>>(new Set())
  const toggleItemsExpanded = (id: string) => {
    setExpandedItemsIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  const [selectAllFilterActive, setSelectAllFilterActive] = useState(false)
  // MBM-338: hovering a row shows what was sold (and WiFi codes to copy).
  // Opens after a short pause; stays open while the pointer is on the card.
  // Rendered in a portal (like the row actions menu) to the RIGHT of the
  // receipt # cell, so the pointer can travel up/down the receipt # column to
  // other rows without crossing the card. Vertically it starts level with the
  // row and is pushed up only as far as needed to stay on screen.
  const [hover, setHover] = useState<{ id: string; rowTop: number; rowBottom: number; left: number } | null>(null)
  const [hoverPos, setHoverPos] = useState<{ top: number; maxHeight?: number } | null>(null)
  const hoverCardRef = useRef<HTMLDivElement | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearHoverTimer = () => { if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null } }
  const onRowEnter = (id: string, e: React.MouseEvent<HTMLTableRowElement>) => {
    clearHoverTimer()
    const rect = e.currentTarget.getBoundingClientRect()
    const cell = e.currentTarget.querySelector('[data-receipt-no]') as HTMLElement | null
    const cellRight = cell ? cell.getBoundingClientRect().right : rect.left + 160
    hoverTimer.current = setTimeout(() => {
      setHoverPos(null)
      setHover({ id, rowTop: rect.top, rowBottom: rect.bottom, left: Math.min(cellRight, window.innerWidth - 340) })
    }, 250)
  }
  useLayoutEffect(() => {
    if (!hover || !hoverCardRef.current) return
    const h = hoverCardRef.current.offsetHeight
    const margin = 8
    const room = window.innerHeight - 2 * margin
    if (h > room) setHoverPos({ top: margin, maxHeight: room }) // taller than the window: scroll inside
    else if (hover.rowTop + h <= window.innerHeight - margin) setHoverPos({ top: Math.max(margin, hover.rowTop) }) // level with the row
    else setHoverPos({ top: Math.max(margin, window.innerHeight - margin - h) }) // pushed up to fit
  }, [hover])
  const onRowLeave = () => {
    clearHoverTimer()
    hoverTimer.current = setTimeout(() => setHover(null), 200)
  }
  const [reassignTarget, setReassignTarget] = useState<{ orderIds?: string[]; filter?: { query?: string; startDate?: string; endDate?: string }; count: number } | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const { ref: filtersRef, height: filtersHeight } = useElementHeight<HTMLDivElement>()
  const {
    pageSize,
    setPageSize: setLocalPageSize,
    isOverridden: isPageSizeOverridden,
    resetToDefault: resetPageSizeToDefault,
  } = usePageSize()

  // Get businessId from URL params, else the business selected in the header
  // (a ⭐ favourite opens /universal/receipts without ?businessId)
  useEffect(() => {
    const urlBusinessId = searchParams.get('businessId')
    const storedBusinessId = localStorage.getItem('lastAccessedBusinessId')
    setBusinessId(urlBusinessId || currentBusinessId || storedBusinessId || null)
  }, [searchParams, currentBusinessId])

  // Deep link from elsewhere (e.g. vehicle-service job detail's "View Receipt")
  // straight to one receipt, instead of just landing on the unfiltered list.
  // ReceiptDetailModal fetches its own data by ID, so this doesn't need to
  // wait for the list itself to load.
  useEffect(() => {
    const receiptId = searchParams.get('receiptId')
    if (receiptId) {
      setSelectedReceiptId(receiptId)
      setShowDetailModal(true)
    }
  }, [searchParams])

  // Cross-business search
  const searchAcrossBusinesses = useCallback(async (query: string) => {
    try {
      const response = await fetch(
        `/api/universal/receipts/cross-business-search?query=${encodeURIComponent(query)}`
      )
      const data = await response.json()

      if (response.ok && data.results && data.results.length > 0) {
        setCrossBusinessResults(data.results)
        setShowCrossBusinessAlert(true)
      }
    } catch (err) {
      console.error('Cross-business search failed:', err)
    }
  }, [])

  // Fetch receipts
  const fetchReceipts = useCallback(async (query = '', offset = 0, from = dateFrom, to = dateTo) => {
    if (!businessId) {
      setError('Please select a business first')
      setLoading(false)
      return
    }

    try {
      setLoading(true)
      setError(null)

      const params = new URLSearchParams({
        businessId,
        limit: pageSize.toString(),
        offset: offset.toString(),
      })

      if (query) {
        params.append('query', query)
      }
      if (from) {
        params.append('startDate', from)
      }
      if (to) {
        // set to end of day
        params.append('endDate', `${to}T23:59:59`)
      }
      if (groupRef.current) {
        params.append('groupBy', groupRef.current.by)
        params.append('groupKey', groupRef.current.key)
        params.append('timezone', browserTimeZone())
      }

      const response = await fetch(`/api/universal/receipts/search?${params}`)
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to fetch receipts')
      }

      setReceipts(data.orders || [])
      setPagination(data.pagination)

      // If no results and query looks like receipt number, try cross-business search
      if (data.orders.length === 0 && query && query.length >= 4) {
        await searchAcrossBusinesses(query)
      }
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [businessId, searchAcrossBusinesses, dateFrom, dateTo, pageSize])

  // Reset to page 1 whenever the row-count preference changes, so we don't
  // land on a now out-of-range page.
  useEffect(() => {
    setCurrentPage(1)
  }, [pageSize])

  // Initial load - only run once when businessId changes
  useEffect(() => {
    if (businessId) {
      fetchReceipts('', 0)
    }
  }, [businessId, fetchReceipts])

  // Handle search - memoized to prevent infinite loops
  const handleSearch = useCallback((query: string) => {
    setSearchQuery(query)
    setCurrentPage(1)
    fetchReceipts(query, 0)
  }, [fetchReceipts])

  // Date range changed via the shared DateRangeSelector (preset, custom, or specific date)
  function handleDateRangeChange(range: DateRange) {
    setDateRange(range)
    const from = toISODate(range.start)
    const to = toISODate(range.end)
    setDateFrom(from)
    setDateTo(to)
    setCurrentPage(1)
    fetchReceipts(searchQuery, 0, from, to)
  }

  function handleAllTimeChange(next: boolean) {
    setAllTime(next)
    setCurrentPage(1)
    if (next) {
      setDateFrom('')
      setDateTo('')
      fetchReceipts(searchQuery, 0, '', '')
    } else {
      const from = toISODate(dateRange.start)
      const to = toISODate(dateRange.end)
      setDateFrom(from)
      setDateTo(to)
      fetchReceipts(searchQuery, 0, from, to)
    }
  }

  // Resets search text (via remount — ListSearchFilterBar owns its own input
  // state) and the date range back to "all time".
  function clearAllFilters() {
    setSearchQuery('')
    setFilterResetKey(k => k + 1)
    setAllTime(true)
    setDateFrom('')
    setDateTo('')
    setDateRange(defaultDateRange())
    setCurrentPage(1)
    fetchReceipts('', 0, '', '')
  }

  // Jump to a specific page (1-indexed)
  function handlePageChange(page: number) {
    setCurrentPage(page)
    fetchReceipts(searchQuery, (page - 1) * pageSize, dateFrom, dateTo)
  }

  // MBM-359: grouping shows totals, so only for users who can see the
  // business's financials (the API checks the same); everyone else gets the
  // plain receipt list
  const canGroup = !!businessId && (isSystemAdmin || hasPermissionInBusiness('canAccessFinancialData', businessId))
  useEffect(() => {
    groupRef.current = null
    if (!canGroup) { setGroupByState(''); return }
    let v: string | null = null
    try { v = localStorage.getItem(GROUP_BY_STORAGE) } catch { /* no storage */ }
    setGroupByState(v !== null && GROUP_BY_OPTIONS.some(([k]) => k === v) ? v : 'day')
  }, [canGroup])

  // MBM-359: the groups for the current search + date range (any change
  // closes the open group)
  useEffect(() => {
    groupRef.current = null
    setOpenGroup(null)
    if (!businessId || !groupBy) { setGroups(null); setGroupSummary(null); return }
    let live = true
    setGroupsLoading(true)
    setGroupsError(null)
    const p = new URLSearchParams({ businessId, groupBy, timezone: browserTimeZone() })
    if (searchQuery) p.append('query', searchQuery)
    if (dateFrom) p.append('startDate', dateFrom)
    if (dateTo) p.append('endDate', `${dateTo}T23:59:59`)
    fetch(`/api/universal/receipts/groups?${p}`)
      .then(r => r.json().then(j => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (!live) return
        if (!ok) throw new Error(j?.error || 'Could not group the receipts')
        setGroups(j.groups || [])
        setGroupSummary(j.summary || null)
      })
      .catch(e => { if (live) setGroupsError(e.message) })
      .finally(() => { if (live) setGroupsLoading(false) })
    return () => { live = false }
  }, [businessId, groupBy, searchQuery, dateFrom, dateTo])

  function changeGroupBy(v: string) {
    try { localStorage.setItem(GROUP_BY_STORAGE, v) } catch { /* no storage */ }
    groupRef.current = null
    setOpenGroup(null)
    setGroupByState(v)
    clearSelection()
    if (!v) {
      // back to the normal list
      setCurrentPage(1)
      fetchReceipts(searchQuery, 0)
    }
  }

  // Opens a group (closing the open one), or closes the open one
  function toggleGroup(key: string) {
    clearSelection()
    if (openGroup === key) {
      groupRef.current = null
      setOpenGroup(null)
      return
    }
    groupRef.current = { by: groupBy, key }
    setOpenGroup(key)
    setCurrentPage(1)
    fetchReceipts(searchQuery, 0)
  }
  const openGroupIndex = groups ? groups.findIndex(g => g.key === openGroup) : -1
  const maxGroupTotal = groups && groups.length ? Math.max(...groups.map(g => g.total)) : 0
  // the open group's highest receipt, highlighted in its list
  const topReceiptId = openGroupIndex >= 0 ? groups![openGroupIndex].top?.id ?? null : null

  // Handle receipt click
  const handleReceiptClick = (receiptId: string) => {
    setSelectedReceiptId(receiptId)
    setShowDetailModal(true)
  }

  // Fetch order details and open cancel modal directly
  const handleCancelClick = useCallback(async (receiptId: string) => {
    setCancelError(null)
    setCancelLoading(receiptId)
    try {
      const res = await fetch(`/api/universal/receipts/${receiptId}`)
      const data = await res.json()
      if (!res.ok) { setCancelError(data.error || 'Failed to load order'); return }
      const order = data.order
      const isEcocash = (order.paymentMethod || '').toUpperCase() === 'ECOCASH'
        || !!(order.ecocashTransactionCode)
      const ecocashFee = isEcocash ? Number(order.ecocashFeeAmount ?? 0) : 0
      setCancelBusinessId(order.businessId || '')
      setCancelTarget({
        orderId: order.id,
        orderNumber: order.orderNumber,
        totalAmount: Number(order.totalAmount),
        paymentMethod: order.paymentMethod || 'CASH',
        createdAt: order.createdAt,
        isEcocash,
        grossAmount: isEcocash ? Number(order.totalAmount) : undefined,
        feeDeducted: isEcocash ? ecocashFee : undefined,
        refundAmount: isEcocash ? Number(order.totalAmount) - ecocashFee : Number(order.totalAmount),
      })
    } catch { setCancelError('Connection error') } finally { setCancelLoading(null) }
  }, [])

  // Handle cross-business selection
  const handleCrossBusinessSelect = (result: any) => {
    setShowCrossBusinessAlert(false)
    if (result.orders && result.orders.length > 0) {
      const firstOrder = result.orders[0]
      handleReceiptClick(firstOrder.id)
    }
  }

  // Format currency
  const formatCurrency = (amount: number | string) => {
    const num = typeof amount === 'string' ? parseFloat(amount) : amount
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
    }).format(num)
  }

  // Returns true if the order was placed today (local date)
  const isSameDayOrder = (createdAt: string) => {
    const d = new Date(createdAt)
    const t = new Date()
    return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate()
  }

  // Format date — server time shows UTC, local shows workstation timezone
  const formatDate = (dateString: string) => {
    const date = new Date(dateString)
    if (useServerTime) {
      return date.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC',
      }) + ' UTC'
    }
    return date.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  const canReassign = !!businessId && (
    isSystemAdmin ||
    hasPermissionInBusiness('canCloseBooks', businessId) ||
    hasPermissionInBusiness('canAccessFinancialData', businessId)
  )

  const toggleSelected = (id: string) => {
    setSelectAllFilterActive(false)
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAllLoaded = () => {
    setSelectAllFilterActive(false)
    setSelectedIds(prev => {
      if (prev.size === receipts.length) return new Set()
      return new Set(receipts.map(r => r.id))
    })
  }

  const clearSelection = () => {
    setSelectedIds(new Set())
    setSelectAllFilterActive(false)
  }

  const handleReassignComplete = (result: ReassignResult) => {
    const reassignedSet = new Set(result.reassigned)
    if (reassignedSet.size > 0) {
      setCurrentPage(1)
      fetchReceipts(searchQuery, 0, dateFrom, dateTo)
    }
    clearSelection()
  }

  const selectionCount = selectAllFilterActive ? (pagination?.total ?? 0) : selectedIds.size

  if (status === 'loading') {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-gray-600">Loading...</div>
      </div>
    )
  }

  if (!session) {
    router.push('/auth/signin')
    return null
  }

  return (
    <ContentLayout title="Receipt History" subtitle="Search and reprint past receipts">
      <div className="max-w-6xl mx-auto">

        {/* Search + Date Filters — sticky so it and the table header below
            stay glued together as one unit while scrolling. Sticks to the
            WINDOW (not a bounded local scrollbox — that pattern has proven
            fragile: it can drift out from under the fixed nav during normal
            page scroll, and any overflow-x-auto ancestor silently traps the
            sticky computation inside itself per the CSS overflow-axis-
            coupling rule). */}
        <div ref={filtersRef} className="sticky top-14 sm:top-16 z-20 bg-background pt-3 pb-2 space-y-3">
        <ListSearchFilterBar
          key={filterResetKey}
          onSearchChange={handleSearch}
          searchLoading={loading}
          searchPlaceholder="Search by receipt #, customer, salesperson, item, or notes..."
          searchHint={(rawQuery) =>
            rawQuery.length < 4 ? (
              <p>Type at least 4 characters to search</p>
            ) : (
              <p>
                Searching current business...
                {rawQuery.match(/^\d{8}/) && ' (Will search other businesses if not found)'}
              </p>
            )
          }
          extraFilters={
            (searchQuery || !allTime) && (
              <button
                onClick={clearAllFilters}
                className="px-3 py-1.5 text-xs font-medium text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 border border-gray-300 dark:border-gray-600 rounded-lg whitespace-nowrap"
              >
                ↺ Clear Filters
              </button>
            )
          }
        />
        {/* Date range — the standard collapsed-by-default selector used
            throughout the app, replacing this page's old bespoke preset row. */}
        <div className="flex flex-wrap sm:flex-nowrap items-start gap-2">
          <div className="flex-1 min-w-0">
            <DateRangeSelector
              value={dateRange}
              onChange={handleDateRangeChange}
              showAllTime
              allTime={allTime}
              onAllTimeChange={handleAllTimeChange}
            />
          </div>
          {/* MBM-359: Group by (financial users only) */}
          {canGroup && <label className="w-full sm:w-auto flex items-center gap-2 px-3 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm text-gray-700 dark:text-gray-300 whitespace-nowrap">
            Group by
            <select value={groupBy} onChange={e => changeGroupBy(e.target.value)}
              className="flex-1 sm:flex-none border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100">
              {GROUP_BY_OPTIONS.map(([k, label]) => <option key={k} value={k} className="bg-white text-gray-900 dark:bg-gray-800 dark:text-gray-100">{label}</option>)}
            </select>
          </label>}
        </div>
        </div>

        {/* MBM-359: grouped — one row per group; the open group's receipts
            (the normal list below) are placed right under its row with CSS
            order, so the list code is shared with the ungrouped view */}
        <div className="flex flex-col">
        {groupBy && (
          <div style={{ order: -1 }} className="mb-2">
            {groupsLoading && <p className="py-4 text-sm text-gray-500 dark:text-gray-400">Grouping…</p>}
            {groupsError && <p className="py-4 text-sm text-red-600 dark:text-red-400">{groupsError}</p>}
            {!groupsLoading && groups && groups.length === 0 && (
              <p className="py-6 text-center text-sm text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-800 rounded-lg shadow">No receipts found</p>
            )}
            {!groupsLoading && groupSummary && groups && groups.length > 0 && (
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800">
                <span className="text-sm text-gray-700 dark:text-gray-300">
                  {groupSummary.count} receipt{groupSummary.count === 1 ? '' : 's'} in {groups.length} group{groups.length === 1 ? '' : 's'} · avg {money(groupSummary.average)}
                  {groupSummary.cancelled > 0 && <span className="text-red-600 dark:text-red-400"> · {groupSummary.cancelled} cancelled (not in totals)</span>}
                </span>
                <span className="text-lg font-bold text-gray-900 dark:text-white">Total <span className="text-green-700 dark:text-green-400">{money(groupSummary.total)}</span></span>
              </div>
            )}
          </div>
        )}
        {groupBy && !groupsLoading && groups?.map((g, i) => (
          <div key={g.key} role="button" tabIndex={0} onClick={() => toggleGroup(g.key)} aria-expanded={openGroup === g.key}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGroup(g.key) } }}
            style={{ order: i * 2 }}
            className={`w-full text-left mb-2 px-4 py-3 rounded-lg shadow transition-colors ${openGroup === g.key
              ? 'bg-blue-600 text-white'
              : 'bg-white dark:bg-gray-800 hover:bg-blue-50 dark:hover:bg-gray-700'}`}>
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 min-w-0">
                <span className="shrink-0">{openGroup === g.key ? '▾' : '▸'}</span>
                <span className={`font-semibold truncate ${openGroup === g.key ? '' : 'text-gray-900 dark:text-white'}`}>{g.label}</span>
              </span>
              <span className={`font-bold whitespace-nowrap ${openGroup === g.key ? 'text-green-200' : 'text-green-700 dark:text-green-400'}`}>{money(g.total)}</span>
            </div>
            <div className={`mt-0.5 flex flex-wrap gap-x-2 text-xs ${openGroup === g.key ? 'text-blue-100' : 'text-gray-500 dark:text-gray-400'}`}>
              <span>{g.count} receipt{g.count === 1 ? '' : 's'}</span>
              <span>· avg {money(g.average)}</span>
              {g.cancelled > 0 && <span className={openGroup === g.key ? '' : 'text-red-600 dark:text-red-400'}>· {g.cancelled} cancelled</span>}
              {/* the highest receipt: opens it without opening the group */}
              {g.top && (
                <button type="button" title="Open the highest receipt"
                  onClick={e => { e.stopPropagation(); handleReceiptClick(g.top!.id) }}
                  className={`underline decoration-dotted underline-offset-2 ${openGroup === g.key ? 'text-white hover:text-blue-100' : 'text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300'}`}>
                  · ⭐ highest {g.top.orderNumber}{' '}
                  <span className={`font-semibold ${openGroup === g.key ? 'text-green-200' : 'text-green-700 dark:text-green-400'}`}>{money(g.top.amount)}</span>
                </button>
              )}
            </div>
            {/* this group's total against the biggest one */}
            <div className={`mt-1.5 h-1.5 rounded-full ${openGroup === g.key ? 'bg-blue-400' : 'bg-gray-100 dark:bg-gray-700'}`}>
              <div className={`h-1.5 rounded-full ${openGroup === g.key ? 'bg-white' : 'bg-blue-500'}`}
                style={{ width: `${maxGroupTotal > 0 ? Math.max(2, (g.total / maxGroupTotal) * 100) : 0}%` }} />
            </div>
          </div>
        ))}
        <div style={groupBy ? { order: openGroupIndex * 2 + 1 } : undefined}
          className={groupBy ? (openGroupIndex < 0 ? 'hidden' : 'mb-3 ml-2 sm:ml-4 pl-2 border-l-2 border-blue-500') : ''}>

        {/* Error Message */}
        {error && (
          <div className="mb-6 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <p className="text-red-800 dark:text-red-200">{error}</p>
          </div>
        )}

        {/* Loading State */}
        {loading && (
          <div className="flex justify-center py-12">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
          </div>
        )}

        {/* Bulk selection action bar */}
        {canReassign && (selectedIds.size > 0 || selectAllFilterActive) && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
            <div className="text-sm text-blue-800 dark:text-blue-300">
              <span className="font-semibold">{selectionCount}</span> sale{selectionCount === 1 ? '' : 's'} selected
              {!selectAllFilterActive && !groupBy && pagination && pagination.total > receipts.length && selectedIds.size === receipts.length && (
                <button
                  onClick={() => setSelectAllFilterActive(true)}
                  className="ml-2 text-blue-600 dark:text-blue-400 hover:underline font-medium"
                >
                  Select all {pagination.total} matching current filter
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={clearSelection}
                className="px-3 py-1.5 text-xs font-medium text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-white"
              >
                Clear selection
              </button>
              <button
                onClick={() => {
                  if (selectAllFilterActive) {
                    setReassignTarget({
                      filter: { query: searchQuery || undefined, startDate: dateFrom || undefined, endDate: dateTo || undefined },
                      count: pagination?.total ?? 0,
                    })
                  } else {
                    setReassignTarget({ orderIds: Array.from(selectedIds), count: selectedIds.size })
                  }
                }}
                className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg"
              >
                Reassign Salesperson
              </button>
            </div>
          </div>
        )}

        {/* Receipts List */}
        {!loading && receipts.length > 0 && (
          <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg">
            {/* Mobile card list (MBM-299 responsive-reports template — see
                src/app/inventory/reports/pricing-exceptions/page.tsx). No
                sticky column-header row here — that's what was cutting off
                and letting rows scroll behind it on narrow screens; a card
                list doesn't need one. */}
            <div className="sm:hidden divide-y divide-gray-200 dark:divide-gray-700">
              {receipts.map((receipt) => (
                <div
                  key={receipt.id}
                  onClick={() => handleReceiptClick(receipt.id)}
                  className={`p-3 space-y-2 cursor-pointer transition-colors ${receipt.id === topReceiptId ? 'ring-2 ring-inset ring-amber-400 ' : ''}${
                    receipt.cancellationOutcome === 'CANCELLED'
                      ? 'bg-red-50 dark:bg-red-900/10'
                      : receipt.cancellationOutcome === 'DENIED'
                      ? 'bg-orange-50 dark:bg-orange-900/10'
                      : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      {canReassign && (
                        <input
                          type="checkbox"
                          checked={selectedIds.has(receipt.id)}
                          onChange={() => toggleSelected(receipt.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-1 rounded border-gray-300 dark:border-gray-600 shrink-0"
                        />
                      )}
                      <span className="font-medium text-gray-900 dark:text-white">{receipt.orderNumber}</span>
                    </div>
                    <span
                      className={`shrink-0 px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${
                        receipt.status === 'COMPLETED'
                          ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400'
                          : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400'
                      }`}
                    >
                      {receipt.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                    <div>
                      <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Customer</p>
                      <p className="text-gray-600 dark:text-gray-300">{receipt.customerName}</p>
                      {receipt.customerPhone && receipt.customerName !== 'Walk-in Customer' && (
                        <p className="text-xs text-gray-400 dark:text-gray-500">{receipt.customerPhone}</p>
                      )}
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Salesperson</p>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-gray-600 dark:text-gray-300">{receipt.salespersonName || '-'}</span>
                        <ReassignmentHistoryBadge history={receipt.reassignmentHistory} />
                      </div>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Payment</p>
                      <p className="text-gray-600 dark:text-gray-300">
                        {receipt.paymentMethod
                          ? receipt.paymentMethod.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
                          : '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Date</p>
                      <p className="text-gray-600 dark:text-gray-300">{formatDate(receipt.createdAt)}</p>
                    </div>
                    <div className="col-span-2">
                      <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Amount</p>
                      <p className="font-semibold text-gray-900 dark:text-white">{formatCurrency(receipt.totalAmount)}</p>
                      {receipt.cancellationOutcome === 'CANCELLED' && receipt.refundAmount != null && (
                        <p className="text-xs text-red-600 dark:text-red-400 font-normal">Refunded: {formatCurrency(receipt.refundAmount)}</p>
                      )}
                      {receipt.mealProgram && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 font-normal">🍱 Meal Program</p>
                      )}
                      {!receipt.mealProgram && receipt.rewardCouponCode && (
                        <p className="text-xs text-green-600 dark:text-green-400 font-normal">🎁 {receipt.rewardCouponCode}</p>
                      )}
                      {!receipt.mealProgram && !receipt.rewardCouponCode && receipt.discountAmount > 0 && (
                        <p className="text-xs text-green-600 dark:text-green-400 font-normal">-{formatCurrency(receipt.discountAmount)} discount</p>
                      )}
                      {receipt.hasCombo && (
                        <span className="inline-flex items-center gap-0.5 mt-0.5 bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 px-1.5 py-0.5 rounded text-xs font-semibold">
                          ✦ Combo
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Items — most expensive first (server-sorted). Shows the
                      top 2 inline; anything beyond that sits behind a
                      dotted "+N more" toggle so the card doesn't grow
                      unbounded for large receipts. */}
                  {receipt.items && receipt.items.length > 0 && (() => {
                    const VISIBLE = 2
                    const visible = receipt.items.slice(0, VISIBLE)
                    const rest = receipt.items.slice(VISIBLE)
                    const isExpanded = expandedItemsIds.has(receipt.id)
                    const ItemRow = ({ item }: { item: ReceiptPreviewItem }) => (
                      <div className="text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <ItemThumb url={item.imageUrl} />
                          <span className={`flex-1 min-w-0 truncate ${item.notIssued ? 'text-red-600 dark:text-red-400' : 'text-gray-600 dark:text-gray-300'}`}>
                            {item.name} <span className="text-gray-400 dark:text-gray-500">×{item.quantity}</span>
                            {item.notIssued && ' — WiFi not issued, not charged'}
                          </span>
                          <span className="text-gray-700 dark:text-gray-300 shrink-0">{formatCurrency(item.totalPrice)}</span>
                        </div>
                        {/* MBM-338: WiFi codes, copyable (no hover on touch screens) */}
                        {(item.wifiCodes ?? []).map(c => (
                          <div key={c} className="flex items-center gap-2 mt-0.5" onClick={(e) => e.stopPropagation()}>
                            <WifiCodePill code={c} />
                            <CopyButton text={c} />
                          </div>
                        ))}
                      </div>
                    )
                    return (
                      <div className="space-y-1 pt-1 border-t border-dashed border-gray-200 dark:border-gray-700">
                        {visible.map((item, i) => <ItemRow key={i} item={item} />)}
                        {rest.length > 0 && (
                          <>
                            {isExpanded && rest.map((item, i) => <ItemRow key={`rest-${i}`} item={item} />)}
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); toggleItemsExpanded(receipt.id) }}
                              className="text-xs text-blue-600 dark:text-blue-400 border border-dashed border-blue-300 dark:border-blue-700 rounded px-2 py-0.5 mt-0.5"
                            >
                              {isExpanded ? '▲ Show less' : `⋯ +${rest.length} more item${rest.length === 1 ? '' : 's'}`}
                            </button>
                          </>
                        )}
                      </div>
                    )
                  })()}

                  {(receipt.cancellationOutcome || (receipt.status === 'COMPLETED' && isSameDayOrder(receipt.createdAt)) || canReassign) && (
                    <div className="flex items-center gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
                      {receipt.cancellationOutcome === 'CANCELLED' ? (
                        <span className="px-2 py-1 text-xs font-medium text-red-700 bg-red-100 dark:bg-red-900/30 dark:text-red-400 rounded-lg">
                          Refunded
                        </span>
                      ) : receipt.cancellationOutcome === 'DENIED' ? (
                        <span className="px-2 py-1 text-xs font-medium text-orange-700 bg-orange-100 dark:bg-orange-900/30 dark:text-orange-400 rounded-lg">
                          Denied
                        </span>
                      ) : receipt.status === 'COMPLETED' && isSameDayOrder(receipt.createdAt) ? (
                        <button
                          onClick={() => handleCancelClick(receipt.id)}
                          disabled={cancelLoading === receipt.id}
                          className="px-3 py-1 text-xs font-medium text-red-600 border border-red-300 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
                        >
                          {cancelLoading === receipt.id ? '…' : 'Cancel / Refund'}
                        </button>
                      ) : null}
                      {canReassign && (
                        <button
                          onClick={() => setReassignTarget({ orderIds: [receipt.id], count: 1 })}
                          className="px-3 py-1 text-xs font-medium text-blue-600 border border-blue-300 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
                        >
                          Reassign
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* No overflow-x-auto here on purpose. An explicit overflow-y-visible
                was tried to decouple it from overflow-x-auto's axis-coupling
                (the CSS rule that silently forces computed overflow-y to
                'auto' whenever overflow-x isn't 'visible'), but that rule
                triggers off the COMPUTED value, not whether overflow-y was
                explicitly declared — so overflow-y: visible still gets
                forced to auto, this div still becomes the sticky containing
                block instead of the window, and the <thead> below still
                sticks at the wrong point mid-list instead of the top. The
                desktop columns already fit without horizontal scrolling
                (mobile has its own card list above, sm:hidden), so the fix
                is to not set overflow-x here at all — if a very narrow
                desktop window ever does need it, the page itself scrolls
                horizontally, which doesn't break sticky (that's a Y-axis
                concern). */}
            <div className="hidden sm:block">
            {/* border-separate (not the default border-collapse from Tailwind's
                preflight) — border-collapse breaks paint/stacking order for a
                sticky <thead>, letting scrolled-past rows render visually
                above it despite its opaque bg-* class. */}
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 border-separate border-spacing-0">
              <thead
                className="bg-gray-50 dark:bg-gray-900 sticky z-10 top-[calc(3.5rem+var(--filters-h,0px))] sm:top-[calc(4rem+var(--filters-h,0px))]"
                style={{ ['--filters-h' as any]: `${filtersHeight}px` }}
              >
                <tr>
                  {canReassign && (
                    <th className="px-3 py-3 text-left w-8">
                      <input
                        type="checkbox"
                        checked={receipts.length > 0 && selectedIds.size === receipts.length}
                        onChange={toggleSelectAllLoaded}
                        onClick={(e) => e.stopPropagation()}
                        className="rounded border-gray-300 dark:border-gray-600"
                      />
                    </th>
                  )}
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Receipt #
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Customer
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Items
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Payment
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Amount
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Date
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
                {receipts.map((receipt) => (
                  <tr
                    key={receipt.id}
                    onClick={() => handleReceiptClick(receipt.id)}
                    onMouseEnter={(e) => onRowEnter(receipt.id, e)}
                    onMouseLeave={onRowLeave}
                    className={`cursor-pointer transition-colors ${receipt.id === topReceiptId ? 'bg-amber-50 dark:bg-amber-900/20 outline outline-2 -outline-offset-2 outline-amber-400 ' : ''}${
                      receipt.cancellationOutcome === 'CANCELLED'
                        ? 'bg-red-50 dark:bg-red-900/10 hover:bg-red-100 dark:hover:bg-red-900/20'
                        : receipt.cancellationOutcome === 'DENIED'
                        ? 'bg-orange-50 dark:bg-orange-900/10 hover:bg-orange-100 dark:hover:bg-orange-900/20'
                        : 'hover:bg-gray-50 dark:hover:bg-gray-700'
                    }`}
                  >
                    {canReassign && (
                      <td className="px-3 py-4 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(receipt.id)}
                          onChange={() => toggleSelected(receipt.id)}
                          className="rounded border-gray-300 dark:border-gray-600"
                        />
                      </td>
                    )}
                    <td data-receipt-no className="px-3 py-4 whitespace-nowrap text-sm font-medium text-gray-900 dark:text-white">
                      {receipt.orderNumber}
                      {receipt.id === topReceiptId && <span className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-400 text-gray-900" title="The highest receipt in this group">⭐ HIGHEST</span>}
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 dark:text-gray-300">
                      <div>{receipt.customerName}</div>
                      {receipt.customerPhone && receipt.customerName !== 'Walk-in Customer' && (
                        <div className="text-xs text-gray-400 dark:text-gray-500">{receipt.customerPhone}</div>
                      )}
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 dark:text-gray-300">
                      {/* MBM-338: what was sold (WiFi code shown); the salesperson is in the hover card */}
                      <ReceiptItemsCell items={receipt.items} />
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 dark:text-gray-300">
                      {receipt.paymentMethod
                        ? receipt.paymentMethod.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
                        : '-'}
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap text-sm font-semibold text-gray-900 dark:text-white">
                      <div>{formatCurrency(receipt.totalAmount)}</div>
                      {receipt.cancellationOutcome === 'CANCELLED' && receipt.refundAmount != null && (
                        <div className="text-xs text-red-600 dark:text-red-400 font-normal">
                          Refunded: {formatCurrency(receipt.refundAmount)}
                        </div>
                      )}
                      {receipt.mealProgram && (
                        <div className="text-xs text-amber-600 dark:text-amber-400 font-normal">🍱 Meal Program</div>
                      )}
                      {!receipt.mealProgram && receipt.rewardCouponCode && (
                        <div className="text-xs text-green-600 dark:text-green-400 font-normal">🎁 {receipt.rewardCouponCode}</div>
                      )}
                      {!receipt.mealProgram && !receipt.rewardCouponCode && receipt.discountAmount > 0 && (
                        <div className="text-xs text-green-600 dark:text-green-400 font-normal">-{formatCurrency(receipt.discountAmount)} discount</div>
                      )}
                      {receipt.hasCombo && (
                        <div className="text-xs font-normal mt-0.5">
                          <span className="inline-flex items-center gap-0.5 bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 px-1.5 py-0.5 rounded font-semibold">
                            ✦ Combo
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-600 dark:text-gray-300">
                      {formatDate(receipt.createdAt)}
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap">
                      <span
                        className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${
                          receipt.status === 'COMPLETED'
                            ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400'
                            : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400'
                        }`}
                      >
                        {receipt.status}
                      </span>
                    </td>
                    <td className="px-3 py-4 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-2">
                        {receipt.cancellationOutcome === 'CANCELLED' ? (
                          <span className="px-2 py-1 text-xs font-medium text-red-700 bg-red-100 dark:bg-red-900/30 dark:text-red-400 rounded-lg">
                            Refunded
                          </span>
                        ) : receipt.cancellationOutcome === 'DENIED' ? (
                          <span className="px-2 py-1 text-xs font-medium text-orange-700 bg-orange-100 dark:bg-orange-900/30 dark:text-orange-400 rounded-lg">
                            Denied
                          </span>
                        ) : receipt.status === 'COMPLETED' && isSameDayOrder(receipt.createdAt) ? (
                          <button
                            onClick={() => handleCancelClick(receipt.id)}
                            disabled={cancelLoading === receipt.id}
                            className="px-3 py-1 text-xs font-medium text-red-600 border border-red-300 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
                          >
                            {cancelLoading === receipt.id ? '…' : 'Cancel / Refund'}
                          </button>
                        ) : null}
                        {canReassign && (
                          <button
                            onClick={() => setReassignTarget({ orderIds: [receipt.id], count: 1 })}
                            className="px-3 py-1 text-xs font-medium text-blue-600 border border-blue-300 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
                          >
                            Reassign
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                <TableFillerRows
                  count={pagination ? Math.min(pageSize, pagination.total) - receipts.length : 0}
                  colSpan={8 + (canReassign ? 1 : 0)}
                  cellClassName="px-3 py-4 h-[65px]"
                />
              </tbody>
            </table>
            </div>

            {/* Pagination */}
            {pagination && (
              <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700">
                <Pagination
                  currentPage={currentPage}
                  totalPages={Math.max(1, Math.ceil(pagination.total / pageSize))}
                  totalItems={pagination.total}
                  pageSize={pageSize}
                  onPageChange={handlePageChange}
                  loading={loading}
                  pageSizeOptions={PAGE_SIZE_OPTIONS}
                  onPageSizeChange={setLocalPageSize}
                  isPageSizeOverridden={isPageSizeOverridden}
                  onResetPageSize={resetPageSizeToDefault}
                />
              </div>
            )}
          </div>
        )}

        {/* Empty State */}
        {!loading && receipts.length === 0 && !error && (
          <div className="text-center py-12 bg-white dark:bg-gray-800 rounded-lg shadow">
            <svg
              className="mx-auto h-12 w-12 text-gray-400"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
              />
            </svg>
            <h3 className="mt-2 text-sm font-medium text-gray-900 dark:text-white">
              No receipts found
            </h3>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              {searchQuery
                ? 'Try a different search term'
                : 'Start by creating an order'}
            </p>
          </div>
        )}
        </div>
        </div>
      </div>

      {/* Cancel error toast */}
      {cancelError && (
        <div className="fixed bottom-4 right-4 z-[200] bg-red-600 text-white px-4 py-2 rounded-lg text-sm shadow-lg">
          {cancelError}
          <button onClick={() => setCancelError(null)} className="ml-2 font-bold">×</button>
        </div>
      )}

      {/* Manager Override / Cancel modal */}
      {cancelTarget && (
        <ManagerOverrideModal
          order={cancelTarget}
          businessId={cancelBusinessId}
          onApproved={async (managerId, _managerName, finalRefundAmount, staffReason) => {
            try {
              const res = await fetch(`/api/orders/${cancelTarget.orderId}/cancel`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ managerId, staffReason, finalRefundAmount, businessId: cancelBusinessId }),
              })
              const data = await res.json()
              if (!res.ok) { setCancelError(data.error || 'Could not cancel order'); setCancelTarget(null); return }
              setReceipts(prev => prev.map(r =>
                r.id === cancelTarget.orderId
                  ? { ...r, status: 'CANCELLED', cancellationOutcome: 'CANCELLED', refundAmount: finalRefundAmount }
                  : r
              ))
              setCancelTarget(null)
            } catch { setCancelError('Connection error'); setCancelTarget(null) }
          }}
          onAborted={() => setCancelTarget(null)}
        />
      )}

      {/* Modals */}
      {showDetailModal && selectedReceiptId && (
        <ReceiptDetailModal
          receiptId={selectedReceiptId}
          onClose={() => {
            setShowDetailModal(false)
            setSelectedReceiptId(null)
          }}
        />
      )}

      {showCrossBusinessAlert && crossBusinessResults.length > 0 && (
        <CrossBusinessAlert
          results={crossBusinessResults}
          onSelect={handleCrossBusinessSelect}
          onClose={() => setShowCrossBusinessAlert(false)}
        />
      )}

      {/* MBM-338: row hover card */}
      {hover && typeof document !== 'undefined' && (() => {
        const r = receipts.find(x => x.id === hover.id)
        if (!r) return null
        return createPortal(
          <div
            ref={hoverCardRef}
            className={`fixed z-50 pl-1 ${hoverPos?.maxHeight ? 'overflow-y-auto' : ''}`}
            // hidden until measured so it never flashes in the wrong place
            style={{ top: hoverPos?.top ?? 0, left: hover.left, maxHeight: hoverPos?.maxHeight, visibility: hoverPos ? 'visible' : 'hidden' }}
            onMouseEnter={clearHoverTimer}
            onMouseLeave={onRowLeave}
          >
            <ReceiptHoverCard
              orderNumber={r.orderNumber}
              items={r.items}
              total={Number(r.totalAmount)}
              payment={r.paymentMethod ? r.paymentMethod.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : '—'}
              salesperson={r.salespersonName}
              salespersonExtra={<ReassignmentHistoryBadge history={r.reassignmentHistory} />}
              date={formatDate(r.createdAt)}
              directWifiSale={r.directWifiSale}
            />
          </div>,
          document.body
        )
      })()}

      {reassignTarget && businessId && (
        <ReassignSalespersonModal
          businessId={businessId}
          orderIds={reassignTarget.orderIds}
          filter={reassignTarget.filter}
          targetCount={reassignTarget.count}
          onClose={() => setReassignTarget(null)}
          onComplete={handleReassignComplete}
        />
      )}
    </ContentLayout>
  )
}
