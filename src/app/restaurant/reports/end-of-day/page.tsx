'use client'


// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';
import { useState, useEffect, useRef } from 'react'
import { BackEnteredNote } from '@/components/reports/back-entered-note'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import Link from 'next/link'
import { BackLink } from '@/components/ui/back-link'
import { formatCurrency, formatDateFull, formatDateTime } from '@/lib/date-format'
import { getCategoryEmoji, getPaymentMethodEmoji } from '@/lib/category-emojis'
import { PercentageBar } from '@/components/reports/percentage-bar'
import { PaymentMethodsPieChart } from '@/components/reports/payment-methods-pie-chart'
import { CategoryPerformanceBarChart } from '@/components/reports/category-performance-bar-chart'
import { EodRentTransferSection } from '@/components/reports/eod-rent-transfer-section'
import { AutoDepositEodSummary, type ConfirmedEntry } from '@/components/reports/auto-deposit-eod-summary'
import { GroupedEODCatchup } from '@/components/eod/grouped-eod-catchup'
import { SalespersonEodReportSection } from '@/components/eod/salesperson-eod-report-section'
import { DailyItemSales } from '@/components/reports/daily-item-sales'
import '@/styles/print-report.css'

export default function EndOfDayReport() {
  const [dailySales, setDailySales] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [cashCounted, setCashCounted] = useState('')
  const [variance, setVariance] = useState(0)
  const [managerSignature, setManagerSignature] = useState('')
  const [confirmName, setConfirmName] = useState('')
  const [nameError, setNameError] = useState(false)

  // Report saving state
  const [existingReport, setExistingReport] = useState<any>(null)
  const [showSaveModal, setShowSaveModal] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false) // synchronous guard against double-click before React re-render
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Rent account transfer state
  const [rentConfig, setRentConfig] = useState<any>(null)
  const [rentTransferAmount, setRentTransferAmount] = useState(0)
  const [includeRentTransfer, setIncludeRentTransfer] = useState(true)
  const [rentAlreadyTransferred, setRentAlreadyTransferred] = useState(false)

  // EOD auto-deposit results
  const [autoDepositSummary, setAutoDepositSummary] = useState<{ processed: number; totalDeposited: number } | null>(null)

  // Auto-deposit modal wizard state
  const [modalStep, setModalStep] = useState<'auto-deposits' | 'save-form'>('auto-deposits')
  const [confirmedDepositEntries, setConfirmedDepositEntries] = useState<ConfirmedEntry[] | null>(null)

  // Grouped EOD catch-up wizard
  const [showCatchupWizard, setShowCatchupWizard] = useState(false)

  // Salesperson EOD data for manager gate (Phase 6)
  const [salespersonEodData, setSalespersonEodData] = useState<{ data: any[], totals: { cashTotal: number, ecocashTotal: number }, counts: any } | null>(null)

  // WiFi token sales for EOD
  const [wifiSales, setWifiSales] = useState<any>(null)

  // EcoCash verification checklist
  const [ecocashTxns, setEcocashTxns] = useState<{ orderId: string; transactionCode: string | null; grossAmount: number; feeAmount: number; netAmount: number; createdAt: string }[]>([])
  const [checkedTxnIds, setCheckedTxnIds] = useState<Set<string>>(new Set())
  const confirmedEcocashTotal = ecocashTxns.filter(t => checkedTxnIds.has(t.orderId)).reduce((s, t) => s + t.grossAmount, 0)

  const {
    currentBusiness,
    currentBusinessId,
    isAuthenticated,
  } = useBusinessPermissionsContext()

  // Determine POS link based on business type
  const businessType = currentBusiness?.businessType || 'restaurant'
  const posLink = `/${businessType}/pos`

  // Load daily sales data
  useEffect(() => {
    const loadDailySales = async () => {
      if (!currentBusinessId) return

      try {
        setLoading(true)
        const response = await fetch(`/api/restaurant/daily-sales?businessId=${currentBusinessId}`)
        if (response.ok) {
          const data = await response.json()
          setDailySales(data.data)
        }
      } catch (error) {
        console.error('Failed to load daily sales:', error)
      } finally {
        setLoading(false)
      }
    }

    if (currentBusinessId) {
      loadDailySales()
    }
  }, [currentBusinessId])

  // Check if report already exists (locked)
  useEffect(() => {
    const checkExistingReport = async () => {
      if (!currentBusinessId || !dailySales) return

      try {
        const reportDate = dailySales.businessDay.date
        const response = await fetch(
          `/api/reports/save?businessId=${currentBusinessId}&reportType=END_OF_DAY&reportDate=${reportDate}`
        )

        if (response.ok) {
          const data = await response.json()
          if (!data.canSave && data.existingReport) {
            setExistingReport(data.existingReport)
          }
        }
      } catch (error) {
        console.error('Failed to check existing report:', error)
      }
    }

    checkExistingReport()
  }, [currentBusinessId, dailySales])

  // Load rent account config
  useEffect(() => {
    const loadRentConfig = async () => {
      if (!currentBusinessId) return
      try {
        const res = await fetch(`/api/rent-account/${currentBusinessId}`)
        if (res.ok) {
          const data = await res.json()
          if (data.hasRentAccount && data.config?.isActive && data.config?.autoTransferOnEOD) {
            setRentConfig(data)
            setRentTransferAmount(Math.ceil(data.config.dailyTransferAmount))
          }
        }
      } catch (e) {
        // rent config optional — ignore errors
      }
    }
    loadRentConfig()
  }, [currentBusinessId])

  // Reset wizard state each time the modal is opened
  useEffect(() => {
    if (showSaveModal) {
      setModalStep('auto-deposits')
      setConfirmedDepositEntries(null)
      setCheckedTxnIds(new Set())
    }
  }, [showSaveModal])

  // Load salesperson EOD records for manager gate (Phase 6)
  useEffect(() => {
    if (!currentBusinessId || !currentBusiness?.requireSalespersonEod || !dailySales) return
    fetch(`/api/eod/salesperson/all?businessId=${currentBusinessId}&date=${dailySales.businessDay.date}`)
      .then(r => r.json())
      .then(json => { if (json.success) setSalespersonEodData({ data: json.data, totals: json.totals, counts: json.counts }) })
      .catch(() => {})
  }, [currentBusinessId, currentBusiness?.requireSalespersonEod, dailySales])

  // Load WiFi token sales for today's business day
  useEffect(() => {
    if (!currentBusinessId || !dailySales?.businessDay) return
    const { start, end } = dailySales.businessDay
    fetch(`/api/business/${currentBusinessId}/wifi-token-sales?startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}&limit=100`)
      .then(r => r.json())
      .then(json => { if (json.success) setWifiSales(json) })
      .catch(() => {})
  }, [currentBusinessId, dailySales?.businessDay?.date])

  // Load EcoCash transactions for verification when save modal opens
  useEffect(() => {
    if (!showSaveModal || !currentBusinessId || !dailySales?.businessDay?.date) return
    fetch(`/api/reports/eod-ecocash-transactions?businessId=${currentBusinessId}&start=${encodeURIComponent(dailySales.businessDay.start)}&end=${encodeURIComponent(dailySales.businessDay.end)}`)
      .then(r => r.ok ? r.json() : { transactions: [] })
      .then(d => setEcocashTxns(d.transactions || []))
      .catch(() => setEcocashTxns([]))
  }, [showSaveModal, currentBusinessId, dailySales?.businessDay?.date])

  const openSaveModal = () => {
    if (!managerSignature.trim()) {
      setNameError(true)
      document.getElementById('manager-signature-input')?.focus()
      return
    }
    setNameError(false)
    setConfirmName('')
    setModalStep('auto-deposits')
    setShowSaveModal(true)
  }

  // Handle save report
  const handleSaveReport = async () => {
    if (!confirmName.trim()) {
      setSaveError('Manager signature is required')
      return
    }
    if (!cashCounted.trim() || isNaN(parseFloat(cashCounted))) {
      setSaveError('Cash counted is required before saving')
      return
    }
    // Synchronous guard — prevents double-fire before React re-render disables the button
    if (savingRef.current) return
    savingRef.current = true

    try {
      setSaving(true)
      setSaveError(null)

      // Fire EOD rent transfer first
      if (rentConfig && includeRentTransfer && !rentAlreadyTransferred) {
        try {
          const rentRes = await fetch(`/api/rent-account/${currentBusinessId}/eod-transfer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              amount: rentTransferAmount,
              eodDate: dailySales.businessDay.date,
              note: 'EOD automatic rent allocation',
            }),
          })
          if (rentRes.ok) {
            const rentData = await rentRes.json()
            setRentAlreadyTransferred(true)
            window.dispatchEvent(new CustomEvent('rent-transfer-complete', { detail: { businessId: currentBusinessId } }))
          }
        } catch (e) {
          // Non-fatal — continue saving the report
          console.warn('Rent transfer failed (non-fatal):', e)
        }
      }

      // Fire EOD auto-deposits
      try {
        const adRes = await fetch(`/api/auto-deposits/${currentBusinessId}/process-eod`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eodDate: dailySales.businessDay.date,
            ...(confirmedDepositEntries !== null && { entries: confirmedDepositEntries }),
          }),
        })
        if (adRes.ok) {
          const adData = await adRes.json()
          if (adData.summary?.processed > 0) {
            setAutoDepositSummary({ processed: adData.summary.processed, totalDeposited: adData.summary.totalDeposited })
          }
        }
      } catch (e) {
        console.warn('Auto-deposit processing failed (non-fatal):', e)
      }

      const reportData = {
        summary: {
          totalSales: dailySales.summary.totalSales,
          totalOrders: dailySales.summary.totalOrders,
          averageOrderValue: dailySales.summary.averageOrderValue,
          receiptsIssued: dailySales.summary.receiptsIssued,
          totalTax: dailySales.summary.totalTax
        },
        paymentMethods: dailySales.paymentMethods,
        ecocashBreakdown: dailySales.ecocashBreakdown || null,
        employeeSales: dailySales.employeeSales || [],
        categoryBreakdown: dailySales.categoryBreakdown || [],
        expenseAccountSales: dailySales.expenseAccountSales || null,
        deliveryPrepayments: dailySales.deliveryPrepayments || null,
        businessDay: dailySales.businessDay
      }

      const response = await fetch('/api/reports/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId: currentBusinessId,
          reportType: 'END_OF_DAY',
          reportDate: dailySales.businessDay.date,
          periodStart: dailySales.businessDay.start,
          periodEnd: dailySales.businessDay.end,
          managerName: confirmName,
          cashCounted: parseFloat(cashCounted || '0'),
          confirmedEcocashAmount: confirmedEcocashTotal > 0 ? confirmedEcocashTotal : null,
          salespersonCashTotal: salespersonEodData?.totals?.cashTotal ?? null,
          salespersonEcocashTotal: salespersonEodData?.totals?.ecocashTotal ?? null,
          reportData: reportData
        })
      })

      const result = await response.json()

      if (!response.ok) {
        throw new Error(result.error || 'Failed to save report')
      }

      // Notify cash allocation approver that EOD is complete (fire-and-forget, non-fatal).
      // Creates an empty DRAFT stub so it appears in the bell — approver generates line items themselves.
      try {
        await fetch(`/api/cash-allocation/${currentBusinessId}/notify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: dailySales.businessDay.date }),
        })
      } catch (e) {
        console.warn('Cash allocation notify failed (non-fatal):', e)
      }

      setSaveSuccess(true)
      setExistingReport(result.report)
      setShowSaveModal(false)

      // Show success message
      setTimeout(() => {
        setSaveSuccess(false)
      }, 5000)

    } catch (error: any) {
      console.error('Error saving report:', error)
      setSaveError(error.message || 'Failed to save report')
    } finally {
      setSaving(false)
      savingRef.current = false
    }
  }

  // Calculate expected cash:
  // - paymentMethods.CASH.total = regular (non-meal) cash orders only
  // - expenseAccountSales.cashTotal = cash collected from meal program participants (also in drawer)
  // - The subsidy is paid by the expense account and was NEVER in the cash total, so no subtraction needed
  const mealProgramSubsidy = dailySales?.expenseAccountSales?.subsidyTotal || 0
  const mealProgramCashCollected = dailySales?.expenseAccountSales?.cashTotal || 0
  const deliveryPrepaymentsCash = dailySales?.deliveryPrepayments?.cashTotal || 0
  const expectedCash = (dailySales?.paymentMethods?.CASH?.total || 0) + mealProgramCashCollected + deliveryPrepaymentsCash

  // Block save if any salesperson EOD is still PENDING
  const spBlocksSave = !!(salespersonEodData && salespersonEodData.counts.pending > 0)

  // Calculate variance when cash counted changes
  useEffect(() => {
    if (cashCounted) {
      const counted = parseFloat(cashCounted) || 0
      setVariance(counted - expectedCash)
    } else {
      setVariance(0)
    }
  }, [cashCounted, expectedCash])

  // Format date range for Zimbabwe locale
  const formatDateRange = () => {
    if (!dailySales) return ''
    const start = new Date(dailySales.businessDay.start)
    const end = new Date(dailySales.businessDay.end)
    return `${formatDateTime(start)} - ${formatDateTime(end)}`
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900"></div>
      </div>
    )
  }

  if (!dailySales) {
    return (
      <div className="min-h-screen bg-white dark:bg-gray-900 p-4">
        <div className="max-w-2xl mx-auto">
          {/* Navigation */}
          <div className="mb-6 flex gap-3">
            <BackLink fallbackHref={posLink} className="px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors" />
            <Link
              href="/restaurant/reports"
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
            >
              ← Back to Reports
            </Link>
          </div>

          {/* Error Message */}
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 text-center">
            <div className="mb-4">
              <span className="text-6xl">📭</span>
            </div>
            <h2 className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mb-2">No Data Available</h2>
            <p className="text-gray-600 dark:text-gray-400 mb-6">Unable to load sales data for today.</p>
            <div className="text-sm text-gray-500 dark:text-gray-400">
              <p>This could mean:</p>
              <ul className="list-disc list-inside mt-2 space-y-1">
                <li>No orders have been placed today</li>
                <li>No business is currently selected</li>
                <li>There was an error loading the data</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-white dark:bg-gray-900 p-4">
        {/* Print Styles */}
        <style jsx global>{`
          /* Hide print-only elements on screen */
          .print-only {
            display: none;
          }

          @media print {
            /* Show print-only elements when printing */
            .print-only {
              display: block !important;
            }

            body * {
              visibility: hidden;
            }
            #end-of-day-report,
            #end-of-day-report * {
              visibility: visible;
            }
            #end-of-day-report {
              position: absolute;
              left: 0;
              top: 0;
              width: 100%;
            }
            .no-print {
              display: none !important;
            }
          }
        `}</style>

        {/* Success Message */}
        {saveSuccess && (
          <div className="no-print mb-6 bg-green-50 dark:bg-green-900/30 border-2 border-green-500 rounded-lg p-4">
            <div className="flex items-center gap-3">
              <span className="text-2xl">✅</span>
              <div>
                <h3 className="font-bold text-green-900 dark:text-green-100">Report Saved & Locked Successfully!</h3>
                <p className="text-sm text-green-800 dark:text-green-200">
                  This report is now permanently locked and cannot be modified.
                </p>
              </div>
            </div>
            {autoDepositSummary && autoDepositSummary.processed > 0 && (
              <div className="mt-3 pt-3 border-t border-green-300 dark:border-green-700 flex items-center gap-2 text-sm text-green-800 dark:text-green-200">
                <span>⚡</span>
                <span><strong>EOD auto-deposits:</strong> {autoDepositSummary.processed} account{autoDepositSummary.processed !== 1 ? 's' : ''} funded — ${autoDepositSummary.totalDeposited.toFixed(2)} total</span>
              </div>
            )}
          </div>
        )}

        {/* Locked Report Indicator */}
        {existingReport && (
          <div className="no-print mb-6 bg-yellow-50 dark:bg-yellow-900/30 border-2 border-yellow-500 rounded-lg p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-2xl">🔒</span>
                <div>
                  <h3 className="font-bold text-yellow-900 dark:text-yellow-100">Report Already Locked</h3>
                  <p className="text-sm text-yellow-800 dark:text-yellow-200">
                    Signed by <strong>{existingReport.managerName}</strong> on{' '}
                    {new Date(existingReport.signedAt).toLocaleString('en-GB', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </p>
                </div>
              </div>
              <Link
                href={`/restaurant/reports/saved/${existingReport.id}`}
                className="px-4 py-2 bg-yellow-600 text-white rounded-lg hover:bg-yellow-700 transition-colors font-semibold"
              >
                View Locked Report →
              </Link>
            </div>
          </div>
        )}

        {/* Navigation (No Print) */}
        <div className="no-print mb-6 max-w-4xl mx-auto">
          <div className="flex items-center justify-center gap-4 flex-wrap">
            <BackLink fallbackHref={posLink} className="inline-flex items-center px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors text-sm whitespace-nowrap" />
            <Link
              href="/restaurant/reports/history"
              className="inline-flex items-center px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm whitespace-nowrap"
            >
              📅 Historical Reports
            </Link>
            <Link
              href="/restaurant/reports/end-of-week"
              className="inline-flex items-center px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm whitespace-nowrap"
            >
              📊 End of Week Report
            </Link>
            {!existingReport && (
              <button
                onClick={openSaveModal}
                disabled={spBlocksSave}
                title={spBlocksSave ? 'All salesperson EOD reports must be submitted first' : undefined}
                className="inline-flex items-center px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors text-sm whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
              >
                💾 Save & Lock Report
              </button>
            )}
            <button
              onClick={() => window.print()}
              className="inline-flex items-center px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm whitespace-nowrap"
            >
              🖨️ Print Report
            </button>
            <button
              onClick={() => setShowCatchupWizard(true)}
              className="inline-flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors text-sm whitespace-nowrap"
            >
              📅 Catch Up Previous Days
            </button>
          </div>
        </div>

        {/* Grouped EOD Catch-Up Wizard */}
        {showCatchupWizard && currentBusinessId && (
          <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/50 overflow-y-auto pt-20 pb-8 px-4">
            <div className="w-full max-w-2xl bg-white dark:bg-gray-800 rounded-xl shadow-xl p-6">
              <GroupedEODCatchup
                businessId={currentBusinessId}
                cashAllocationPath="/restaurant/reports/cash-allocation"
                onClose={() => setShowCatchupWizard(false)}
              />
            </div>
          </div>
        )}

        {/* Printable Report */}
        <div id="end-of-day-report" className="max-w-4xl mx-auto bg-white dark:bg-gray-800 p-8 rounded-lg shadow-lg print:bg-white">
          {/* Header */}
          <div className="text-center mb-8 pb-6 border-b-2 border-gray-300 dark:border-gray-600 print:border-gray-300">
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-2 print:text-gray-900">END OF DAY REPORT</h1>
            <h2 className="text-xl text-gray-700 dark:text-gray-300 print:text-gray-700">{currentBusiness?.businessName || 'Restaurant'}</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-2 print:text-gray-600">Business Day: {formatDateRange()}</p>
            <p className="text-sm text-gray-600 dark:text-gray-400 print:text-gray-600" suppressHydrationWarning>
              Report Generated: {new Date().toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}
            </p>
          </div>

          {/* Summary Section */}
          <div className="mb-8">
            <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
              SALES SUMMARY
            </h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded print:bg-gray-50">
                <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">Total Revenue</div>
                <div className="text-2xl font-bold text-green-600 dark:text-green-400 print:text-green-600">
                  {formatCurrency(dailySales.summary.totalSales)}
                </div>
              </div>
              <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded print:bg-gray-50">
                <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">Total Orders</div>
                <div className="text-2xl font-bold text-blue-600 dark:text-blue-400 print:text-blue-600">
                  {dailySales.summary.totalOrders}
                </div>
              </div>
              {dailySales.paymentMethods?.CASH && (
                <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded print:bg-gray-50">
                  <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">💵 Cash Sales</div>
                  <div className="text-2xl font-bold text-green-600 dark:text-green-400 print:text-green-600">
                    {formatCurrency(dailySales.paymentMethods.CASH.total)}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{dailySales.paymentMethods.CASH.count} orders</div>
                </div>
              )}
              {dailySales.paymentMethods?.ECOCASH && (
                <div className="bg-teal-50 dark:bg-teal-900/20 p-4 rounded print:bg-gray-50">
                  <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">📱 EcoCash Sales</div>
                  <div className="text-2xl font-bold text-teal-600 dark:text-teal-400 print:text-teal-600">
                    {formatCurrency(dailySales.paymentMethods.ECOCASH.total)}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{dailySales.paymentMethods.ECOCASH.count} orders</div>
                </div>
              )}
              <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded print:bg-gray-50">
                <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">Average Order Value</div>
                <div className="text-2xl font-bold text-purple-600 dark:text-purple-400 print:text-purple-600">
                  {formatCurrency(dailySales.summary.averageOrderValue)}
                </div>
              </div>
              <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded print:bg-gray-50">
                <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">Receipts Issued</div>
                <div className="text-2xl font-bold text-orange-600 dark:text-orange-400 print:text-orange-600">
                  {dailySales.summary.receiptsIssued}
                </div>
              </div>
              <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded print:bg-gray-50">
                <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 print:text-gray-600">Total Tax Collected</div>
                <div className="text-2xl font-bold text-gray-700 dark:text-gray-300 print:text-gray-700">
                  {formatCurrency(dailySales.summary.totalTax)}
                </div>
              </div>
            </div>
            <BackEnteredNote backEntered={dailySales.summary.backEntered} />
          </div>

          {/* Visual Charts Section */}
          <div className="mb-8 space-y-8 no-print">
            <h3 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b-2 border-gray-300 dark:border-gray-600">
              📊 VISUAL ANALYTICS
            </h3>

            {/* Payment Methods Pie Chart */}
            {Object.keys(dailySales.paymentMethods).length > 0 && (
              <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6 overflow-visible">
                <PaymentMethodsPieChart
                  data={Object.entries(dailySales.paymentMethods).map(([method, data]: [string, any]) => ({
                    method: method,
                    value: data.total,
                    percentage: (data.total / dailySales.summary.totalSales) * 100,
                  }))}
                  totalAmount={dailySales.summary.totalSales}
                />
              </div>
            )}

            {/* Category Performance Bar Chart */}
            {dailySales.categoryBreakdown && dailySales.categoryBreakdown.length > 0 && (
              <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6 overflow-visible">
                <CategoryPerformanceBarChart
                  data={dailySales.categoryBreakdown.map((cat: any) => ({
                    name: cat.name,
                    sales: cat.totalSales,
                    orders: cat.itemCount,
                  }))}
                  topN={10}
                />
              </div>
            )}
          </div>

          {/* Payment Methods Breakdown */}
          <div className="mb-8">
            <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
              💰 PAYMENT METHODS
            </h3>
            <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-100 dark:bg-gray-700 print:bg-gray-100">
                <tr>
                  <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Method</th>
                  <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Orders</th>
                  <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">% of Total</th>
                  <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Amount</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(dailySales.paymentMethods)
                  .sort(([, a]: [string, any], [, b]: [string, any]) => b.total - a.total)
                  .map(([method, data]: [string, any], index) => {
                    const percentage = (data.total / dailySales.summary.totalSales) * 100
                    return (
                      <tr key={method} className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800">
                        <td className="p-3 font-medium text-gray-900 dark:text-gray-100 print:text-gray-900">
                          <span className="mr-2">{getPaymentMethodEmoji(method)}</span>
                          {method}
                        </td>
                        <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{data.count}</td>
                        <td className="p-3 print:hidden">
                          <PercentageBar percentage={percentage} color="blue" />
                        </td>
                        <td className="hidden print:table-cell p-3 text-left text-gray-900">
                          {percentage.toFixed(1)}%
                        </td>
                        <td className="p-3 text-right font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(data.total)}</td>
                      </tr>
                    )
                  })}
                <tr className="bg-gray-100 dark:bg-gray-700 font-bold print:bg-gray-100">
                  <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">TOTAL</td>
                  <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{dailySales.summary.totalOrders}</td>
                  <td className="p-3 text-left text-gray-900 dark:text-gray-100 print:text-gray-900">100%</td>
                  <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(dailySales.summary.totalSales)}</td>
                </tr>
              </tbody>
            </table>
            </div>
          </div>

          {/* EcoCash Breakdown — only shown when there were EcoCash transactions */}
          {dailySales.ecocashBreakdown && (
            <div className="mb-8">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
                📱 ECOCASH BREAKDOWN
              </h3>
              <div className="bg-teal-50 dark:bg-teal-900/20 rounded-lg border border-teal-200 dark:border-teal-700 overflow-hidden">
                <table className="w-full">
                  <tbody>
                    <tr className="border-b border-teal-100 dark:border-teal-800">
                      <td className="p-3 text-gray-700 dark:text-gray-300">EcoCash Sales ({dailySales.ecocashBreakdown.count} orders)</td>
                      <td className="p-3 text-right font-semibold text-gray-900 dark:text-gray-100">{formatCurrency(dailySales.ecocashBreakdown.grossTotal)}</td>
                    </tr>
                    <tr className="border-b border-teal-100 dark:border-teal-800">
                      <td className="p-3 text-red-600 dark:text-red-400">Less: EcoCash Fees (customer-paid)</td>
                      <td className="p-3 text-right font-semibold text-red-600 dark:text-red-400">−{formatCurrency(dailySales.ecocashBreakdown.fees)}</td>
                    </tr>
                    <tr className="bg-teal-100 dark:bg-teal-800/40">
                      <td className="p-3 font-bold text-teal-800 dark:text-teal-200">Net EcoCash Revenue</td>
                      <td className="p-3 text-right font-bold text-teal-800 dark:text-teal-200">{formatCurrency(dailySales.ecocashBreakdown.netTotal)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Employee Sales */}
          {dailySales.employeeSales && dailySales.employeeSales.length > 0 && (
            <div className="mb-8">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
                👥 SALES BY EMPLOYEE
              </h3>
              {/* Mobile card list (MBM-299 responsive-reports template) —
                  shows rank + avg/order too, which the table hides below sm. */}
              <div className="sm:hidden print:hidden divide-y divide-gray-200 dark:divide-gray-600">
                {dailySales.employeeSales
                  .sort((a: any, b: any) => b.sales - a.sales)
                  .map((emp: any, index: number) => {
                    const percentage = (emp.sales / dailySales.summary.totalSales) * 100
                    const isTopThree = index < 3
                    return (
                      <div
                        key={emp.name}
                        className={`p-3 space-y-2 ${isTopThree ? 'bg-green-50 dark:bg-green-900/20' : ''}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center justify-center w-8 h-8 rounded-full font-bold text-sm shrink-0 ${
                            index === 0 ? 'bg-yellow-400 text-yellow-900' :
                            index === 1 ? 'bg-gray-300 text-gray-900' :
                            index === 2 ? 'bg-orange-400 text-orange-900' :
                            'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                          }`}>
                            {index + 1}
                          </span>
                          <span className="font-medium text-gray-900 dark:text-gray-100">{emp.name}</span>
                        </div>
                        <PercentageBar percentage={percentage} color="purple" />
                        <div className="grid grid-cols-3 gap-x-3 gap-y-2">
                          <div>
                            <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Orders</p>
                            <p className="text-gray-900 dark:text-gray-100">{emp.orders}</p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Sales</p>
                            <p className="text-gray-900 dark:text-gray-100 font-semibold">{formatCurrency(emp.sales)}</p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Avg/Order</p>
                            <p className="text-gray-900 dark:text-gray-100">{formatCurrency(emp.sales / emp.orders)}</p>
                          </div>
                        </div>
                      </div>
                    )
                  })}
              </div>

              <div className="hidden sm:block print:block overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-100 dark:bg-gray-700 print:bg-gray-100">
                  <tr>
                    <th className="hidden sm:table-cell text-center p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900 w-12">#</th>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Employee</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Orders</th>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Sales Performance</th>
                    <th className="hidden sm:table-cell text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Avg/Order</th>
                  </tr>
                </thead>
                <tbody>
                  {dailySales.employeeSales
                    .sort((a: any, b: any) => b.sales - a.sales)
                    .map((emp: any, index: number) => {
                      const percentage = (emp.sales / dailySales.summary.totalSales) * 100
                      const isTopThree = index < 3
                      return (
                        <tr
                          key={emp.name}
                          className={`border-b border-gray-200 dark:border-gray-600 print:border-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 ${
                            isTopThree ? 'bg-green-50 dark:bg-green-900/20 print:bg-green-50' : ''
                          }`}
                        >
                          <td className="hidden sm:table-cell p-3 text-center">
                            <span className={`inline-flex items-center justify-center w-8 h-8 rounded-full font-bold text-sm ${
                              index === 0 ? 'bg-yellow-400 text-yellow-900' :
                              index === 1 ? 'bg-gray-300 text-gray-900' :
                              index === 2 ? 'bg-orange-400 text-orange-900' :
                              'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                            }`}>
                              {index + 1}
                            </span>
                          </td>
                          <td className="p-3 font-medium text-gray-900 dark:text-gray-100 print:text-gray-900">
                            {emp.name}
                          </td>
                          <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{emp.orders}</td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              <div className="print:hidden flex-1">
                                <PercentageBar percentage={percentage} color="purple" />
                              </div>
                              <span className="text-sm font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900 min-w-[6rem] text-right">
                                {formatCurrency(emp.sales)}
                              </span>
                              <span className="hidden print:inline text-sm text-gray-600 ml-2">
                                ({percentage.toFixed(1)}%)
                              </span>
                            </div>
                          </td>
                          <td className="hidden sm:table-cell p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">
                            {formatCurrency(emp.sales / emp.orders)}
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* Category Breakdown - Income Sources */}
          {dailySales.categoryBreakdown && dailySales.categoryBreakdown.length > 0 && (
            <div className="mb-8">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
                📊 TOP INCOME SOURCES
              </h3>
              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg p-4 mb-4 print:bg-blue-50">
                <div className="text-sm font-semibold text-blue-900 dark:text-blue-100 print:text-blue-900">
                  Total Income: <span className="text-2xl ml-2">{formatCurrency(dailySales.summary.totalSales)}</span>
                </div>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-100 dark:bg-gray-700 print:bg-gray-100">
                  <tr>
                    <th className="text-center p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900 w-12">#</th>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Income Source</th>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">% and Total Amount</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Items</th>
                  </tr>
                </thead>
                <tbody>
                  {dailySales.categoryBreakdown
                    .sort((a: any, b: any) => b.totalSales - a.totalSales)
                    .map((cat: any, index: number) => {
                      const percentage = (cat.totalSales / dailySales.summary.totalSales) * 100
                      const isTopThree = index < 3
                      return (
                        <tr
                          key={cat.name}
                          className={`border-b border-gray-200 dark:border-gray-600 print:border-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 ${
                            isTopThree ? 'bg-yellow-50 dark:bg-yellow-900/20 print:bg-yellow-50' : ''
                          }`}
                        >
                          <td className="p-3 text-center">
                            <span className={`inline-flex items-center justify-center w-8 h-8 rounded-full font-bold ${
                              index === 0 ? 'bg-yellow-400 text-yellow-900' :
                              index === 1 ? 'bg-gray-300 text-gray-900' :
                              index === 2 ? 'bg-orange-400 text-orange-900' :
                              'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                            }`}>
                              {index + 1}
                            </span>
                          </td>
                          <td className="p-3 font-medium text-gray-900 dark:text-gray-100 print:text-gray-900">
                            <span className="mr-2">{getCategoryEmoji(cat.name)}</span>
                            {cat.name}
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-2">
                              <div className="print:hidden flex-1">
                                <PercentageBar percentage={percentage} color="green" />
                              </div>
                              <span className="text-sm font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900 min-w-[6rem] text-right">
                                {formatCurrency(cat.totalSales)}
                              </span>
                              <span className="hidden print:inline text-sm text-gray-600 ml-2">
                                ({percentage.toFixed(1)}%)
                              </span>
                            </div>
                          </td>
                          <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{cat.itemCount}</td>
                        </tr>
                      )
                    })}
                  <tr className="bg-gray-100 dark:bg-gray-700 font-bold print:bg-gray-100">
                    <td className="p-3 text-center text-gray-900 dark:text-gray-100 print:text-gray-900"></td>
                    <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">TOTAL</td>
                    <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(dailySales.summary.totalSales)}</td>
                    <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">
                      {dailySales.categoryBreakdown.reduce((sum: number, cat: any) => sum + cat.itemCount, 0)}
                    </td>
                  </tr>
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* Meal Program (Expense Account) Section */}
          {dailySales.expenseAccountSales && dailySales.expenseAccountSales.count > 0 && (
            <div className="mb-8">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
                🍱 MEAL PROGRAM (EXPENSE ACCOUNTS)
              </h3>
              <div className="bg-amber-50 dark:bg-amber-900/20 rounded-lg p-4 mb-4 print:bg-amber-50">
                <p className="text-sm text-amber-900 dark:text-amber-100 print:text-amber-900">
                  ℹ️ Subsidy amounts are <strong>not collected in cash</strong> — they are paid by the expense account.
                  The expected cash total below has been adjusted accordingly.
                </p>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-100 dark:bg-gray-700 print:bg-gray-100">
                  <tr>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Item</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Value</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200">
                    <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">Total Transactions</td>
                    <td className="p-3 text-right font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">
                      {dailySales.expenseAccountSales.count}
                    </td>
                  </tr>
                  <tr className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200">
                    <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">
                      💳 Expense Account Subsidy (not in cash drawer)
                    </td>
                    <td className="p-3 text-right font-semibold text-red-600 dark:text-red-400 print:text-red-600">
                      −{formatCurrency(dailySales.expenseAccountSales.subsidyTotal)}
                    </td>
                  </tr>
                  <tr className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200">
                    <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">
                      💵 Cash Collected from Participants
                    </td>
                    <td className="p-3 text-right font-semibold text-green-600 dark:text-green-400 print:text-green-600">
                      {formatCurrency(dailySales.expenseAccountSales.cashTotal)}
                    </td>
                  </tr>
                  <tr className="bg-gray-100 dark:bg-gray-700 font-bold print:bg-gray-100">
                    <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">Total Meal Program Revenue</td>
                    <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">
                      {formatCurrency(dailySales.expenseAccountSales.total)}
                    </td>
                  </tr>
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* WiFi Token Sales Summary — only shown when there are WiFi sales */}
          {wifiSales && wifiSales.summary?.total?.count > 0 && (
            <div className="mb-8">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
                📶 WIFI TOKEN SALES
              </h3>
              <div className="overflow-x-auto">
              <table className="w-full mb-4">
                <thead className="bg-gray-100 dark:bg-gray-700 print:bg-gray-100">
                  <tr>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Channel</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Tokens Sold</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {wifiSales.summary.byChannel?.POS?.count > 0 && (
                    <tr className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200">
                      <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">POS Sales</td>
                      <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{wifiSales.summary.byChannel.POS.count}</td>
                      <td className="p-3 text-right font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(wifiSales.summary.byChannel.POS.totalAmount)}</td>
                    </tr>
                  )}
                  {wifiSales.summary.byChannel?.DIRECT?.count > 0 && (
                    <tr className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200">
                      <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">Direct / Counter Sales</td>
                      <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{wifiSales.summary.byChannel.DIRECT.count}</td>
                      <td className="p-3 text-right font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(wifiSales.summary.byChannel.DIRECT.totalAmount)}</td>
                    </tr>
                  )}
                  {Object.entries(wifiSales.summary.byPaymentMethod || {}).map(([method, data]: [string, any]) => (
                    <tr key={method} className="border-b border-gray-200 dark:border-gray-600 print:border-gray-200">
                      <td className="p-3 pl-6 text-gray-600 dark:text-gray-400 print:text-gray-600 text-sm">↳ {method}</td>
                      <td className="p-3 text-right text-gray-600 dark:text-gray-400 print:text-gray-600 text-sm">{data.count}</td>
                      <td className="p-3 text-right text-gray-600 dark:text-gray-400 print:text-gray-600 text-sm">{formatCurrency(data.totalAmount)}</td>
                    </tr>
                  ))}
                  <tr className="bg-gray-100 dark:bg-gray-700 font-bold print:bg-gray-100">
                    <td className="p-3 text-gray-900 dark:text-gray-100 print:text-gray-900">TOTAL WiFi Sales</td>
                    <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{wifiSales.summary.total.count}</td>
                    <td className="p-3 text-right text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(wifiSales.summary.total.amount)}</td>
                  </tr>
                </tbody>
              </table>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 print:text-gray-500">
                ⚠️ WiFi token sales are non-refundable. These orders cannot be cancelled or reversed.
              </p>
            </div>
          )}

          {/* Salesperson EOD Reports (Phase 6) — manager gate panel */}
          {currentBusiness?.requireSalespersonEod && salespersonEodData && salespersonEodData.data.length > 0 && (
            <div className="mb-8 no-print">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600">
                👥 SALESPERSON EOD REPORTS
              </h3>
              {salespersonEodData.counts.pending > 0 && (
                <div className="mb-4 bg-red-50 dark:bg-red-900/30 border border-red-300 dark:border-red-700 rounded-lg p-4">
                  <p className="text-sm font-semibold text-red-800 dark:text-red-200">
                    ⚠️ {salespersonEodData.counts.pending} salesperson{salespersonEodData.counts.pending !== 1 ? 's have' : ' has'} not yet submitted their EOD report. The books cannot be closed until all reports are submitted.
                  </p>
                </div>
              )}
              <table className="w-full text-sm">
                <thead className="bg-gray-100 dark:bg-gray-700">
                  <tr>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100">Salesperson</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100">Cash</th>
                    <th className="text-right p-3 font-semibold text-gray-900 dark:text-gray-100">EcoCash</th>
                    <th className="text-left p-3 font-semibold text-gray-900 dark:text-gray-100">Notes</th>
                    <th className="text-center p-3 font-semibold text-gray-900 dark:text-gray-100">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {salespersonEodData.data.map((r: any) => (
                    <tr key={r.id} className="border-b border-gray-200 dark:border-gray-600">
                      <td className="p-3 text-gray-900 dark:text-gray-100">{r.salesperson?.name || '—'}</td>
                      <td className="p-3 text-right text-gray-900 dark:text-gray-100">{r.status === 'PENDING' ? '—' : formatCurrency(Number(r.cashAmount))}</td>
                      <td className="p-3 text-right text-gray-900 dark:text-gray-100">{r.status === 'PENDING' ? '—' : formatCurrency(Number(r.ecocashAmount))}</td>
                      <td className="p-3 text-gray-600 dark:text-gray-400 max-w-[180px] truncate">{r.notes || '—'}</td>
                      <td className="p-3 text-center">
                        {r.status === 'PENDING' && <span className="px-2 py-1 bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300 rounded text-xs font-semibold">PENDING</span>}
                        {r.status === 'SUBMITTED' && <span className="px-2 py-1 bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300 rounded text-xs font-semibold">SUBMITTED</span>}
                        {r.status === 'OVERRIDDEN' && <span className="px-2 py-1 bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 rounded text-xs font-semibold">OVERRIDDEN</span>}
                      </td>
                    </tr>
                  ))}
                  {(salespersonEodData.counts.submitted + salespersonEodData.counts.overridden) > 0 && (
                    <tr className="bg-gray-100 dark:bg-gray-700 font-bold">
                      <td className="p-3 text-gray-900 dark:text-gray-100">TOTAL (submitted)</td>
                      <td className="p-3 text-right text-gray-900 dark:text-gray-100">{formatCurrency(salespersonEodData.totals.cashTotal)}</td>
                      <td className="p-3 text-right text-gray-900 dark:text-gray-100">{formatCurrency(salespersonEodData.totals.ecocashTotal)}</td>
                      <td className="p-3" />
                      <td className="p-3" />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Salesperson EOD Reports */}
          {/* MBM-344: items sold today — closed until opened; the same data as the item sales report */}
          {currentBusinessId && <DailyItemSales businessId={currentBusinessId} date={dailySales?.businessDay?.date} collapsible />}

          {currentBusinessId && <SalespersonEodReportSection businessId={currentBusinessId} />}

          {/* Till Reconciliation */}
          <div className="mb-8">
            <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4 pb-2 border-b border-gray-300 dark:border-gray-600 print:text-gray-900 print:border-gray-300">
              TILL RECONCILIATION
            </h3>
            <div className="space-y-4">
              <div className="flex justify-between items-center p-3 bg-gray-50 dark:bg-gray-700 rounded print:bg-gray-50">
                <span className="font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Cash Sales (from POS):</span>
                <span className="text-xl font-bold text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(dailySales?.paymentMethods?.CASH?.total || 0)}</span>
              </div>

              {mealProgramCashCollected > 0 && (
                <div className="flex justify-between items-center p-3 bg-amber-50 dark:bg-amber-900/20 rounded print:bg-amber-50">
                  <span className="font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">
                    Add: 🍱 Meal Program Cash (from participants):
                  </span>
                  <span className="text-xl font-bold text-green-600 dark:text-green-400 print:text-green-600">
                    +{formatCurrency(mealProgramCashCollected)}
                  </span>
                </div>
              )}

              {deliveryPrepaymentsCash > 0 && (
                <div className="flex justify-between items-center p-3 bg-sky-50 dark:bg-sky-900/20 rounded print:bg-sky-50">
                  <span className="font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">
                    Add: 🛵 Delivery Prepayments ({dailySales?.deliveryPrepayments?.count || 0} top-ups):
                  </span>
                  <span className="text-xl font-bold text-green-600 dark:text-green-400 print:text-green-600">
                    +{formatCurrency(deliveryPrepaymentsCash)}
                  </span>
                </div>
              )}

              <div className="flex justify-between items-center p-3 bg-gray-50 dark:bg-gray-700 rounded print:bg-gray-50">
                <span className="font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Expected Cash in Drawer:</span>
                <span className="text-xl font-bold text-gray-900 dark:text-gray-100 print:text-gray-900">{formatCurrency(expectedCash)}</span>
              </div>

              <div className="flex justify-between items-center p-3 bg-blue-50 dark:bg-blue-900/30 rounded print:bg-blue-50">
                <label className="font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Cash Counted:</label>
                <div className="flex items-center gap-2">
                  <span className="text-lg text-gray-900 dark:text-gray-100 print:text-gray-900">$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={cashCounted}
                    onChange={(e) => setCashCounted(e.target.value)}
                    placeholder="0.00"
                    className="w-32 px-3 py-2 border-2 border-blue-300 dark:border-blue-600 dark:bg-gray-700 dark:text-gray-100 rounded text-right font-bold text-lg no-print"
                  />
                  <span className="print-only font-bold text-lg text-gray-900">
                    {cashCounted ? formatCurrency(parseFloat(cashCounted)) : '_____________'}
                  </span>
                </div>
              </div>

              {cashCounted && (
                <div className={`flex justify-between items-center p-3 rounded ${
                  variance === 0 ? 'bg-green-50 dark:bg-green-900/30 print:bg-green-50' :
                  variance > 0 ? 'bg-yellow-50 dark:bg-yellow-900/30 print:bg-yellow-50' :
                  'bg-red-50 dark:bg-red-900/30 print:bg-red-50'
                }`}>
                  <span className="font-semibold text-gray-900 dark:text-gray-100 print:text-gray-900">Variance:</span>
                  <span className={`text-xl font-bold ${
                    variance === 0 ? 'text-green-600 dark:text-green-400 print:text-green-600' :
                    variance > 0 ? 'text-yellow-600 dark:text-yellow-400 print:text-yellow-600' :
                    'text-red-600 dark:text-red-400 print:text-red-600'
                  }`}>
                    {variance > 0 ? '+' : ''}{formatCurrency(variance)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Signatures */}
          <div className="mt-12 pt-8 border-t-2 border-gray-300 dark:border-gray-600 print:border-gray-300">
            <div className="grid grid-cols-2 gap-8">
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2 print:text-gray-700">
                  Manager Name: <span className="text-red-500">*</span>
                </label>
                <input
                  id="manager-signature-input"
                  type="text"
                  value={managerSignature}
                  onChange={(e) => { setManagerSignature(e.target.value); setNameError(false) }}
                  placeholder="Enter manager name"
                  className={`w-full px-3 py-2 border-2 rounded dark:bg-gray-700 dark:text-gray-100 no-print ${nameError && !managerSignature.trim() ? 'border-red-500' : 'border-gray-300 dark:border-gray-600'}`}
                />
                {nameError && !managerSignature.trim() && (
                  <p className="text-xs text-red-500 mt-1 no-print">⚠️ Manager signature is required before saving</p>
                )}
                <div className="print-only border-b-2 border-gray-400 pb-1 mb-2 text-gray-900">
                  {managerSignature || '_________________________'}
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 print:text-gray-500">Closing Manager</p>
              </div>

              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2 print:text-gray-700">Date & Time:</label>
                <div className="border-b-2 border-gray-400 dark:border-gray-500 pb-1 mb-2 font-semibold text-gray-900 dark:text-gray-100 print:border-gray-400 print:text-gray-900" suppressHydrationWarning>
                  {new Date().toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 print:text-gray-500">Report Completed</p>
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="mt-8 pt-4 border-t border-gray-300 dark:border-gray-600 text-center text-xs text-gray-500 dark:text-gray-400 print:border-gray-300 print:text-gray-500">
            <p>This report is for internal use only. Keep with daily records.</p>
            <p className="mt-1">Business Day: {dailySales.businessDay.date}</p>
          </div>

          {/* Bottom Save & Lock button — no-print so it doesn't appear on printed reports */}
          {!existingReport && (
            <div className="no-print mt-6 flex justify-center">
              <button
                onClick={openSaveModal}
                disabled={spBlocksSave}
                title={spBlocksSave ? 'All salesperson EOD reports must be submitted first' : undefined}
                className="inline-flex items-center px-6 py-3 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors font-semibold shadow disabled:opacity-50 disabled:cursor-not-allowed"
              >
                💾 Save & Lock Report
              </button>
            </div>
          )}
        </div>

        {/* Save Confirmation Modal */}
        {showSaveModal && (
          <div className="no-print fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className={`bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full mx-4 p-6 overflow-y-auto max-h-[calc(100vh-100px)] ${modalStep === 'auto-deposits' ? 'max-w-lg' : 'max-w-md'}`}>
              {/* Step 1 — Auto-deposit preview */}
              {modalStep === 'auto-deposits' && (
                <>
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <p className="text-xs text-gray-500 dark:text-gray-400">Step 1 of 2</p>
                      <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">Review Auto-Deposits</h2>
                    </div>
                    <button
                      onClick={() => { setShowSaveModal(false); setSaveError(null) }}
                      className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-2xl leading-none"
                      aria-label="Close"
                    >
                      &times;
                    </button>
                  </div>
                  <AutoDepositEodSummary
                    businessId={currentBusinessId!}
                    eodDate={dailySales.businessDay.date}
                    onConfirm={(entries) => {
                      setConfirmedDepositEntries(entries)
                      setModalStep('save-form')
                    }}
                    onSkipAll={() => {
                      setConfirmedDepositEntries([])
                      setModalStep('save-form')
                    }}
                  />
                </>
              )}

              {/* Step 2 — Manager name + cash + save form */}
              {modalStep === 'save-form' && (
                <>
                  <div className="flex items-center gap-3 mb-4">
                    {confirmedDepositEntries !== null && (
                      <button
                        onClick={() => setModalStep('auto-deposits')}
                        className="text-sm text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                      >
                        ← Back
                      </button>
                    )}
                    <div>
                      {confirmedDepositEntries !== null && (
                        <p className="text-xs text-gray-500 dark:text-gray-400">Step 2 of 2</p>
                      )}
                      <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                        Save & Lock Report
                      </h2>
                    </div>
                  </div>

              <div className="mb-6 bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-300 dark:border-yellow-700 rounded-lg p-4">
                <p className="text-sm text-yellow-900 dark:text-yellow-100">
                  <strong>⚠️ Warning:</strong> Once saved, this report cannot be edited or deleted (admin only).
                  This creates a permanent record for compliance and audit purposes.
                </p>
              </div>

              <div className="mb-4">
                <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
                  Manager Signature: <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)}
                  placeholder="Type your full name to confirm"
                  className={`w-full px-3 py-2 border-2 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 dark:bg-gray-700 dark:text-gray-100 ${!confirmName.trim() ? 'border-red-400 dark:border-red-500' : 'border-gray-300 dark:border-gray-600'}`}
                  autoFocus
                />
                {!confirmName.trim() && (
                  <p className="text-xs text-red-500 mt-1">⚠️ Manager signature is required to save & lock</p>
                )}
              </div>

              <div className="mb-6">
                <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
                  Cash Counted: <span className="text-red-500">*</span>
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-lg text-gray-700 dark:text-gray-300">$</span>
                  <input
                    type="number"
                    step="0.01"
                    value={cashCounted}
                    onChange={(e) => setCashCounted(e.target.value)}
                    placeholder="0.00"
                    className="flex-1 px-3 py-2 border-2 border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg text-right"
                  />
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Expected Cash: {formatCurrency(expectedCash)}
                  {cashCounted && ` | Variance: ${formatCurrency(variance)}`}
                </p>
              </div>

              {/* EcoCash Transaction Verification — only shown when there are EcoCash orders today */}
              {ecocashTxns.length > 0 && (
                <div className="mb-6">
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-sm font-semibold text-gray-700 dark:text-gray-300">
                      📱 EcoCash Transaction Verification:
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (checkedTxnIds.size === ecocashTxns.length) {
                          setCheckedTxnIds(new Set())
                        } else {
                          setCheckedTxnIds(new Set(ecocashTxns.map(t => t.orderId)))
                        }
                      }}
                      className="text-xs text-teal-600 dark:text-teal-400 underline"
                    >
                      {checkedTxnIds.size === ecocashTxns.length ? 'Deselect All' : 'Select All'}
                    </button>
                  </div>
                  <div className="border border-teal-200 dark:border-teal-700 rounded-lg overflow-hidden">
                    <div className="max-h-[220px] overflow-y-auto">
                    {ecocashTxns.map((txn) => (
                      <label key={txn.orderId} className="flex items-center gap-3 px-3 py-2 border-b border-teal-100 dark:border-teal-800 last:border-b-0 cursor-pointer hover:bg-teal-50 dark:hover:bg-teal-900/20">
                        <input
                          type="checkbox"
                          checked={checkedTxnIds.has(txn.orderId)}
                          onChange={(e) => {
                            const next = new Set(checkedTxnIds)
                            e.target.checked ? next.add(txn.orderId) : next.delete(txn.orderId)
                            setCheckedTxnIds(next)
                          }}
                          className="h-4 w-4 text-teal-600 rounded"
                        />
                        <span className="flex-1 text-sm font-mono text-gray-700 dark:text-gray-300">
                          {txn.transactionCode || '—'}
                        </span>
                        <span className="text-sm text-gray-500 dark:text-gray-400">
                          {new Date(txn.createdAt).toLocaleTimeString('en-ZW', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        <span className="text-sm font-semibold text-gray-900 dark:text-gray-100 w-20 text-right">
                          {formatCurrency(txn.grossAmount)}
                        </span>
                      </label>
                    ))}
                    </div>
                    <div className="px-3 py-2 bg-teal-50 dark:bg-teal-900/30 flex justify-between items-center border-t border-teal-200 dark:border-teal-700">
                      <span className="text-sm font-semibold text-teal-800 dark:text-teal-200">
                        Confirmed EcoCash total ({checkedTxnIds.size}/{ecocashTxns.length}):
                      </span>
                      <span className="text-sm font-bold text-teal-800 dark:text-teal-200">
                        {formatCurrency(confirmedEcocashTotal)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {saveError && (
                <div className="mb-4 bg-red-50 dark:bg-red-900/30 border border-red-300 dark:border-red-700 rounded-lg p-3">
                  <p className="text-sm text-red-800 dark:text-red-200">{saveError}</p>
                </div>
              )}

              {/* Rent Transfer Section — hidden when rent is already handled by auto-deposit */}
              {rentConfig && !(confirmedDepositEntries?.some(e => e.isRentAccount && !e.skip)) && (
                <EodRentTransferSection
                  defaultAmount={Math.ceil(rentConfig.config.dailyTransferAmount)}
                  monthlyRent={rentConfig.config.monthlyRentAmount}
                  currentBalance={rentConfig.account?.balance ?? 0}
                  included={includeRentTransfer}
                  amount={rentTransferAmount}
                  alreadyTransferred={rentAlreadyTransferred}
                  onChange={(amt, inc) => { setRentTransferAmount(amt); setIncludeRentTransfer(inc) }}
                />
              )}

              <div className="flex justify-end gap-3">
                <button
                  onClick={() => {
                    setShowSaveModal(false)
                    setSaveError(null)
                  }}
                  disabled={saving}
                  className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveReport}
                  disabled={saving || !confirmName.trim() || !cashCounted.trim()}
                  className="px-6 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed font-bold"
                >
                  {saving ? '💾 Saving...' : '💾 Save & Lock'}
                </button>
              </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
  )
}
