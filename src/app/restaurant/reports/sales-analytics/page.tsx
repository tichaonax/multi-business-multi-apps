'use client'


// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';
import { useState, useEffect, useCallback } from 'react'
import { backPath } from '@/lib/nav-trail' // MBM-368
import { useSearchParams, useRouter } from 'next/navigation'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { formatDateByFormat } from '@/lib/country-codes'
import { useDateFormat } from '@/contexts/settings-context'
import Link from 'next/link'
import { DateRangeSelector, DateRange } from '@/components/reports/date-range-selector'
import { getLocalDateString } from '@/lib/utils'
import { SalesSummaryCards } from '@/components/reports/sales-summary-cards'
import { TopPerformersCards } from '@/components/reports/top-performers-cards'
import { DailySalesLineChart } from '@/components/reports/daily-sales-line-chart'
import { SalesBreakdownCharts } from '@/components/reports/sales-breakdown-charts'
import { ItemInsightsPanel } from '@/components/inventory/item-insights-panel'

interface SalesAnalyticsData {
  summary: {
    totalSales: number
    totalTax: number
    averageOrderValue: number
    totalOrders: number
    totalExpenses: number
    grossMargin: number
    // MBM-319: incurred-basis expenses for restaurants
    incurredBasis?: boolean
    totalPaymentsMade?: number
    unpaidOutstanding?: number
  }
  topProducts: {
    byUnits: Array<{ productName: string; emoji: string; unitsSold: number }>
    byRevenue: Array<{ productName: string; emoji: string; revenue: number }>
  }
  topCategories: Array<{ categoryPath: string; emoji: string; revenue: number }>
  topSalesReps: Array<{ employeeName: string; revenue: number }>
  dailySales: Array<{ date: string; sales: number; orderCount: number; expenses?: number }>
  productBreakdown: Array<{ productId?: string; productName: string; emoji: string; revenue: number; percentage: number }>
  categoryBreakdown: Array<{ categoryPath: string; emoji: string; revenue: number; percentage: number }>
  salesRepBreakdown: Array<{ employeeName: string; revenue: number; percentage: number }>
  paymentMethodBreakdown?: Record<string, { count: number; total: number }>
}

export default function RestaurantSalesAnalytics() {
  const { currentBusinessId, currentBusiness } = useBusinessPermissionsContext()
  const router = useRouter()
  const dateFormat = useDateFormat()
  const businessType = currentBusiness?.businessType || 'restaurant'

  // Initialize date range from URL params (drill-down links) or default month to date (MBM-345)
  const searchParams = useSearchParams()
  const getInitialDateRange = (): DateRange => {
    const spStart = searchParams.get('startDate')
    const spEnd   = searchParams.get('endDate')
    if (spStart && spEnd) {
      const start = new Date(spStart + 'T00:00:00')
      const end   = new Date(spEnd   + 'T00:00:00')
      if (!isNaN(start.getTime()) && !isNaN(end.getTime())) return { start, end }
    }
    const end = new Date()
    const start = new Date()
    start.setDate(1); start.setHours(0, 0, 0, 0) /* MBM-345: month to date */
    return { start, end }
  }

  const [dateRange, setDateRange] = useState<DateRange>(getInitialDateRange())
  const [allTime, setAllTime] = useState(false)
  const [data, setData] = useState<SalesAnalyticsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [insightsTarget, setInsightsTarget] = useState<{ productId: string; productName: string } | null>(null)
  const [eodSummary, setEodSummary] = useState<{ reportCount: number; totalExpectedCash: number; totalCashCounted: number; totalVariance: number; reportsWithVariance: number } | null>(null)

  // Lifted state — survives child remounts
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null)
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear())
  const [chartGroupBy, setChartGroupBy] = useState<'daily' | 'monthly'>(() => {
    if (typeof window !== 'undefined') {
      const stored = sessionStorage.getItem('sales-chart-groupby')
      return stored === 'monthly' ? 'monthly' : 'daily'
    }
    return 'daily'
  })

  function handleGroupByChange(g: 'daily' | 'monthly') {
    setChartGroupBy(g)
    if (typeof window !== 'undefined') sessionStorage.setItem('sales-chart-groupby', g)
  }

  useEffect(() => {
    if (currentBusinessId) {
      loadAnalytics()
    }
  }, [currentBusinessId, dateRange, allTime])

  const loadAnalytics = async () => {
    if (!currentBusinessId) return

    try {
      setLoading(true)

      const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)
      let analyticsUrl: string
      let eodUrl: string

      if (allTime) {
        analyticsUrl = `/api/business/${currentBusinessId}/sales-analytics?allTime=true&timezone=${tz}`
        eodUrl = `/api/reports/eod-summary?businessId=${currentBusinessId}&allTime=true`
      } else {
        const startDate = getLocalDateString(dateRange.start)
        const endDate = getLocalDateString(dateRange.end)
        analyticsUrl = `/api/business/${currentBusinessId}/sales-analytics?startDate=${startDate}&endDate=${endDate}&timezone=${tz}`
        eodUrl = `/api/reports/eod-summary?businessId=${currentBusinessId}&startDate=${startDate}&endDate=${endDate}`
      }

      const [response, eodResponse] = await Promise.all([
        fetch(analyticsUrl),
        fetch(eodUrl),
      ])

      if (eodResponse.ok) {
        const eodResult = await eodResponse.json()
        if (eodResult.success) setEodSummary(eodResult)
      }

      if (response.ok) {
        const result = await response.json()
        if (result.success) {
          setData(result)
        }
      }
    } catch (error) {
      console.error('Failed to load sales analytics:', error)
    } finally {
      setLoading(false)
    }
  }

  const formattedStartDate = formatDateByFormat(getLocalDateString(dateRange.start), dateFormat)
  const formattedEndDate = formatDateByFormat(getLocalDateString(dateRange.end), dateFormat)

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 p-4">
      {/* Navigation */}
      <div className="mb-6 flex gap-3 no-print">
        <button
          onClick={() => router.push(backPath())}
          className="px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors"
        >
          ← Back
        </button>
        <Link
          href={`/${businessType}/reports`}
          className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
        >
          ← Back to Reports
        </Link>
      </div>

      {/* Header */}
      <div className="max-w-7xl mx-auto mb-6">
        <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-2">
          📊 Sales Analytics Dashboard
        </h1>
        <p className="text-gray-600 dark:text-gray-400">
          Comprehensive sales analysis and performance metrics
        </p>
      </div>

      <div className="max-w-7xl mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Left Sidebar */}
          <div className="lg:col-span-1 space-y-6">
            {/* Period Selector */}
            <div className="bg-pink-100 dark:bg-pink-900/20 border-2 border-pink-300 dark:border-pink-800 rounded-lg p-4">
              <h2 className="text-lg font-bold text-pink-900 dark:text-pink-300 mb-4">
                Sales Dashboard
              </h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-sm font-semibold text-pink-800 dark:text-pink-400 mb-1">
                    Enter Period
                  </label>
                  <div className="space-y-2">
                    <div>
                      <span className="text-xs text-pink-700 dark:text-pink-500">Start Date</span>
                      <p className="text-sm font-medium text-pink-900 dark:text-pink-300">
                        {allTime ? 'All time' : formattedStartDate}
                      </p>
                    </div>
                    <div>
                      <span className="text-xs text-pink-700 dark:text-pink-500">End Date</span>
                      <p className="text-sm font-medium text-pink-900 dark:text-pink-300">
                        {allTime ? '—' : formattedEndDate}
                      </p>
                    </div>
                  </div>
                </div>
                <DateRangeSelector
                  value={dateRange}
                  onChange={(r) => { setAllTime(false); setDateRange(r) }}
                  showAllTime
                  allTime={allTime}
                  onAllTimeChange={setAllTime}
                  selectedMonth={selectedMonth}
                  selectedYear={selectedYear}
                  onMonthYearChange={(m, y) => { setSelectedMonth(m); setSelectedYear(y) }}
                />
              </div>
            </div>

            {/* Summary Cards */}
            {data && (
              <SalesSummaryCards
                totalSales={data.summary.totalSales}
                totalTax={data.summary.totalTax}
                averageOrderValue={data.summary.averageOrderValue}
              />
            )}

            {/* EcoCash breakdown (shown when EcoCash sales exist) */}
            {data?.paymentMethodBreakdown?.['ECOCASH'] && (
              <div className="bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-700 rounded-lg p-4">
                <p className="text-xs font-semibold text-teal-600 dark:text-teal-400 uppercase mb-2">📱 EcoCash</p>
                <p className="text-xl font-bold text-teal-700 dark:text-teal-300">
                  ${data.paymentMethodBreakdown['ECOCASH'].total.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
                <p className="text-xs text-teal-600 dark:text-teal-400 mt-1">
                  {data.paymentMethodBreakdown['ECOCASH'].count} orders ·{' '}
                  {data.summary.totalSales > 0 ? ((data.paymentMethodBreakdown['ECOCASH'].total / data.summary.totalSales) * 100).toFixed(1) : 0}% of revenue
                </p>
              </div>
            )}

            {/* EOD Manager Reconciliation Summary */}
            {eodSummary && eodSummary.reportCount > 0 && (
              <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg p-4">
                <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 uppercase mb-3">🗂 EOD Reports ({eodSummary.reportCount})</p>
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-amber-700 dark:text-amber-400">Expected Cash</span>
                    <span className="text-sm font-bold text-amber-900 dark:text-amber-200">
                      ${eodSummary.totalExpectedCash.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-amber-700 dark:text-amber-400">Cash Counted</span>
                    <span className="text-sm font-bold text-amber-900 dark:text-amber-200">
                      ${eodSummary.totalCashCounted.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="border-t border-amber-200 dark:border-amber-700 pt-2 flex justify-between items-center">
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">Variance</span>
                    <span className={`text-sm font-bold ${
                      eodSummary.totalVariance > 0 ? 'text-green-600 dark:text-green-400' :
                      eodSummary.totalVariance < 0 ? 'text-red-600 dark:text-red-400' :
                      'text-amber-900 dark:text-amber-200'
                    }`}>
                      {eodSummary.totalVariance >= 0 ? '+' : ''}${eodSummary.totalVariance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  {eodSummary.reportsWithVariance > 0 && (
                    <p className="text-xs text-amber-600 dark:text-amber-500 mt-1">
                      {eodSummary.reportsWithVariance} of {eodSummary.reportCount} reports have a variance
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Main Content */}
          <div className="lg:col-span-3 space-y-6">
            {loading ? (
              <div className="flex items-center justify-center py-32">
                <div className="text-center">
                  <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-blue-600 mx-auto"></div>
                  <p className="mt-4 text-gray-600 dark:text-gray-400">Loading sales analytics...</p>
                </div>
              </div>
            ) : (
              <>
                {/* Top Performers */}
                {data && (
                  <TopPerformersCards
                    topProductsByUnits={data.topProducts.byUnits}
                    topProductsByRevenue={data.topProducts.byRevenue}
                    topCategories={data.topCategories}
                    topSalesReps={data.topSalesReps}
                  />
                )}

                {/* Daily Sales Trend */}
                <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6">
                  {data && (
                    <DailySalesLineChart
                      data={data.dailySales}
                      onDotClick={(date) => router.push(
                        `/reports/daily-detail?businessId=${currentBusinessId}&businessType=${businessType}&date=${date}`
                      )}
                      groupBy={chartGroupBy}
                      onGroupByChange={handleGroupByChange}
                      paidUnpaid={data.summary.incurredBasis
                        ? { paid: data.summary.totalPaymentsMade ?? 0, unpaid: data.summary.unpaidOutstanding ?? 0 }
                        : undefined}
                    />
                  )}
                </div>

                {/* Breakdown Charts */}
                {data && (
                  <SalesBreakdownCharts
                    productBreakdown={data.productBreakdown}
                    categoryBreakdown={data.categoryBreakdown}
                    salesRepBreakdown={data.salesRepBreakdown}
                    onProductClick={(productId, productName) => setInsightsTarget({ productId, productName })}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {insightsTarget && currentBusinessId && (
        <ItemInsightsPanel
          type="inventory"
          itemId=""
          businessId={currentBusinessId}
          productId={insightsTarget.productId}
          onClose={() => setInsightsTarget(null)}
        />
      )}

      {/* Print Styles */}
      <style jsx global>{`
        @media print {
          .no-print {
            display: none !important;
          }
        }
      `}</style>
    </div>
  )
}
