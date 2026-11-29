'use client'

// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';

// IMMEDIATE LOG - This will show as soon as the file is loaded
console.log('🔥🔥🔥 [Restaurant POS] MODULE LOADED 🔥🔥🔥')

import { BusinessTypeRoute } from '@/components/auth/business-type-route'
import { PosQuickLinks } from '@/components/pos/pos-quick-links'
import { BusinessTypeRedirect } from '@/components/business-type-redirect'
import { BarcodeScanner } from '@/components/universal/barcode-scanner'
import { UniversalProduct } from '@/components/universal/product-card'
import { useState, useEffect, useRef, useMemo } from 'react'
import { useToastContext } from '@/components/ui/toast'
import { useAlert } from '@/components/ui/confirm-modal'
import { findPriceChanges, priceChangeAlert, lineIdsFromCartId } from '@/lib/pos/price-check'
import { CollapsibleSection } from '@/components/ui/collapsible-section'
import { useSession } from 'next-auth/react'

import { useRouter } from 'next/navigation'
import { useSearchParams } from 'next/navigation'
import { SessionUser } from '@/lib/permission-utils'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { usePrintPreferences } from '@/hooks/use-print-preferences'
import Link from 'next/link'
import { formatDateTime, formatDate } from '@/lib/date-format'
import { ReceiptPrintManager } from '@/lib/receipts/receipt-print-manager'
import { UnifiedReceiptPreviewModal } from '@/components/receipts/unified-receipt-preview-modal'
import { buildReceiptWithBusinessInfo } from '@/lib/printing/receipt-builder'
import { generatePlainTextReceipt } from '@/lib/printing/plain-text-receipt'
import type { ReceiptData } from '@/types/printing'
import { formatDuration, formatDataAmount } from '@/lib/printing/format-utils'
import { useCustomerDisplaySync, useOpenCustomerDisplay } from '@/hooks/useCustomerDisplaySync'
import { globalBarcodeService } from '@/lib/services/global-barcode-service'
import { usePosQuickEditMode } from '@/hooks/use-pos-quick-edit-mode'
import { QuickEditModeButtons } from '@/components/pos/quick-edit-mode-buttons'
import { QuickEditCardButton } from '@/components/pos/quick-edit-card-button'
import { ImageUploadDialog } from '@/components/pos/image-upload-dialog'
import { PriceEditDialog } from '@/components/pos/price-edit-dialog'
import { SyncMode } from '@/lib/customer-display/sync-manager'
import { isMobileDevice } from '@/lib/workstation-agents/local-agent-sync'
import { useGlobalCart } from '@/contexts/global-cart-context'
import { ManualEntryTab } from '@/components/pos/manual-entry-tab'
import type { ManualCartItem } from '@/components/pos/manual-entry-tab'
import { ManualOrderSummary } from '@/components/pos/manual-order-summary'
import { CloseBooksBanner } from '@/components/pos/close-books-banner'
import { AddStockPanel } from '@/components/clothing/add-stock-panel'
import { BulkStockPanel } from '@/components/inventory/bulk-stock-panel'
import { MealProgramPanel } from '@/components/restaurant/meal-program/MealProgramPanel'
import { MealProgramDetailsModal } from '@/components/restaurant/meal-program/MealProgramDetailsModal'
import { CustomerLookup } from '@/components/pos/customer-lookup'
import { RecordExpenseModal } from '@/components/restaurant/expenses/record-expense-modal'
import { RecordExpenseButton } from '@/components/restaurant/expenses/record-expense-button'
import { SalespersonSelector, type SelectedSalesperson } from '@/components/pos/salesperson-selector'
import { TargetProgressWidget } from '@/components/business-targets/target-progress-widget'
import { CustomerQuickRegister } from '@/components/pos/customer-quick-register'
import { useCustomerRewards } from '@/app/universal/pos/hooks/useCustomerRewards'
import type { CustomerReward } from '@/app/universal/pos/hooks/useCustomerRewards'
import { useCoupon } from '@/app/universal/pos/hooks/useCoupon'
import { SalesPerfBadge, DEFAULT_SALES_PERF_THRESHOLDS } from '@/components/pos/SalesPerfBadge'
import { TodayExpensesWidget } from '@/components/pos/TodayExpensesWidget'
import type { SalesPerfThresholds } from '@/components/pos/SalesPerfBadge'
import { calcEcocashFeeFromBusiness, getEcocashSummary } from '@/lib/ecocash-utils'
import { getCashRoundingConfig, calcCashRounding, distributeRoundingAdjustment } from '@/lib/cash-rounding-utils'
import type { AYLILine } from '@/lib/cash-rounding-utils'
import { useTimeDisplay } from '@/hooks/use-time-display'
import { generateDeliveryKitchenReceipt, generateDeliveryCustomerReceipt, generateSampleOfferReceipt } from '@/lib/printing/receipt-templates'
import { GiveSampleModal, RedeemSampleModal, SampleSubstituteModal, filterAllowedFreeItems } from '@/components/pos/sample-offers'
import { printRawEscPos, escPosToBase64 } from '@/lib/printing/raw-escpos-dispatch'
import type { PendingSample, ValidatedSampleOffer, SampleProductOption, RedeemedOfferItem } from '@/components/pos/sample-offers'
import type { DeliveryReceiptData } from '@/lib/printing/receipt-templates'
import { generateBarcodeEscPos } from '@/lib/printing/card-print-utils'
import { ManagerOverrideModal, type OrderSummary as CancelOrderSummary } from '@/components/manager-override/manager-override-modal'
import { generateWifiFlierPdf, WifiFlierData } from '@/lib/wifi-flier-pdf'
import { WeighItemModal } from '@/components/pos/WeighItemModal'
import { AYLIComboModal, type AYLIComboData } from '@/components/pos/AYLIComboModal'
import { useScale } from '@/contexts/ScaleContext'

interface MenuItem {
  id: string
  name: string
  price: number
  category: string
  // optional/extended fields mapped from UniversalProduct
  isAvailable?: boolean
  isCombo?: boolean
  comboItems?: any[]  // Combo contents for display (products, WiFi tokens, etc.)
  requiresCompanionItem?: boolean
  originalPrice?: number | null
  discountPercent?: number | null
  spiceLevel?: number | null
  preparationTime?: number | null
  imageUrl?: string  // Product image for customer display
  variants?: Array<{ id: string; name?: string; price?: number; isAvailable?: boolean }>
  soldToday?: number
  soldYesterday?: number
  firstSoldTodayAt?: string | null
  isInventoryTracked?: boolean
  stockQuantity?: number
  reorderLevel?: number
  isSoldByWeight?: boolean
  pricePerKg?: number | null
  menuNumber?: string | null
}

interface CartItem extends MenuItem {
  quantity: number
  isTodaysSpecial?: boolean
  dailySpecialId?: string
  isTodaysSpecialAddOn?: boolean
  isTodaysSpecialCredit?: boolean
  forProductId?: string  // on credit lines: the add-on product it offsets
}

interface TodaysSpecialAddOn {
  addOnId: string
  productId: string
  productName: string
  quantity: number
  unitPrice: number
  sortOrder: number
  imageUrl: string | null
}

interface TodaysSpecial {
  specialId: string
  productId: string
  productName: string
  menuNumber: string | null
  basePrice: number
  specialPrice: number
  includeWifi: boolean
  bulletPoints: string[]
  imageUrl: string | null
  addOns: TodaysSpecialAddOn[]
}

export default function RestaurantPOS() {
  // IMMEDIATE LOG - This will show when component renders
  console.log('🚀🚀🚀 [Restaurant POS] COMPONENT RENDERING 🚀🚀🚀')

  const searchParams = useSearchParams()
  const [menuItems, setMenuItems] = useState<MenuItem[]>([])
  // Ref so the pos:add-to-cart event handler always reads the latest menu items
  const menuItemsRef = useRef<MenuItem[]>([])
  useEffect(() => { menuItemsRef.current = menuItems }, [menuItems])
  // Ref so the pos:add-to-cart event handler can call addToCart without capturing
  // a TDZ reference (addToCart is declared later in the component body)
  const addToCartRef = useRef<((item: MenuItem) => void) | null>(null)
  const autoAddProductIdRef = useRef<string | null>(null)
  const autoAddVariantIdRef = useRef<string | null>(null)
  const submitInFlightRef = useRef<{ current: boolean } | any>({ current: false })
  const menuSectionRef = useRef<HTMLDivElement>(null)
  const [orderSubmitting, setOrderSubmitting] = useState(false)
  // Ref-based guard to prevent duplicate print calls (more reliable than state)
  const printInFlightRef = useRef(false)
  // Stable ref to sendToDisplay so barcode-scan handler (empty-deps effect) always calls the latest version
  const sendToDisplayRef = useRef<((type: string, payload: Record<string, unknown>) => void) | null>(null)
  // In-progress AYLI combo virtual cart item — injected into broadcastCartState so the customer
  // display sees the combo being built before it's confirmed and added to the real cart
  const aylicInProgressRef = useRef<any>(null)
  const [cart, setCart] = useState<CartItem[]>([])
  const [todaysSpecial, setTodaysSpecial] = useState<TodaysSpecial | null>(null)
  const todaysSpecialRef = useRef<TodaysSpecial | null>(null)
  useEffect(() => { todaysSpecialRef.current = todaysSpecial }, [todaysSpecial])
  const [weighingItem, setWeighingItem] = useState<MenuItem | null>(null)
  const [aylicSession, setAylicSession] = useState<any | null>(null)  // active AYLI combo being built
  const [aylicCombos, setAylicCombos] = useState<any[]>([])           // loaded combo definitions
  const [selectedCustomer, setSelectedCustomer] = useState<{ id: string; customerNumber: string; name: string; email?: string; phone?: string; address?: string; city?: string; customerType: string; creditBalance?: number; isBlacklisted?: boolean; blacklistReason?: string | null } | null>(null)
  const [selectedSalesperson, setSelectedSalesperson] = useState<SelectedSalesperson | null>(null)
  const selectedSalespersonRef = useRef<SelectedSalesperson | null>(null)
  const [appliedReward, setAppliedReward] = useState<CustomerReward | null>(null)
  const [skipRewardThisTime, setSkipRewardThisTime] = useState(true)
  const autoAppliedForRef = useRef<string | null>(null)

  // Pre-select customer from URL params (barcode scan navigation) or pos:select-customer event
  useEffect(() => {
    const customerId = searchParams.get('customerId')
    const customerNumber = searchParams.get('customerNumber')
    const customerName = searchParams.get('customerName')
    if (customerId && customerNumber && customerName) {
      setSelectedCustomer({ id: customerId, customerNumber, name: customerName, phone: searchParams.get('customerPhone') ?? undefined, customerType: 'INDIVIDUAL' })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const handler = (e: Event) => {
      const c = (e as CustomEvent).detail
      if (c?.id) {
        setSelectedCustomer(c)
        setAppliedReward(null)
        setSkipRewardThisTime(true)
        // Directly notify the display immediately (ref is always current)
        sendToDisplayRef.current?.('SET_CUSTOMER', { customerName: c.name, rewardMessage: null, rewardApplied: false })
      }
    }
    window.addEventListener('pos:select-customer', handler)
    return () => window.removeEventListener('pos:select-customer', handler)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [showQuickRegister, setShowQuickRegister] = useState(false)
  const [showRewardHistory, setShowRewardHistory] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState('all')
  // Category buttons folded to the selected one ("All" at first); ▾ Categories opens them
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const [showWifiFlierModal, setShowWifiFlierModal] = useState(false)
  const [wifiFlierSsid, setWifiFlierSsid] = useState('')
  const [wifiFlierTagline, setWifiFlierTagline] = useState('')
  const [wifiFlierPrinting, setWifiFlierPrinting] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [posMode, setPosMode] = useState<'live' | 'manual' | 'meal_program'>('live')
  const [scaleVisible, setScaleVisible] = useState(false)
  const [scaleEnabled, setScaleEnabled] = useState(true)
  const [scalePricingRules, setScalePricingRules] = useState<any[]>([])
  const { weight: scaleWeight, isConnected: isScaleConnected, tare: tareScale } = useScale()
  const [manualCart, setManualCart] = useState<ManualCartItem[]>([])
  const [manualSuccessActive, setManualSuccessActive] = useState(false)
  const [manualResetTrigger, setManualResetTrigger] = useState(0)
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false)
  const [quickStockBarcode, setQuickStockBarcode] = useState<string | null>(null)
  const [quickStockExistingProduct, setQuickStockExistingProduct] = useState<{ id: string; name: string; variantId?: string } | null>(null)
  const [showBulkStockPanel, setShowBulkStockPanel] = useState(false)
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'MOBILE' | 'ECOCASH' | 'ON_DELIVERY' | 'ON_PICKUP' | 'CREDIT'>('CASH')
  const [ecocashTxCode, setEcocashTxCode] = useState('')
  const [amountReceived, setAmountReceived] = useState('')
  const [cashRoundingApplied, setCashRoundingApplied] = useState(false)
  const [cashRoundedTotal, setCashRoundedTotal] = useState<number | null>(null)
  const [showReceiptModal, setShowReceiptModal] = useState(false)
  const [showReceiptPreview, setShowReceiptPreview] = useState(false)
  const [pendingReceiptData, setPendingReceiptData] = useState<ReceiptData | null>(null)
  const [pendingDeliveryEscPos, setPendingDeliveryEscPos] = useState<string[]>([])
  // MBM-329 — free sample (issue) / sample receipt (redemption)
  const [pendingSample, setPendingSample] = useState<PendingSample | null>(null)
  const [showGiveSample, setShowGiveSample] = useState(false)
  const [redeemSampleCode, setRedeemSampleCode] = useState<string | null>(null) // non-null = modal open
  const [sampleRedemption, setSampleRedemption] = useState<{
    offer: ValidatedSampleOffer
    phone: string
    substitutions: Array<{ lineRole: 'PAID' | 'FREE'; promoItemId?: string | null; originalProductId: string; substituteProductId: string }>
  } | null>(null)
  const [sampleSubTarget, setSampleSubTarget] = useState<{ cartId: string; lineRole: 'PAID' | 'FREE'; originalProductId: string; originalName: string; promoItemId?: string } | null>(null)
  const [pendingSampleEscPos, setPendingSampleEscPos] = useState<string[]>([])
  const pendingSampleEscPosRef = useRef<string[]>([])
  useEffect(() => { pendingSampleEscPosRef.current = pendingSampleEscPos }, [pendingSampleEscPos])
  const [completedOrder, setCompletedOrder] = useState<any>(null)
  // Which token section was just copied, for the inline fade-out
  // confirmation next to that section's Copy button — see
  // copyTokensToClipboard()'s comment for why this isn't a console-only signal.
  const [copiedKind, setCopiedKind] = useState<'wifi' | 'r710' | 'receipt' | null>(null)
  const [copiedVisible, setCopiedVisible] = useState(false)
  const [showCancelModal, setShowCancelModal] = useState(false)
  const [cancelTarget, setCancelTarget] = useState<CancelOrderSummary | null>(null)
  // When non-null: cash amount to collect for a meal program order
  const [mealProgramCashDue, setMealProgramCashDue] = useState<number | null>(null)
  // Pending meal program transaction data (held until payment is confirmed, then submitted to API)
  const [pendingMealTransaction, setPendingMealTransaction] = useState<any>(null)
  // Increment to force-remount MealProgramPanel (resets its internal state)
  const [mealPanelKey, setMealPanelKey] = useState(0)
  const [orderType, setOrderType] = useState<'dine-in' | 'takeaway' | 'delivery'>('dine-in')
  const [deliveryNote, setDeliveryNote] = useState('')
  const [deliveryAccount, setDeliveryAccount] = useState<{ balance: number; isBlacklisted: boolean; blacklistReason?: string } | null>(null)
  const [deliveryAccountLoading, setDeliveryAccountLoading] = useState(false)
  const [applyCredit, setApplyCredit] = useState(true)
  const [saveChangeToCredit, setSaveChangeToCredit] = useState(false)
  const [businessDetails, setBusinessDetails] = useState<any>(null)
  const [taxIncludedInPrice, setTaxIncludedInPrice] = useState(true) // Default: tax included
  const [taxRate, setTaxRate] = useState(0) // Default: 0% - businesses configure their own tax rate
  const [printerId, setPrinterId] = useState<string | null>(null)
  const [isPrinting, setIsPrinting] = useState(false)
  const [dailySales, setDailySales] = useState<any>(null)
  const [financialRefreshKey, setFinancialRefreshKey] = useState(0)
  const [yesterdaySales, setYesterdaySales] = useState<any>(null)
  const [dayBeforeYesterdaySales, setDayBeforeYesterdaySales] = useState<any>(null)
  const [showDailySales, setShowDailySales] = useState(false)
  const [perfThresholds, setPerfThresholds] = useState<SalesPerfThresholds>(DEFAULT_SALES_PERF_THRESHOLDS)
  const [showMealProgramDetails, setShowMealProgramDetails] = useState(false)
  const [recentTransactions, setRecentTransactions] = useState<any[]>([])
  const [showRecentTransactions, setShowRecentTransactions] = useState(false)
  const [lastOrderExpanded, setLastOrderExpanded] = useState(false)
  const [loadingRecent, setLoadingRecent] = useState(false)
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null)
  const [requestingMore, setRequestingMore] = useState<Set<string>>(new Set())
  const [prepRemaining, setPrepRemaining] = useState<Map<string, number>>(new Map())
  const { data: session, status } = useSession()
  const router = useRouter()
  const { preferences, isLoaded: preferencesLoaded, setAutoPrint, setDefaultPrinter } = usePrintPreferences()

  // Use the business permissions context for proper business management
  const {
    currentBusiness,
    currentBusinessId,
    isAuthenticated,
    loading: businessLoading,
    businesses,
    hasPermission
  } = useBusinessPermissionsContext()

  // Get user info
  const sessionUser = session?.user as SessionUser
  const employeeId = sessionUser?.id
  const isAdmin = sessionUser?.role === 'admin'

  // POS Quick-Edit Mode (MBM-290) — Update Images / Adjust Prices directly from the POS
  const canQuickEditPOS = isAdmin || hasPermission('canQuickEditPOSItems')
  const { activeMode: quickEditMode, toggleImageMode, togglePriceMode } = usePosQuickEditMode()
  const [quickEditItem, setQuickEditItem] = useState<MenuItem | null>(null)

  // Customer rewards hook — must be after currentBusinessId is available
  const { rewards: customerRewards, usedRewards: customerUsedRewards } = useCustomerRewards(
    selectedCustomer?.id ?? null,
    currentBusinessId ?? null
  )

  // Coupon hook — reads coupon applied via mini-cart (shared localStorage)
  const { appliedCoupon, removeCoupon } = useCoupon(currentBusinessId ?? undefined)
  const appliedCouponRef = useRef(appliedCoupon)
  useEffect(() => { appliedCouponRef.current = appliedCoupon }, [appliedCoupon])

  // Global UTC/Local time toggle — determines "today" window for sold-today badge counts
  const { useServerTime } = useTimeDisplay()
  const statsTimezone = useServerTime ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone

  // Auto-select deferred payment method when order type changes
  useEffect(() => {
    if (orderType === 'delivery') setPaymentMethod('ON_DELIVERY')
    else if (orderType === 'takeaway') setPaymentMethod('ON_PICKUP')
    else setPaymentMethod('CASH')
  }, [orderType])

  // Fetch credit account whenever a customer is selected (any order type).
  // If the customer was selected from search results, credit data is already present — skip the fetch.
  useEffect(() => {
    if (!selectedCustomer) {
      setDeliveryAccount(null)
      setApplyCredit(true)
      return
    }
    // Credit data pre-loaded from customer search — use it directly
    if (selectedCustomer.creditBalance !== undefined) {
      const bal = selectedCustomer.creditBalance
      setDeliveryAccount({ balance: bal, isBlacklisted: selectedCustomer.isBlacklisted ?? false, blacklistReason: selectedCustomer.blacklistReason ?? undefined })
      setApplyCredit(bal > 0)
      return
    }
    setDeliveryAccountLoading(true)
    fetch(`/api/restaurant/delivery/accounts/${selectedCustomer.id}`)
      .then(r => r.json())
      .then(d => {
        if (d.success) {
          const bal = Number(d.account.balance)
          setDeliveryAccount({ balance: bal, isBlacklisted: d.account.isBlacklisted, blacklistReason: d.account.blacklistReason })
          setApplyCredit(bal > 0)
        }
      })
      .catch(() => {})
      .finally(() => setDeliveryAccountLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustomer?.id])

  // Toast context (hook) must be called unconditionally to preserve hooks order
  const toast = useToastContext()
  const customAlert = useAlert()

  // Global cart context for mini cart sync
  const { cart: globalCart, clearCart: clearGlobalCart, replaceCart: replaceGlobalCart } = useGlobalCart()
  const syncingFromPOS = useRef(false)
  // Only clear global cart when POS cart goes from non-empty → empty (order completed).
  // Prevents wiping mini-cart items when POS mounts with an empty cart-${businessId}.
  const posHadItemsRef = useRef(false)

  // Get or create terminal ID for this POS instance
  const [terminalId] = useState(() => {
    if (typeof window === 'undefined') return 'terminal-default'
    const stored = localStorage.getItem('pos-terminal-id')
    if (stored) return stored
    const newId = `terminal-${Date.now()}`
    localStorage.setItem('pos-terminal-id', newId)
    return newId
  })
  // A phone/tablet has only one screen — there's no second monitor for a
  // customer-facing display to ever go on, so the manual "Open Customer
  // Display" button is pointless there and just invites a confusing popup
  // attempt. Desktop's own auto-launch is handled entirely by Electron's
  // main process (only when it detects a real second monitor) — this page
  // no longer auto-opens anything itself; see initializeDisplay() below.
  const [isMobile] = useState(() => isMobileDevice())

  // Customer Display Sync - broadcast cart updates to customer-facing display
  const { send: sendToDisplay, isConnected: displaySyncConnected } = useCustomerDisplaySync({
    businessId: currentBusinessId || '',
    terminalId,
    mode: SyncMode.BROADCAST,
    autoConnect: true,
    onError: (error) => console.error('[Customer Display] Sync error:', error)
  })

  // Keep sendToDisplayRef in sync so the barcode-scan handler always calls the latest version
  sendToDisplayRef.current = sendToDisplay as unknown as (type: string, payload: Record<string, unknown>) => void

  // Broadcast search term to customer display so it filters the menu panel in real time
  useEffect(() => {
    sendToDisplayRef.current?.('MENU_SEARCH', { searchTerm })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm])

  // "Type anywhere" search shortcut — lets the cashier start typing a menu
  // number or a name without first scrolling up to click the search box.
  // Deliberately narrow so it never competes with a real barcode scan:
  // GlobalBarcodeService (active app-wide) already discards anything shorter
  // than its own minBarcodeLength (default 5) as "not a scan" after its own
  // ~150ms pause, so this only ever redirects buffers shorter than that
  // threshold, and waits a bit longer than GlobalBarcodeService's own delay
  // so a genuine scan always gets first claim on the keystrokes.
  useEffect(() => {
    if (posMode !== 'live') return

    const TYPE_TO_SEARCH_GAP_MS = 80
    const TYPE_TO_SEARCH_DELAY_MS = 220 // longer than GlobalBarcodeService's 150ms
    let buffer = ''
    let lastKeyTime = 0
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const redirectToSearch = (text: string) => {
      setSearchTerm(text)
      const input = searchInputRef.current
      if (input) {
        input.focus()
        requestAnimationFrame(() => {
          const len = input.value.length
          input.setSelectionRange(len, len)
        })
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      // Never intercept while a real input/textarea/select/contenteditable
      // (including the search box itself, or the barcode scanner panel's own
      // input when it's open) already has focus — let it behave normally.
      const target = e.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target as any).isContentEditable) return
      }
      if (showBarcodeScanner) return

      const isChar = e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey
      if (!isChar) {
        if (e.key === 'Enter' && buffer.length > 0) {
          if (timeoutId) clearTimeout(timeoutId)
          const minLen = globalBarcodeService.getMinBarcodeLength()
          if (buffer.length < minLen) redirectToSearch(buffer)
          buffer = ''
        }
        return
      }

      const now = Date.now()
      buffer = (now - lastKeyTime < TYPE_TO_SEARCH_GAP_MS) ? buffer + e.key : e.key
      lastKeyTime = now

      if (timeoutId) clearTimeout(timeoutId)
      timeoutId = setTimeout(() => {
        const minLen = globalBarcodeService.getMinBarcodeLength()
        // Long enough to plausibly be a real barcode — GlobalBarcodeService's
        // own (shorter) timer already claimed it; stay out of the way.
        if (buffer.length >= minLen) { buffer = ''; return }
        redirectToSearch(buffer)
        buffer = ''
      }, TYPE_TO_SEARCH_DELAY_MS)
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (timeoutId) clearTimeout(timeoutId)
    }
  }, [posMode, showBarcodeScanner])

  // Open Customer Display utility
  const { openDisplay } = useOpenCustomerDisplay(currentBusinessId || '', terminalId)
  // MBM-319 — record a purchase as an unpaid expense (paid later via combo request)
  const [showRecordExpense, setShowRecordExpense] = useState(false)
  const [recordExpenseRefresh, setRecordExpenseRefresh] = useState(0) // MBM-325: reload button status

  // Track if cart has been loaded from localStorage to prevent overwriting on mount
  const [cartLoaded, setCartLoaded] = useState(false)

  // Cart validation warning — populated when stale/invalid items are found on load
  const [cartValidationWarnings, setCartValidationWarnings] = useState<Array<{ name: string; reason: string }>>([])
  const [showCartWarning, setShowCartWarning] = useState(false)
  const [showStockTakeWarning, setShowStockTakeWarning] = useState(false)
  const [pendingStockTakeOrderBody, setPendingStockTakeOrderBody] = useState<any>(null)

  // Load cart from localStorage on mount (per-business persistence)
  useEffect(() => {
    if (!currentBusinessId) return

    const doLoad = async () => {
      try {
        const savedCart = localStorage.getItem(`cart-${currentBusinessId}`)
        if (savedCart) {
          let parsedCart: CartItem[] = JSON.parse(savedCart)
          // MBM-329 — sample offer lines need a live, phone-verified redemption; drop them on reload
          parsedCart = parsedCart.filter(i => !(i as any).sampleOfferId)
          console.log('✅ Cart restored from localStorage:', parsedCart.length, 'items')

          // ── Validate cart against DB ──────────────────────────────────────
          if (parsedCart.length > 0) {
            try {
              const res = await fetch('/api/pos/validate-cart', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  businessId: currentBusinessId,
                  items: parsedCart.map(item => ({
                    id: item.id,
                    productId: item.id, // restaurant cart uses menuItem.id as productId
                    variantId: undefined,
                    name: item.name,
                    quantity: item.quantity,
                    attributes: (item as any).attributes,
                  })),
                }),
              })
              if (res.ok) {
                const { valid, invalid } = await res.json()
                if (invalid && invalid.length > 0) {
                  const validIds = new Set((valid as Array<{ id: string }>).map(v => v.id))
                  parsedCart = parsedCart.filter(item => validIds.has(item.id))
                  setCartValidationWarnings(
                    (invalid as Array<{ item: { id: string; name: string }; reason: string }>).map(({ item, reason }) => ({
                      name: item.name,
                      reason,
                    }))
                  )
                  setShowCartWarning(true)
                }
              }
            } catch (valErr) {
              console.warn('[Cart Validate] Validation request failed, loading cart as-is:', valErr)
            }
          }

          setCart(parsedCart)
        } else {
          // CRITICAL: Clear cart when switching to a business with no saved cart
          setCart([])
          console.log('🔄 Switched to business with no saved cart - cart cleared')
        }
      } catch (error) {
        console.error('Failed to load cart from localStorage:', error)
        setCart([]) // Clear cart on error
      } finally {
        setCartLoaded(true)
      }
    }

    doLoad()
  }, [currentBusinessId])

  // Save cart to localStorage whenever it changes (but only after initial load)
  useEffect(() => {
    if (!currentBusinessId || !cartLoaded) return

    try {
      localStorage.setItem(`cart-${currentBusinessId}`, JSON.stringify(cart))
      console.log('💾 Cart saved to localStorage:', cart.length, 'items')
    } catch (error) {
      console.error('Failed to save cart to localStorage:', error)
    }
  }, [cart, currentBusinessId, cartLoaded])

  // Listen for pos:add-to-cart dispatched by GlobalBarcodeModal when a product
  // is found in this business while on a POS page.
  useEffect(() => {
    const handler = (e: Event) => {
      const { productId, variantId, productName, price } = (e as CustomEvent).detail
      if (!productId) return
      // Try to find the already-loaded menu item first (preserves stock, WiFi token flags, etc.)
      const itemId = variantId ? `${productId}-${variantId}` : productId
      const found = menuItemsRef.current.find(m => m.id === itemId || m.id === productId)
      if (found) {
        addToCartRef.current?.(found)
      } else {
        // Fallback: construct a minimal item from the scan data
        const scannedItem: MenuItem = {
          id: itemId,
          name: productName || 'Scanned Item',
          price: price || 0,
          category: 'scanned',
          isAvailable: true,
        }
        addToCartRef.current?.(scannedItem)
      }
    }
    window.addEventListener('pos:add-to-cart', handler)
    return () => window.removeEventListener('pos:add-to-cart', handler)
  }, [])

  // Listen for pos:add-inventory-item-to-cart from GlobalBarcodeModal (when already on POS)
  useEffect(() => {
    const handler = (e: Event) => {
      const item = (e as CustomEvent).detail
      if (!item?.inventoryItemId) return
      const cartItem: any = {
        id: `inv_${item.inventoryItemId}`,
        name: item.productName ?? item.name ?? 'Item',
        price: parseFloat(item.price ?? item.sellingPrice ?? 0),
        category: 'inventory',
        isAvailable: true,
        attributes: { isInventoryItem: true, inventoryItemId: item.inventoryItemId },
      }
      addToCartRef.current?.(cartItem)
    }
    window.addEventListener('pos:add-inventory-item-to-cart', handler)
    return () => window.removeEventListener('pos:add-inventory-item-to-cart', handler)
  }, [])

  // Listen for pos:add-custom-bulk-to-cart from GlobalBarcodeModal (when already on POS)
  useEffect(() => {
    const handler = (e: Event) => {
      const bulk = (e as CustomEvent).detail
      if (!bulk?.id) return
      const cartItem: any = {
        id: `cbulk_${bulk.id}_${Date.now()}`,
        name: bulk.name || `Bulk - ${bulk.batchNumber}`,
        price: parseFloat(bulk.unitPrice ?? 0),
        category: 'bulk',
        isAvailable: true,
        attributes: { isCustomBulk: true, customBulkId: bulk.id },
      }
      addToCartRef.current?.(cartItem)
    }
    window.addEventListener('pos:add-custom-bulk-to-cart', handler)
    return () => window.removeEventListener('pos:add-custom-bulk-to-cart', handler)
  }, [])

  // Store pending inventory item to add once cart has finished loading from localStorage
  const pendingInventoryItemRef = useRef<any>(null)

  // Step 1: Capture addProduct from URL ONCE on mount.
  // Use window.history.replaceState (synchronous) so React Strict Mode's second
  // mount sees a clean URL and doesn't re-capture the same product twice.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const addProductId = params.get('addProduct')
    const autoAdd = params.get('autoAdd')
    if (!addProductId || autoAdd !== 'true') return
    autoAddProductIdRef.current = addProductId
    autoAddVariantIdRef.current = params.get('variantId')
    window.history.replaceState({}, '', window.location.pathname)
  }, [])

  // Step 2: Once menu items AND cart are loaded, add the captured product exactly once.
  // Waits for cartLoaded so we can see the restored localStorage cart and skip the
  // auto-add if the item is already present (prevents doubling on repeated test scans).
  useEffect(() => {
    if (!autoAddProductIdRef.current || menuItems.length === 0 || !cartLoaded) return
    const productId = autoAddProductIdRef.current
    const variantId = autoAddVariantIdRef.current
    autoAddProductIdRef.current = null  // clear immediately — prevents any re-run
    autoAddVariantIdRef.current = null

    const itemId = variantId ? `${productId}-${variantId}` : productId
    const found = menuItemsRef.current.find(m => m.id === itemId || m.id === productId)

    // Not found or weight fields missing — fetch directly from inventory API
    if (!found || (found.isSoldByWeight && !found.pricePerKg)) {
      ;(async () => {
        try {
          const res = await fetch(`/api/inventory/${currentBusinessId}/items/${productId}`)
          if (!res.ok) return
          const data = await res.json()
          const item = data.data
          if (!item) return
          if (item.isSoldByWeight && item.pricePerKg) {
            setWeighingItem({
              id: item.id,
              name: item.name,
              price: 0,
              pricePerKg: Number(item.pricePerKg),
              isSoldByWeight: true,
              category: item.category || 'General',
            } as any)
          } else if (!found) {
            // Normal product fallback — shouldn't happen but safe
            console.warn('[POS] auto-add: product not found in menu list', productId)
          }
        } catch (e) {
          console.error('❌ Auto-add: fetch failed', e)
        }
      })()
      return
    }

    // Sell-by-weight: open the weigh modal instead of directly adding to cart
    if (found.isSoldByWeight && found.pricePerKg) {
      setWeighingItem(found)
      return
    }

    // Use setCart directly (not addToCart) so we can skip if already in cart.
    // Cart may have been restored from localStorage — adding again would double-count.
    setCart(prev => {
      if (prev.some(i => i.id === found.id)) return prev  // already in cart — skip
      return [...prev, { ...found, quantity: 1 }]
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuItems, cartLoaded])

  // Fetch inventory item from URL param and add to cart once addToCartRef is ready
  useEffect(() => {
    const addInventoryItemId = searchParams?.get('addInventoryItem')
    if (!addInventoryItemId) return
    ;(async () => {
      try {
        const res = await fetch(`/api/clothing/inventory/item/${addInventoryItemId}`)
        if (!res.ok) return
        const data = await res.json()
        if (data.success && data.item) {
          const inv = data.item
          const cartItem = {
            id: `inv_${inv.inventoryItemId || inv.id}`,
            name: inv.name,
            price: Number(inv.sellingPrice ?? inv.price ?? 0),
            category: 'inventory',
            isAvailable: true,
            attributes: { isInventoryItem: true, inventoryItemId: inv.inventoryItemId || inv.id },
          }
          // addToCartRef is kept current on every render — safe to call directly
          addToCartRef.current?.(cartItem)
        }
        router.replace(window.location.pathname)
      } catch (err) {
        console.error('Error fetching inventory item for restaurant POS:', err)
      }
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // Fetch scale enabled flag — hides the Scale button when integration is disabled
  useEffect(() => {
    if (!currentBusinessId) return
    fetch(`/api/scale-config?businessId=${currentBusinessId}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data && data.scaleEnabled === false) {
          setScaleEnabled(false)
          setScaleVisible(false)
        }
      })
      .catch(() => {})
  }, [currentBusinessId])

  // Fetch SALE pricing rules and reload menu items whenever the scale panel opens
  useEffect(() => {
    if (!scaleVisible || !currentBusinessId) return
    fetch(`/api/weight-pricing-rules?businessId=${currentBusinessId}`)
      .then(r => r.json())
      .then(data => setScalePricingRules(
        (Array.isArray(data) ? data : []).filter((r: any) => r.ruleType === 'SALE' && r.isActive)
      ))
      .catch(() => {})
    // Reload menu items so sell-by-weight cards are always current when panel opens
    loadMenuItems()
  }, [scaleVisible, currentBusinessId])

  // Handle addCustomBulk URL param — navigated here from GlobalBarcodeModal "Add to Cart" on another business
  useEffect(() => {
    const addCustomBulkId = searchParams?.get('addCustomBulk')
    if (!addCustomBulkId) return
    ;(async () => {
      try {
        const res = await fetch(`/api/custom-bulk/${addCustomBulkId}`)
        if (!res.ok) return
        const d = await res.json()
        if (d.success && d.data) {
          const bulk = d.data
          const cartItem: any = {
            id: `cbulk_${bulk.id}`,
            name: bulk.name,
            price: Number(bulk.unitPrice ?? 0),
            category: bulk.category?.name || 'bulk',
            isAvailable: true,
            attributes: { isCustomBulk: true, customBulkId: bulk.id },
          }
          addToCartRef.current?.(cartItem)
        }
        router.replace(window.location.pathname)
      } catch (err) {
        console.error('Error fetching custom bulk for restaurant POS:', err)
      }
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // Auto-apply first available ISSUED reward when customer rewards load (skip if coupon active)
  useEffect(() => {
    if (!selectedCustomer || appliedReward || customerRewards.length === 0) return
    if (autoAppliedForRef.current === selectedCustomer.id) return
    if (appliedCouponRef.current) return // Cannot combine coupon + reward
    autoAppliedForRef.current = selectedCustomer.id
    setAppliedReward(customerRewards[0])
    setSkipRewardThisTime(true) // Loaded but not applied — customer must opt in
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerRewards])

  // Sync POS cart to global cart to keep mini cart in sync
  useEffect(() => {
    if (!currentBusinessId || !cartLoaded) return

    try {
      if (cart.length > 0) {
        posHadItemsRef.current = true
        syncingFromPOS.current = true
        // Replace global cart to match POS cart exactly
        const globalCartItems = cart.map(item => ({
          productId: item.id,
          variantId: item.variants?.[0]?.id || item.id, // Use first variant or item id
          name: item.name,
          sku: item.variants?.[0]?.sku || item.barcode || item.id, // Use variant SKU, barcode, or fallback to ID
          price: item.price,
          quantity: item.quantity,
          attributes: (item as any).attributes || {},
          imageUrl: item.imageUrl,
          // Include combo data for mini cart display
          isCombo: (item as any).isCombo || false,
          comboItems: (item as any).comboItems || null
        }))
        replaceGlobalCart(globalCartItems)
      } else if (posHadItemsRef.current) {
        // Cart went from non-empty → empty (order completed) — clear mini cart too
        syncingFromPOS.current = true
        replaceGlobalCart([])
      }
      // else: POS mounted with empty cart (no prior session) — leave mini cart untouched
    } catch (error) {
      console.error('❌ [Restaurant POS] Failed to sync to global cart:', error)
    } finally {
      setTimeout(() => { syncingFromPOS.current = false }, 50)
    }
  }, [cart, currentBusinessId, cartLoaded, replaceGlobalCart])

  // Sync global cart → POS cart when mini cart removes or clears items
  useEffect(() => {
    if (!currentBusinessId || !cartLoaded || syncingFromPOS.current) return

    if (globalCart.length === 0) {
      setCart([])
    } else {
      setCart(prev => prev.filter(item => {
        const variantId = item.variants?.[0]?.id || item.id
        return globalCart.some(g => g.variantId === variantId)
      }))
    }
  }, [globalCart, currentBusinessId, cartLoaded])

  // Broadcast cart state to customer display after cart is loaded, and again
  // the moment the sync channel confirms it's actually connected — e.g. a
  // cross-business "Add to Cart" navigation reloads this page fresh, and an
  // item can get added before the channel finishes connecting. Sends made
  // before that point are only best-effort queued; re-broadcasting on the
  // confirmed-connected transition guarantees the display converges to the
  // real cart immediately, instead of only updating on the next cart edit.
  useEffect(() => {
    if (!currentBusinessId || !cartLoaded || !terminalId) return

    // Broadcast the current cart state to customer display
    broadcastCartState(cart)
  }, [cartLoaded, currentBusinessId, terminalId, displaySyncConnected])

  // Signal active business to customer display when business changes
  useEffect(() => {
    if (!currentBusinessId) {
      return
    }

    let isActive = true

    async function initializeDisplay() {
      try {
        // CRITICAL: Signal which business is active FIRST
        // This allows customer display to work with multiple businesses
        console.log('[POS] Signaling active business:', currentBusinessId)
        sendToDisplay('SET_ACTIVE_BUSINESS', {
          subtotal: 0,
          tax: 0,
          total: 0
        })

        // Deliberately no auto-openDisplay() here any more. On Electron,
        // the customer window is already created natively by main.js
        // (only when it detects a real second monitor) before this page
        // ever loads — calling openDisplay() here too risked opening a
        // second, redundant window via the renderer's own window.open().
        // On a plain desktop browser, opening a display window/prompting
        // for the Window Management API permission without the user
        // having asked for it is exactly the unwanted auto-launch this
        // removes — the "🖥️ Display" button below is how that's opened
        // now, a deliberate click, same as it always should have been.

        // Fetch full business details from API to get all fields
        const response = await fetch(`/api/business/${currentBusinessId}`)
        if (!response.ok) {
          return
        }
        const data = await response.json()
        const businessData = data.business

        // Store tax settings from business data
        if (businessData) {
          setTaxIncludedInPrice(businessData.taxIncludedInPrice ?? true)
          setTaxRate(businessData.taxRate ? Number(businessData.taxRate) : 0) // Default to 0, let admin configure
          console.log('[POS] Tax settings:', {
            taxIncludedInPrice: businessData.taxIncludedInPrice,
            taxRate: businessData.taxRate
          })
        }

        // Fetch employee photo before the delay so it's ready when greeting is sent
        const photoData = await fetch('/api/employees/my-photo').then(r => r.json()).catch(() => ({}))

        // Wait for BroadcastChannel to initialize on BOTH windows
        await new Promise(resolve => setTimeout(resolve, 2000))

        if (!isActive) return

        // Send employee greeting only (business info comes from customer display API)
        // Use selected salesperson if already set from localStorage restore (fires before this 2000ms delay)
        const sp = selectedSalespersonRef.current
        const greetingData = {
          employeeName: sp?.name || sessionUser?.name || 'Staff',
          employeePhotoUrl: sp?.photoUrl || photoData?.profilePhotoUrl || undefined,
          subtotal: 0,
          tax: 0,
          total: 0
        }

        sendToDisplay('SET_GREETING', greetingData)

        // Set page context to POS
        sendToDisplay('SET_PAGE_CONTEXT', {
          pageContext: 'pos',
          subtotal: 0,
          tax: 0,
          total: 0
        })
      } catch (error) {
        console.error('[POS] Failed to initialize customer display:', error)
      }
    }

    initializeDisplay()

    // Cleanup: Set context back to marketing when unmounting
    return () => {
      isActive = false
      sendToDisplay('SET_PAGE_CONTEXT', {
        pageContext: 'marketing',
        subtotal: 0,
        tax: 0,
        total: 0
      })
    }
  // IMPORTANT: Re-run when currentBusinessId changes to signal business switch
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBusinessId])

  // Notify customer display when selected customer, reward, or reward opt-in changes
  useEffect(() => {
    // Don't send null — greeting persists until explicitly cleared (Cancel Order / Payment Complete)
    if (!selectedCustomer) return

    let rewardMessage: string | null = null
    let rewardApplied = false
    if (appliedReward) {
      const parts = [
        Number(appliedReward.rewardAmount) > 0 && `$${Number(appliedReward.rewardAmount).toFixed(2)} reward`,
        appliedReward.rewardProduct && `Free ${appliedReward.rewardProduct.name}`,
        appliedReward.wifiConfig && `Free WiFi (${appliedReward.wifiConfig.name})`,
      ].filter(Boolean).join(' + ')
      if (!skipRewardThisTime) {
        rewardMessage = `✅ ${parts} applied to this order!`
        rewardApplied = true
      } else {
        rewardMessage = `🎁 You have a ${parts} waiting — ask your cashier!`
      }
    }
    sendToDisplay('SET_CUSTOMER', {
      customerName: selectedCustomer.name,
      rewardMessage,
      rewardApplied,
    })
  }, [selectedCustomer, appliedReward, skipRewardThisTime])


  // Broadcast cart state to customer display
  const broadcastCartState = (cartItems: CartItem[]) => {
    // Merge in-progress AYLI combo (if one is being built) so customer sees live weighing
    const allItems = aylicInProgressRef.current ? [...cartItems, aylicInProgressRef.current as CartItem] : cartItems
    console.log('[POS] Broadcasting cart state, items:', allItems.length)
    const subtotal = allItems.reduce((sum, item) => sum + (Number(item.price) * item.quantity), 0)

    // Calculate tax and total based on business settings
    let tax: number
    let total: number

    if (taxIncludedInPrice) {
      // Tax is embedded in prices - calculate for display
      // Formula: embedded tax = subtotal * (rate / (100 + rate))
      tax = subtotal * (taxRate / (100 + taxRate))
      total = subtotal // Total equals subtotal (tax already included)
    } else {
      // Tax is NOT included, add it to subtotal
      tax = subtotal * (taxRate / 100)
      total = subtotal + tax
    }

    const rewardCredit = (appliedReward && !skipRewardThisTime)
      ? Math.min(Number(appliedReward.rewardAmount), subtotal)
      : 0
    const discountedTotal = Math.max(0, total - rewardCredit)

    // Build reward available hint (shown in cart when reward exists but not yet applied and payment not started)
    let rewardAvailableMessage: string | undefined
    if (appliedReward && skipRewardThisTime && !showPaymentModal) {
      const parts = [
        Number(appliedReward.rewardAmount) > 0 && `$${Number(appliedReward.rewardAmount).toFixed(2)} reward`,
        appliedReward.rewardProduct && `Free ${appliedReward.rewardProduct.name}`,
        appliedReward.wifiConfig && `Free WiFi (${appliedReward.wifiConfig.name})`,
      ].filter(Boolean).join(' + ')
      rewardAvailableMessage = `🎁 You have a ${parts} — ask cashier to apply!`
    }

    const cartMessage = {
      items: allItems.map(item => ({
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        price: Number(item.price),
        variant: item.category,
        imageUrl: item.imageUrl,
        isCombo: (item as any).isCombo || false,
        comboItems: (item as any).comboItems || null,
        isAYLICombo: (item as any).isAYLICombo || false,
        aylicData: (item as any).aylicData || null,
        isTodaysSpecial: (item as any).isTodaysSpecial || false,
        isTodaysSpecialAddOn: (item as any).isTodaysSpecialAddOn || false,
        isTodaysSpecialCredit: (item as any).isTodaysSpecialCredit || false,
        originalPrice: (item as any).originalPrice ?? null,
      })),
      subtotal,
      tax,
      total: discountedTotal,
      discountAmount: rewardCredit > 0 ? rewardCredit : undefined,
      discountLabel: rewardCredit > 0 ? `Reward (${appliedReward!.couponCode})` : undefined,
      rewardAvailableMessage,
    }

    console.log('[POS] Sending CART_STATE:', {
      subtotal,
      tax,
      total,
      taxIncludedInPrice,
      taxRate
    })

    // CRITICAL: Signal active business, page context, then cart state
    // This ensures customer display shows the correct business even if it opens after POS
    sendToDisplay('SET_ACTIVE_BUSINESS', {
      subtotal: 0,
      tax: 0,
      total: 0
    })

    sendToDisplay('SET_PAGE_CONTEXT', {
      pageContext: 'pos',
      subtotal: 0,
      tax: 0,
      total: 0
    })

    sendToDisplay('CART_STATE', cartMessage)
  }

  // Sync cart state whenever cart changes AND periodically for reliability
  useEffect(() => {
    if (!currentBusinessId) return

    // Immediate sync when cart changes
    broadcastCartState(cart)

    // Periodic sync every 3 seconds to ensure customer display stays in sync
    // This handles cases where messages might be lost or pages refreshed
    const syncInterval = setInterval(() => {
      broadcastCartState(cart)
    }, 3000)

    return () => clearInterval(syncInterval)
  }, [cart, currentBusinessId, taxIncludedInPrice, taxRate, appliedReward, skipRewardThisTime, showPaymentModal])

  // Broadcast payment amount updates to customer display
  useEffect(() => {
    if (!showPaymentModal || !amountReceived) return

    const subtotal = cart.reduce((sum, item) => sum + (Number(item.price) * item.quantity), 0)
    const tax = taxIncludedInPrice
      ? subtotal * (taxRate / (100 + taxRate))
      : subtotal * (taxRate / 100)
    const baseTotal = taxIncludedInPrice ? subtotal : subtotal + tax
    const total = Math.max(0, baseTotal - rewardCredit - couponDiscount)
    // Cash rounding (amber panel below) adjusts the total the cashier and
    // customer actually settle on — this effect used to ignore it entirely
    // and recompute the pre-rounding total on every keystroke in "Amount
    // Received," silently clobbering the correctly-rounded PAYMENT_STARTED
    // broadcast sent when rounding was confirmed. Matches the same
    // effectiveTotal pattern used at order-submission time below.
    const effectiveTotal = (paymentMethod === 'CASH' && cashRoundedTotal !== null) ? cashRoundedTotal : total
    const tendered = parseFloat(amountReceived) || 0
    // A5 — subtract credit before computing EcoCash display total
    const creditAvailableForDisplay = (applyCredit && (deliveryAccount?.balance ?? 0) > 0 && orderType !== 'delivery')
      ? Math.min(deliveryAccount!.balance, effectiveTotal) : 0
    const ecoBaseForDisplay = Math.max(0, effectiveTotal - creditAvailableForDisplay)
    const displayTotal2 = paymentMethod === 'ECOCASH'
      ? getEcocashSummary(ecoBaseForDisplay, currentBusiness).total
      : effectiveTotal

    sendToDisplay('PAYMENT_AMOUNT', {
      subtotal,
      tax,
      total: displayTotal2,
      amountTendered: tendered,
      paymentMethod: paymentMethod
    })
  }, [amountReceived, showPaymentModal, cart, taxRate, taxIncludedInPrice, paymentMethod, cashRoundedTotal])

  // Re-broadcast PAYMENT_STARTED when payment method changes inside the modal
  // (handles switching to EcoCash after modal is already open)
  useEffect(() => {
    if (!showPaymentModal) return
    const subtotal = cart.reduce((sum, item) => sum + (Number(item.price) * item.quantity), 0)
    const tax = taxIncludedInPrice
      ? subtotal * (taxRate / (100 + taxRate))
      : subtotal * (taxRate / 100)
    const baseTotal = taxIncludedInPrice ? subtotal : subtotal + tax
    const total = Math.max(0, baseTotal - rewardCredit - couponDiscount)
    // See the PAYMENT_AMOUNT effect above — same rounding-clobbering bug:
    // switching payment method after rounding was confirmed must not
    // silently revert the customer display back to the pre-rounding total.
    const effectiveTotal = (paymentMethod === 'CASH' && cashRoundedTotal !== null) ? cashRoundedTotal : total
    // A5 — subtract credit before computing EcoCash display total
    const creditAvailableForStarted = (applyCredit && (deliveryAccount?.balance ?? 0) > 0 && orderType !== 'delivery')
      ? Math.min(deliveryAccount!.balance, effectiveTotal) : 0
    const ecoBaseForStarted = Math.max(0, effectiveTotal - creditAvailableForStarted)
    const { fee, total: displayTotal } = paymentMethod === 'ECOCASH'
      ? getEcocashSummary(ecoBaseForStarted, currentBusiness)
      : { fee: 0, total: effectiveTotal }
    sendToDisplay('PAYMENT_STARTED', {
      subtotal, tax,
      total: displayTotal,
      ecocashFee: fee,
      paymentMethod
    })
  }, [paymentMethod, showPaymentModal, cashRoundedTotal])

  // Check if current business is a restaurant business
  const isRestaurantBusiness = currentBusiness?.businessType === 'restaurant'

  const categories = ['all', 'combos', 'appetizers', 'mains', 'desserts', 'beverages', 'esp32-wifi', 'r710-wifi']

  // Category label formatter
  const getCategoryLabel = (category: string) => {
    const labels: Record<string, string> = {
      'all': 'All',
      'combos': 'Combos',
      'appetizers': 'Appetizers',
      'mains': 'Mains',
      'desserts': 'Desserts',
      'beverages': 'Beverages',
      'esp32-wifi': '📡 ESP32 WiFi',
      'r710-wifi': '📶 R710 WiFi'
    }
    return labels[category] || category.charAt(0).toUpperCase() + category.slice(1)
  }

  const handlePrintWifiFlier = async () => {
    if (!currentBusiness?.id) return
    setWifiFlierPrinting(true)
    try {
      const res = await fetch(`/api/business/${currentBusiness.id}/wifi-flier-data`)
      if (!res.ok) throw new Error('Failed to load flier data')
      const { data } = await res.json() as { data: WifiFlierData }
      generateWifiFlierPdf({ ...data, ssid: wifiFlierSsid || null, tagline: wifiFlierTagline || undefined })
      setShowWifiFlierModal(false)
    } catch {
      toast.error('Failed to generate WiFi flier PDF')
    } finally {
      setWifiFlierPrinting(false)
    }
  }

  // Pre-populate SSID when switching to a WiFi category (R710 has it stored; ESP32 does not)
  useEffect(() => {
    if ((selectedCategory === 'esp32-wifi' || selectedCategory === 'r710-wifi') && currentBusiness?.id) {
      fetch(`/api/business/${currentBusiness.id}/wifi-flier-data`)
        .then(r => r.ok ? r.json() : null)
        .then(json => { if (json?.data?.ssid) setWifiFlierSsid(json.data.ssid) })
        .catch(() => {})
    }
  }, [selectedCategory, currentBusiness?.id])

  // Background ESP32 sync function (non-blocking, progressive updates)
  const syncESP32TokenQuantities = async (businessId: string, tokenConfigIds: string[]) => {
    try {
      console.log('🔄 Starting batched ESP32 sync in background...')

      const BATCH_SIZE = 20
      let offset = 0
      let hasMore = true
      const esp32TokenSet = new Set<string>()

      // Fetch ESP32 tokens in batches
      while (hasMore && offset < 1000) {
        try {
          const batchUrl = `/api/wifi-portal/esp32-tokens?businessId=${businessId}&status=unused&limit=${BATCH_SIZE}&offset=${offset}`
          const batchResponse = await fetch(batchUrl)

          if (!batchResponse.ok) {
            console.warn(`⚠️ ESP32 batch ${Math.floor(offset / BATCH_SIZE) + 1} failed`)
            break
          }

          const batchData = await batchResponse.json()
          const batchTokens = batchData.tokens || []

          batchTokens.forEach((t: any) => {
            if (t.token) esp32TokenSet.add(t.token)
          })

          hasMore = batchData.hasMore === true
          offset += BATCH_SIZE
        } catch (batchError) {
          console.error(`❌ ESP32 batch ${Math.floor(offset / BATCH_SIZE) + 1} error:`, batchError)
          break
        }
      }

      console.log(`✅ ESP32 sync complete. Total: ${esp32TokenSet.size}`)

      // Get database tokens
      const dbResponse = await fetch(`/api/wifi-portal/tokens?businessId=${businessId}&status=UNUSED&excludeSold=true&limit=1000`)
      if (!dbResponse.ok) return

      const dbData = await dbResponse.json()
      const dbTokens = dbData.tokens || []

      // Cross-reference
      const esp32QuantityMap: Record<string, number> = {}
      dbTokens.forEach((dbToken: any) => {
        if (esp32TokenSet.has(dbToken.token)) {
          const configId = dbToken.tokenConfigId
          if (configId && tokenConfigIds.includes(configId)) {
            esp32QuantityMap[configId] = (esp32QuantityMap[configId] || 0) + 1
          }
        }
      })

      console.log('✅ ESP32 quantity map:', esp32QuantityMap)

      // Update menu items state with accurate ESP32 counts
      setMenuItems(prev => prev.map(item => {
        if ((item as any).esp32Token) {
          const tokenConfigId = (item as any).tokenConfigId
          const esp32Count = esp32QuantityMap[tokenConfigId]
          if (esp32Count !== undefined) {
            console.log(`🔄 Updating ${item.name} quantity: ${(item as any).availableQuantity} → ${esp32Count}`)
            return {
              ...item,
              availableQuantity: esp32Count
            }
          }
        }
        return item
      }))
    } catch (error) {
      console.error('❌ Background ESP32 sync error:', error)
    }
  }

  // Background R710 WLAN sync function (non-blocking)
  const syncR710Wlan = async (businessId: string) => {
    try {
      console.log('🔄 Starting R710 WLAN sync in background...')

      const response = await fetch('/api/r710/integration/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ businessId })
      })

      if (response.ok) {
        const data = await response.json()
        if (data.changed) {
          console.log(`✅ R710 WLAN synced: ${data.previousSsid} → ${data.currentSsid}`)
        } else {
          console.log('✅ R710 WLAN already up to date')
        }
      } else {
        const errorData = await response.json()
        // Silently log errors - don't disrupt POS operation
        console.log('ℹ️ R710 WLAN sync skipped:', errorData.error)
      }
    } catch (error) {
      // Silently catch errors - sync is non-critical for POS operation
      console.log('ℹ️ R710 WLAN sync not available')
    }
  }

  const loadPrepInventory = async () => {
    if (!currentBusinessId) return
    try {
      const res = await fetch(`/api/restaurant/inventory-batches?businessId=${currentBusinessId}`)
      const json = await res.json()
      if (json.success) {
        const map = new Map<string, number>()
        json.data.forEach((item: { businessProductId: string; totalRemaining: number }) => {
          map.set(item.businessProductId, item.totalRemaining)
        })
        setPrepRemaining(map)
      }
    } catch { /* non-critical */ }
  }

  // Load menu items (defined early so hooks order is stable).
  const loadMenuItems = async () => {
    try {
      // Use currentBusinessId if available, otherwise use businessType filter
      const queryParams = new URLSearchParams({
        businessType: 'restaurant',
        isAvailable: 'true',
        isActive: 'true',
        includeVariants: 'true', // Include variants to get stock quantities
        includeImages: 'true', // Include product images for customer display
        limit: '500' // High limit to get all products
      })

      // If specific business selected, filter by that business
      if (currentBusinessId) {
        queryParams.set('businessId', currentBusinessId)
      }

      // Fetch products, purchase statistics, WiFi tokens, menu combos, and barcode inventory items in parallel
      const [productsResponse, statsResponse, wifiTokensResponse, combosResponse, inventoryItemsResponse] = await Promise.all([
        fetch(`/api/universal/products?${queryParams.toString()}`),
        fetch(`/api/restaurant/product-stats?businessId=${currentBusinessId || ''}&timezone=${encodeURIComponent(statsTimezone)}`),
        currentBusinessId ? fetch(`/api/business/${currentBusinessId}/wifi-tokens`) : Promise.resolve({ ok: false }),
        currentBusinessId ? fetch(`/api/universal/menu-combos?businessId=${currentBusinessId}`) : Promise.resolve({ ok: false }),
        currentBusinessId ? fetch(`/api/clothing/inventory?businessId=${currentBusinessId}`) : Promise.resolve({ ok: false }),
      ])

      if (productsResponse.ok) {
        const data = await productsResponse.json()
        if (data.success) {
          // Get purchase counts if available
          let purchaseCounts: Record<string, number> = {}
          let soldTodayCounts: Record<string, number> = {}
          let soldYesterdayCounts: Record<string, number> = {}
          let revenueTodayMap: Record<string, number> = {}
          let firstSoldTodayAtMap: Record<string, string | null> = {}
          if (statsResponse.ok) {
            const statsData = await statsResponse.json()
            console.log('[POS] Stats API response:', { success: statsData.success, dataCount: statsData.data?.length, sample: statsData.data?.slice(0, 3) })
            if (statsData.success && statsData.data) {
              statsData.data.forEach((item: any) => {
                purchaseCounts[item.productId] = item.totalSold || 0
                soldTodayCounts[item.productId] = item.soldToday || 0
                soldYesterdayCounts[item.productId] = item.soldYesterday || 0
                revenueTodayMap[item.productId] = item.revenueToday || 0
                firstSoldTodayAtMap[item.productId] = item.firstSoldTodayAt || null
              })
            }
          } else {
            console.warn('[POS] Stats API failed:', statsResponse.status, statsResponse.statusText)
          }

          // Transform universal products to menu items format
          const items = data.data
            .filter((product: any) => {
              // Exclude explicitly inactive or unavailable — treat null/undefined as available
              if (product.isActive === false) return false
              if (product.isAvailable === false) return false
              // isSoldByWeight products don't need a basePrice (price = weight × pricePerKg)
              if (product.isSoldByWeight) return !!product.resolvedPricePerKg || !!product.pricePerKg
              const price = Number(product.basePrice)
              return price > 0 && !isNaN(price)
            })
            .map((product: any) => {
              // Get primary image or first image for customer display
              const primaryImage = product.images?.find((img: any) => img.isPrimary) || product.images?.[0]
              const imageUrl = primaryImage?.imageUrl || primaryImage?.url

              return {
                id: product.id,
                name: product.name,
                price: product.basePrice,
                category: product.category?.name || 'uncategorized',
                isAvailable: product.isAvailable,
                isCombo: product.isCombo,
                requiresCompanionItem: product.requiresCompanionItem,
                originalPrice: product.originalPrice,
                discountPercent: product.discountPercent,
                spiceLevel: product.spiceLevel,
                preparationTime: product.preparationTime,
                imageUrl: imageUrl, // Product image for customer display
                variants: product.variants,
                purchaseCount: purchaseCounts[product.id] || 0,
                soldToday: soldTodayCounts[product.id] || 0,
                soldYesterday: soldYesterdayCounts[product.id] || 0,
                revenueToday: revenueTodayMap[product.id] || 0,
                firstSoldTodayAt: firstSoldTodayAtMap[product.id] || null,
                isInventoryTracked: product.isInventoryTracked ?? false,
                stockQuantity: product.variants?.[0]?.stockQuantity ?? 0,
                reorderLevel: product.variants?.[0]?.reorderLevel ?? 0,
                isSoldByWeight: product.isSoldByWeight ?? false,
                pricePerKg: product.resolvedPricePerKg ?? (product.pricePerKg != null ? Number(product.pricePerKg) : null),
                categoryEmoji: product.categoryEmoji ?? product.weightPricingRule?.emoji ?? null,
                menuNumber: product.menuNumber ?? null,
              }
            })


          // Debug: log mapping results
          const itemsWithSoldToday = items.filter((i: any) => i.soldToday > 0)
          console.log(`[POS] Menu items: ${items.length}, with soldToday > 0: ${itemsWithSoldToday.length}`)
          if (items.length > 0) {
            console.log('[POS] Sample product IDs:', items.slice(0, 3).map((i: any) => i.id))
            console.log('[POS] soldTodayCounts keys:', Object.keys(soldTodayCounts).slice(0, 3))
          }

          items
            // Sort by:
            // (1) Items sold today come before unsold items (position locked by first-sale time)
            // (2) Among sold-today items: sort by firstSoldTodayAt ASC (earliest sold = first position, locked for the day)
            // (3) Among unsold items: sort by purchase history then name
            .sort((a: any, b: any) => {
              const aSoldToday = (a.soldToday || 0) > 0
              const bSoldToday = (b.soldToday || 0) > 0

              // Sold-today items always come first
              if (aSoldToday !== bSoldToday) return aSoldToday ? -1 : 1

              if (aSoldToday && bSoldToday) {
                // Both sold today — sort by when they were first sold (earliest = leftmost, position locked)
                const aTime = a.firstSoldTodayAt ? new Date(a.firstSoldTodayAt).getTime() : Infinity
                const bTime = b.firstSoldTodayAt ? new Date(b.firstSoldTodayAt).getTime() : Infinity
                return aTime - bTime
              }

              // Both unsold — keep default order: purchase history then name
              if (b.purchaseCount !== a.purchaseCount) return b.purchaseCount - a.purchaseCount
              return a.name.localeCompare(b.name)
            })

          // Add WiFi tokens to menu if available
          let wifiTokenItems: any[] = []
          if (wifiTokensResponse.ok) {
            const wifiData = await wifiTokensResponse.json()
            if (wifiData.success && wifiData.menuItems) {
              // Fetch available quantities for all token configs
              const tokenConfigIds = wifiData.menuItems.map((item: any) => item.tokenConfigId)
              let quantityMap: Record<string, number> = {}
              
              if (tokenConfigIds.length > 0) {
                try {
                  // STEP 1: Get database counts IMMEDIATELY (non-blocking)
                  const dbUrl = `/api/wifi-portal/tokens?businessId=${currentBusinessId}&status=UNUSED&excludeSold=true&limit=1000`
                  const dbResponse = await fetch(dbUrl)

                  if (dbResponse.ok) {
                    const dbData = await dbResponse.json()
                    const dbTokens = dbData.tokens || []

                    // Count by tokenConfigId (quick estimate)
                    quantityMap = dbTokens.reduce((acc: Record<string, number>, token: any) => {
                      const configId = token.tokenConfigId
                      if (configId && tokenConfigIds.includes(configId)) {
                        acc[configId] = (acc[configId] || 0) + 1
                      }
                      return acc
                    }, {})
                  }
                } catch (error) {
                  console.error('❌ Database fetch error:', error)
                }
              }

              wifiTokenItems = wifiData.menuItems
                .filter((item: any) => item.isActive)
                .map((item: any) => ({
                  id: `wifi-token-${item.id}`,
                  name: `📡 ${item.tokenConfig.name}`,
                  price: item.businessPrice,
                  category: 'esp32-wifi',
                  isAvailable: true,
                  wifiToken: true, // Flag to identify ESP32 WiFi tokens
                  esp32Token: true, // Flag for ESP32 tokens
                  businessTokenMenuItemId: item.id,
                  tokenConfigId: item.tokenConfigId,
                  tokenConfig: item.tokenConfig,
                  availableQuantity: quantityMap[item.tokenConfigId] || 0,
                }))

              // STEP 2: Start background ESP32 sync (non-blocking, progressive updates)
              if (tokenConfigIds.length > 0 && currentBusinessId) {
                console.log('🔄 [Step 2] Starting background ESP32 sync...')
                syncESP32TokenQuantities(currentBusinessId, tokenConfigIds).catch(err => {
                  console.error('❌ Background ESP32 sync failed:', err)
                })
              }
            }
          }

          // Add R710 WiFi tokens to menu if integration exists
          let r710TokenItems: any[] = []
          try {
            const r710IntegrationResponse = await fetch(`/api/r710/integration?businessId=${currentBusinessId}`, {
              credentials: 'include'
            })

            if (r710IntegrationResponse.ok) {
              const r710Integration = await r710IntegrationResponse.json()

              if (r710Integration.hasIntegration) {
                // Start background R710 WLAN sync (non-blocking)
                if (currentBusinessId) {
                  syncR710Wlan(currentBusinessId).catch(() => {
                    // Silently ignore - already handled in function
                  })
                }

                // Fetch R710 token menu items for this business (only enabled items)
                const r710MenuResponse = await fetch(`/api/business/${currentBusinessId}/r710-tokens`, {
                  credentials: 'include'
                })

                if (r710MenuResponse.ok) {
                  const r710MenuData = await r710MenuResponse.json()
                  const r710MenuItems = r710MenuData.menuItems || []

                  if (r710MenuItems.length > 0) {
                    console.log('🔍 [R710 Menu Items]:', r710MenuItems)

                    // For each menu item, count truly available tokens
                    let r710AvailabilityMap: Record<string, number> = {}

                    for (const menuItem of r710MenuItems) {
                      try {
                        // Fetch available tokens for this specific config
                        const tokensResponse = await fetch(
                          `/api/r710/tokens?businessId=${currentBusinessId}&tokenConfigId=${menuItem.tokenConfigId}&status=AVAILABLE`,
                          { credentials: 'include' }
                        )

                        if (tokensResponse.ok) {
                          const tokensData = await tokensResponse.json()
                          // Filter out tokens that have been sold
                          const availableTokens = (tokensData.tokens || []).filter((token: any) => {
                            return token.status === 'AVAILABLE'
                          })
                          r710AvailabilityMap[menuItem.tokenConfigId] = availableTokens.length
                        }
                      } catch (err) {
                        console.error(`Error fetching tokens for config ${menuItem.tokenConfigId}:`, err)
                        r710AvailabilityMap[menuItem.tokenConfigId] = 0
                      }
                    }

                    console.log('✅ R710 availability map:', r710AvailabilityMap)

                    // Admin-issued (long-term, zero-fee) configs never appear in the
                    // regular product grid — issuable only via the admin
                    // "Issue Long-Term Access" panel (MBM-274).
                    r710TokenItems = r710MenuItems
                      .filter((item: any) => item.isActive && !item.tokenConfig?.isAdminIssued)
                      .map((item: any) => ({
                        id: `r710-token-${item.id}`,
                        name: `📶 ${item.tokenConfig.name}`,
                        price: item.businessPrice, // Use business price, not base price
                        category: 'r710-wifi',
                        isAvailable: true,
                        r710Token: true, // Flag to identify R710 WiFi tokens
                        businessTokenMenuItemId: item.id,
                        tokenConfigId: item.tokenConfigId,
                        tokenConfig: item.tokenConfig,
                        availableQuantity: r710AvailabilityMap[item.tokenConfigId] || 0,
                      }))

                    console.log(`✅ Loaded ${r710TokenItems.length} R710 token menu items`)
                  }
                }
              }
            }
          } catch (r710Error) {
            console.error('Error loading R710 tokens:', r710Error)
            // Don't fail if R710 tokens fail to load
          }

          // Process menu combos
          let comboItems: any[] = []
          if (combosResponse.ok) {
            try {
              const combosData = await combosResponse.json()
              if (combosData.success && combosData.data) {
                comboItems = combosData.data
                  .filter((combo: any) => combo.isActive && combo.isAvailable && Number(combo.totalPrice) > 0)
                  .map((combo: any) => ({
                    id: `combo-${combo.id}`,
                    name: `🍽️ ${combo.name}`,
                    price: Number(combo.totalPrice),
                    category: 'combos',
                    isAvailable: true,
                    isCombo: true,
                    comboId: combo.id,
                    comboData: combo, // Store full combo data for order processing
                    originalPrice: combo.originalTotalPrice && Number(combo.originalTotalPrice) > 0 ? Number(combo.originalTotalPrice) : null,
                    discountPercent: combo.discountPercent ? Number(combo.discountPercent) : null,
                    preparationTime: combo.preparationTime,
                    comboItems: combo.comboItems, // Include combo items for display
                    soldToday: soldTodayCounts[`combo-${combo.id}`] || 0,
                    soldYesterday: soldYesterdayCounts[`combo-${combo.id}`] || 0,
                    firstSoldTodayAt: firstSoldTodayAtMap[`combo-${combo.id}`] || null,
                  }))
                console.log(`✅ Loaded ${comboItems.length} menu combos`)
              }
            } catch (comboError) {
              console.error('Error processing combos:', comboError)
            }
          }

          // Merge barcode inventory items (from Add Stock flow, any business type)
          let inventoryItems: MenuItem[] = []
          if (inventoryItemsResponse && (inventoryItemsResponse as Response).ok) {
            try {
              const invData = await (inventoryItemsResponse as Response).json()
              if (invData.success && Array.isArray(invData.items)) {
                inventoryItems = invData.items.map((inv: any) => ({
                  id: `inv_${inv.id}`,
                  name: inv.name,
                  price: Number(inv.sellingPrice || 0),
                  category: 'inventory',
                  isAvailable: true,
                  isInventoryTracked: true,
                  stockQuantity: inv.stockQuantity,
                  attributes: { isInventoryItem: true, inventoryItemId: inv.id },
                } as any))
              }
            } catch { /* ignore */ }
          }

          // Load AYLI combos and add as special menu items
          let aylicMenuItems: any[] = []
          try {
            const aylicRes = await fetch(`/api/restaurant/ayc-combos?businessId=${currentBusinessId}`)
            if (aylicRes.ok) {
              const aylicData = await aylicRes.json()
              setAylicCombos(aylicData)
              aylicMenuItems = aylicData.map((combo: any) => ({
                id: `aylic-${combo.id}`,
                name: `🥗 ${combo.name}`,
                price: 0,
                category: 'ayli-combos',
                isAvailable: true,
                isAYLICombo: true,
                aylicComboId: combo.id,
                menuNumber: combo.menuNumber ?? null,
                adImageId: combo.adImageId ?? null,
                aylicSizes: (combo.sizes ?? []).sort((a: any, b: any) =>
                  ['small','medium','large'].indexOf(a.sizeName) - ['small','medium','large'].indexOf(b.sizeName)
                ),
              }))
            }
          } catch { /* ignore — AYLI combos are optional */ }

          // Merge regular items, combos, ESP32 WiFi tokens, R710 WiFi tokens, inventory items, and AYLI combos
          setMenuItems([...items, ...comboItems, ...wifiTokenItems, ...r710TokenItems, ...inventoryItems, ...aylicMenuItems])
        }
      }
    } catch (error) {
      console.error('Failed to load menu items:', error)
      toast.error('Failed to load menu items')
    }
  }

  // Redirect to signin if not authenticated
  useEffect(() => {
    if (status === 'loading') return
    if (!session) {
      router.push('/auth/signin')
    }
  }, [session, status, router])

  // Fetch actual business details (with address/phone from businesses table)
  useEffect(() => {
    if (!currentBusinessId) return

    const fetchBusinessDetails = async () => {
      try {
        const response = await fetch(`/api/business/${currentBusinessId}`)
        if (response.ok) {
          const data = await response.json()
          console.log('📍 [Business Details] Fetched:', data.business)
          setBusinessDetails(data.business)  // Extract business object from response
        }
      } catch (error) {
        console.error('❌ Failed to fetch business details:', error)
      }
    }

    fetchBusinessDetails()
  }, [currentBusinessId])

  // Reset submit ref on mount to prevent stuck state
  useEffect(() => {
    submitInFlightRef.current = false
    console.log('✅ Submit ref reset on mount')
  }, [])

  const fetchTodaysSpecial = async (businessId: string) => {
    try {
      const res = await fetch(`/api/restaurant/daily-special/today?businessId=${businessId}`)
      if (res.ok) {
        const data = await res.json()
        setTodaysSpecial(data)
      }
    } catch { /* non-critical — POS works without the special */ }
  }

  // Trigger loading of menu items when authenticated
  useEffect(() => {
    if (status === 'loading' || businessLoading) return
    if (!isAuthenticated) return

    // Load items if:
    // 1) User is admin (can access without business selection)
    // 2) Restaurant business is selected
    if (isAdmin || isRestaurantBusiness) {
      loadMenuItems()
      loadPrepInventory()
      if (currentBusinessId) fetchTodaysSpecial(currentBusinessId)
    }
  }, [currentBusinessId, isRestaurantBusiness, status, businessLoading, isAuthenticated, isAdmin, useServerTime])

  // Re-fetch today's special every 5 minutes so mid-day changes are picked up
  useEffect(() => {
    if (!currentBusinessId) return
    const interval = setInterval(() => fetchTodaysSpecial(currentBusinessId), 5 * 60 * 1000)
    return () => clearInterval(interval)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBusinessId])

  // Debug: Log cart changes
  useEffect(() => {
    console.log('🛒 Cart updated:', cart.length, 'items')
    cart.forEach(item => {
      console.log(`  - ${item.name} x${item.quantity} @ $${item.price}`)
    })
  }, [cart])

  // Load printer ID from preferences or API
  useEffect(() => {
    const loadPrinter = async () => {
      // First try to use default printer from preferences
      if (preferencesLoaded && preferences.defaultPrinterId) {
        setPrinterId(preferences.defaultPrinterId)
        console.log('🖨️ Using default printer from preferences:', preferences.defaultPrinterId)
        return
      }

      // Otherwise, query for EPSON TM-T20III receipt printer
      try {
        const response = await fetch('/api/printers?printerType=receipt&isOnline=true')
        if (response.ok) {
          const data = await response.json()
          const epsonPrinter = data.printers?.find((p: any) =>
            p.printerName?.includes('EPSON TM-T20III') ||
            p.printerName?.includes('TM-T20III')
          )

          if (epsonPrinter) {
            setPrinterId(epsonPrinter.id)
            console.log('🖨️ Found EPSON TM-T20III printer:', epsonPrinter.printerName)
          } else if (data.printers?.length > 0) {
            // Fallback to first available receipt printer
            setPrinterId(data.printers[0].id)
            console.log('🖨️ Using first available printer:', data.printers[0].printerName)
          } else {
            console.warn('⚠️ No receipt printers found')
          }
        }
      } catch (error) {
        console.error('Failed to load printer:', error)
      }
    }

    if (preferencesLoaded) {
      loadPrinter()
    }
  }, [preferencesLoaded, preferences.defaultPrinterId])

  // Copies every successfully-generated token's code in one go —
  // comma-separated when there's more than one, so a cashier reading
  // multiple tokens off the same order doesn't have to copy them one at a
  // time. Feedback is an inline badge that fades out next to the button
  // that was clicked, guaranteed visible regardless of any toast provider's
  // stacking order relative to this modal.
  const copyTokensToClipboard = async (codes: string[], kind: 'wifi' | 'r710') => {
    if (codes.length === 0) return
    try {
      await navigator.clipboard.writeText(codes.join(', '))
      setCopiedKind(kind)
      setCopiedVisible(true)
      setTimeout(() => setCopiedVisible(false), 1200)
    } catch {
      console.error('Could not copy tokens to clipboard')
    }
  }

  // Copies the ENTIRE receipt as plain text (same information as what
  // prints, minus the raw ESC/POS control bytes) so a cashier can paste it
  // straight into an email to the customer — reuses the exact same
  // completedOrder -> ReceiptData conversion the Print Receipt button uses,
  // so this is always consistent with what actually printed.
  const copyFullReceiptToClipboard = async () => {
    if (!completedOrder) return
    try {
      const receiptData = buildReceiptDataFromCompletedOrder(completedOrder, businessDetails || currentBusiness)
      await navigator.clipboard.writeText(generatePlainTextReceipt(receiptData))
      setCopiedKind('receipt')
      setCopiedVisible(true)
      setTimeout(() => setCopiedVisible(false), 1200)
    } catch {
      console.error('Could not copy receipt to clipboard')
    }
  }

  // Handle receipt printing with unified system
  const handlePrintReceipt = async (receiptData: ReceiptData) => {
    // Ref-based guard to prevent duplicate print calls
    if (printInFlightRef.current) {
      console.log('⚠️ [Restaurant POS] Print already in progress (ref guard), ignoring duplicate call')
      return
    }

    // Also check state for consistency
    if (isPrinting) {
      console.log('⚠️ [Restaurant POS] Print already in progress (state guard), ignoring duplicate call')
      return
    }

    // Set ref immediately (synchronous) to block subsequent calls
    printInFlightRef.current = true

    try {
      setIsPrinting(true)
      console.log('🖨️ [Restaurant POS] Starting print job at:', new Date().toISOString())

      await ReceiptPrintManager.printReceipt(receiptData, 'restaurant', {
        autoPrint: preferences.autoPrintReceipt,
        printerId: printerId || undefined,
        printCustomerCopy: false, // Default: only business copy. Set to true to print customer copy
        onSuccess: (jobId, receiptType) => {
          console.log(`✅ ${receiptType} copy printed:`, jobId)
          toast.push(`${receiptType} receipt sent to printer`)
        },
        onError: (error, receiptType) => {
          console.error(`❌ ${receiptType} receipt print failed:`, error)
          toast.error(`Error printing ${receiptType} receipt: ${error.message}`)
        },
        onShowPreview: (data, options) => {
          // Show unified preview modal
          setPendingReceiptData(data)
          setShowReceiptPreview(true)
        }
      })

      // MBM-329 — sample receipt after the sales receipt (auto-print path skips the preview modal)
      if (preferences.autoPrintReceipt && printerId) await printSampleSlips(printerId)

      // Close completed order modal after successful print
      if (preferences.autoPrintReceipt) {
        setTimeout(() => {
          setShowReceiptModal(false)
          setCompletedOrder(null)
        }, 1500)
      }

    } catch (error: any) {
      console.error('❌ Receipt print error:', error)
      toast.error(`Print error: ${error.message}`)
    } finally {
      printInFlightRef.current = false
      setIsPrinting(false)
      console.log('🖨️ [Restaurant POS] Print job finished at:', new Date().toISOString())
    }
  }

  // Auto-print receipt when order completes (if preference enabled)
  // Track if we've already auto-printed for the current order to prevent duplicates
  const autoPrintedOrderRef = useRef<string | null>(null)

  useEffect(() => {
    if (showReceiptModal && completedOrder && preferences.autoPrintReceipt && currentBusiness) {
      // Prevent duplicate auto-prints for the same order
      const orderNumber = completedOrder.orderNumber
      if (autoPrintedOrderRef.current === orderNumber) {
        console.log('⚠️ [Restaurant POS] Already auto-printed for order:', orderNumber)
        return
      }

      // Also check if a print is already in progress
      if (printInFlightRef.current) {
        console.log('⚠️ [Restaurant POS] Print already in progress, skipping auto-print')
        return
      }

      console.log('🖨️ [Restaurant POS] Auto-printing receipt for order:', orderNumber)
      autoPrintedOrderRef.current = orderNumber

      // Build receipt data from completed order
      const receiptData = buildReceiptDataFromCompletedOrder(completedOrder, businessDetails || currentBusiness)
      handlePrintReceipt(receiptData)
    }
  }, [showReceiptModal, completedOrder])

  // Helper function to convert completedOrder to ReceiptData
  const buildReceiptDataFromCompletedOrder = (order: any, business: any): ReceiptData => {
    // Use businessInfo from order (API response), fallback to businessDetails or business (membership)
    const actualBusiness = order.businessInfo || businessDetails || business
    const businessName = actualBusiness?.name || actualBusiness?.businessName || 'Restaurant'
    const businessAddress = actualBusiness?.address || actualBusiness?.umbrellaBusinessAddress || ''
    const businessPhone = actualBusiness?.phone || actualBusiness?.umbrellaBusinessPhone || ''

    console.log('🧾 [buildReceiptDataFromCompletedOrder] ecocashFeeAmount:', order.ecocashFeeAmount, 'ecocashTransactionCode:', order.ecocashTransactionCode, 'paymentMethod:', order.paymentMethod)

    return {
      receiptNumber: {
        globalId: order.orderNumber,
        dailySequence: order.orderNumber.split('-').pop() || '001',
        formattedNumber: order.orderNumber
      },
      businessId: currentBusinessId || '',
      businessType: 'restaurant',
      businessName: businessName,
      businessAddress: businessAddress,
      businessPhone: businessPhone,
      businessEmail: actualBusiness?.email || actualBusiness?.settings?.email,
      transactionId: order.orderNumber,
      transactionDate: new Date(),
      salespersonName: selectedSalesperson?.name ?? session?.user?.name ?? 'Staff',
      salespersonId: selectedSalesperson?.employeeId ?? session?.user?.id ?? '',
      items: order.items.map((item: any, index: number) => ({
        name: item.isTodaysSpecial
          ? `${item.name} (Today's Special)`
          : item.name,
        sku: item.sku,
        quantity: item.quantity,
        unitPrice: item.price,
        totalPrice: item.price * item.quantity,
        isCombo: !!item.isCombo || !!item.isAYLICombo,
        menuNumber: item.menuNumber ?? null,
        // AYLI combo breakdown — maps cart aylicData to the structured receipt format
        ayliBreakdown: item.isAYLICombo && item.aylicData ? {
          size: item.aylicData.size,
          basePrice: Number(item.aylicData.basePrice),
          lines: (item.aylicData.lines || []).map((l: any) => ({
            emoji: l.emoji || '',
            name: l.productName,
            weightKg: Number(l.weightKg),
            pricePerKg: Number(l.pricePerKg),
            linePrice: Number(l.linePrice),
          })),
        } : undefined,
        notes: item.isTodaysSpecial
          ? `Regular price: $${Number(item.originalPrice || 0).toFixed(2)}`
          : (order.attributes?.mealProgram && index === 0)
          ? `[Meals Program] Subsidy: $${Number(order.attributes.expenseAmount || 0.50).toFixed(2)}`
          : undefined,
      })),
      subtotal: order.subtotal,
      tax: 0,
      total: order.total,
      paymentMethod: order.paymentMethod?.toLowerCase() || 'cash',
      // D5 — amountPaid for EcoCash should be based on ecocashBase (post-credit) when available
      amountPaid: order.paymentMethod?.toUpperCase() === 'ECOCASH'
        ? (order.ecocashBase ?? order.total) + (order.ecocashFeeAmount || 0)
        : order.amountReceived,
      changeDue: order.change,
      ecocashFeeAmount: order.ecocashFeeAmount,
      ecocashTransactionCode: order.ecocashTransactionCode,
      // D4 — pass ecocashBase so receipt templates use post-credit amount in EcoCash section
      ecocashBase: order.ecocashBase,
      // D4 — derive split-tender payment label
      paymentLabel: (() => {
        const m = order.paymentMethod?.toUpperCase()
        const hasCredit = !!(order.creditPayment && order.creditPayment.creditUsed > 0)
        if (!hasCredit) return undefined
        if (m === 'ECOCASH') return 'EcoCash + Credit'
        if (m === 'CASH') return 'Cash + Credit'
        if (m === 'CARD') return 'Card + Credit'
        if (m === 'STORE_CREDIT' || m === 'CREDIT') return 'Store Credit'
        return undefined
      })(),
      wifiTokens: order.wifiTokens?.map((token: any) => {
        console.log('📡 [Restaurant] Mapping ESP32 WiFi token:', token)
        const mapped = {
          tokenCode: token.tokenCode,
          packageName: token.packageName || token.itemName || 'WiFi Access',
          duration: token.duration || 0,
          bandwidthDownMb: token.bandwidthDownMb || 0,
          bandwidthUpMb: token.bandwidthUpMb || 0,
          ssid: token.ssid,
          portalUrl: token.portalUrl,
          instructions: token.instructions,
          success: token.success,
          error: token.error
        }
        console.log('📡 [Restaurant] Mapped ESP32 token:', mapped)
        return mapped
      }),
      r710Tokens: order.r710Tokens?.map((token: any) => {
        console.log('📶 [Restaurant] Mapping R710 WiFi token:', token)

        // Calculate expiration date if not provided
        let expiresAt = token.expiresAt
        if (!expiresAt && token.durationValue && token.durationUnit) {
          const now = new Date()
          const expirationDate = new Date(now)
          const unit = token.durationUnit.toLowerCase()

          if (unit.includes('hour')) {
            expirationDate.setHours(expirationDate.getHours() + token.durationValue)
          } else if (unit.includes('day')) {
            expirationDate.setDate(expirationDate.getDate() + token.durationValue)
          } else if (unit.includes('week')) {
            expirationDate.setDate(expirationDate.getDate() + (token.durationValue * 7))
          } else if (unit.includes('month')) {
            expirationDate.setMonth(expirationDate.getMonth() + token.durationValue)
          } else if (unit.includes('year')) {
            expirationDate.setFullYear(expirationDate.getFullYear() + token.durationValue)
          }

          expiresAt = expirationDate.toISOString()
        }

        const mapped = {
          password: token.password,
          packageName: token.packageName || token.itemName || 'R710 WiFi Access',
          durationValue: token.durationValue || 0,
          durationUnit: token.durationUnit || 'hour_Hours',
          expiresAt: expiresAt,
          ssid: token.ssid,
          success: token.success,
          error: token.error
        }
        console.log('📶 [Restaurant] Mapped R710 token:', mapped)
        return mapped
      }),
      discount: Number(order.discountAmount) > 0 ? Number(order.discountAmount) : undefined,
      discountLabel: Number(order.discountAmount) > 0
        ? (order.rewardCouponCode ? `Reward (${order.rewardCouponCode})` : 'Reward Applied')
        : undefined,
      footerMessage: order.footerMessage || 'Thank you for dining with us!',
      customerName: order.customerName || (order.attributes?.mealProgram ? order.attributes?.participantName : undefined),
      customerPhone: order.customerPhone,
      customerAddress: order.customerAddress,
      customerCity: order.customerCity,
      mealProgram: order.attributes?.mealProgram
        ? {
            participantName: order.attributes.participantName || '',
            subsidyAmount: String(order.attributes.expenseAmount || '0.50'),
            cashAmount: String(order.attributes.cashAmount || '0.00'),
          }
        : undefined,
      creditPayment: order.creditPayment
        ? {
            openingBalance: Number(order.creditPayment.openingBalance),
            creditUsed: Number(order.creditPayment.creditUsed),
            changeToCredit: order.creditPayment.changeToCredit ? Number(order.creditPayment.changeToCredit) : undefined,
            closingBalance: Number(order.creditPayment.closingBalance),
          }
        : undefined,
    }
  }

  // Load daily sales summary (today + yesterday + day before yesterday for comparison)
  const loadDailySales = async () => {
    if (!currentBusinessId) return

    try {
      const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)
      const yesterday = new Date()
      yesterday.setDate(yesterday.getDate() - 1)
      const yStr = yesterday.toISOString().split('T')[0]
      const dayBefore = new Date()
      dayBefore.setDate(dayBefore.getDate() - 2)
      const dbStr = dayBefore.toISOString().split('T')[0]

      const [todayRes, yRes, dbRes] = await Promise.allSettled([
        fetch(`/api/restaurant/daily-sales?businessId=${currentBusinessId}&timezone=${tz}`),
        fetch(`/api/restaurant/daily-sales?businessId=${currentBusinessId}&timezone=${tz}&date=${yStr}`),
        fetch(`/api/restaurant/daily-sales?businessId=${currentBusinessId}&timezone=${tz}&date=${dbStr}`)
      ])
      if (todayRes.status === 'fulfilled' && todayRes.value.ok) {
        const data = await todayRes.value.json()
        setDailySales(data.data)
      }
      if (yRes.status === 'fulfilled' && yRes.value.ok) {
        const yData = await yRes.value.json()
        setYesterdaySales(yData.data)
      }
      if (dbRes.status === 'fulfilled' && dbRes.value.ok) {
        const dbData = await dbRes.value.json()
        setDayBeforeYesterdaySales(dbData.data)
      }
    } catch (error) {
      // Non-critical background refresh — keep last known data on error
    }
  }

  // Load last 5 transactions for today only
  const loadRecentTransactions = async () => {
    if (!currentBusinessId) return
    setLoadingRecent(true)
    try {
      const params = new URLSearchParams({
        businessId: currentBusinessId,
        includeItems: 'true',
        limit: '5',
        page: '1',
        dateRange: 'today',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
      const response = await fetch(`/api/universal/orders?${params}`)
      if (response.ok) {
        const data = await response.json()
        if (data.success) {
          const txns = data.data || []
          setRecentTransactions(txns)
        }
      }
    } catch (error) {
      console.error('Failed to load recent transactions:', error)
    } finally {
      setLoadingRecent(false)
    }
  }

  // Load daily sales and recent transactions on mount
  useEffect(() => {
    if (currentBusinessId && isRestaurantBusiness) {
      loadDailySales()
      loadRecentTransactions()
      // Load configurable sales performance thresholds
      fetch(`/api/universal/business-config?businessId=${currentBusinessId}`)
        .then((r) => r.ok ? r.json() : null)
        .then((cfg) => {
          const t = cfg?.data?.pos?.salesPerformanceThresholds
          if (t?.fairMin && t?.goodMin && t?.maxBar) setPerfThresholds(t)
        })
        .catch(() => { /* keep defaults on error */ })
    }
  }, [currentBusinessId, isRestaurantBusiness])

  // Periodic refresh of stats (daily sales + sold today counts) every 30s for multi-user accuracy
  useEffect(() => {
    if (!currentBusinessId || !isRestaurantBusiness) return

    const interval = setInterval(async () => {
      // Refresh daily sales summary and recent transactions together
      loadDailySales()
      loadRecentTransactions()

      // Lightweight refresh of product sold-today counts (without reloading full product list)
      try {
        const tz = encodeURIComponent(statsTimezone)
        const statsResponse = await fetch(`/api/restaurant/product-stats?businessId=${currentBusinessId}&timezone=${tz}`)
        if (statsResponse.ok) {
          const statsData = await statsResponse.json()
          if (statsData.success && statsData.data) {
          const soldTodayCounts: Record<string, number> = {}
            const soldYesterdayCounts: Record<string, number> = {}
            const firstSoldTodayAtMap: Record<string, string | null> = {}
            statsData.data.forEach((item: any) => {
              soldTodayCounts[item.productId] = item.soldToday || 0
              soldYesterdayCounts[item.productId] = item.soldYesterday || 0
              firstSoldTodayAtMap[item.productId] = item.firstSoldTodayAt || null
            })
            setMenuItems(prev => {
              const updated = prev.map(item => ({
                ...item,
                soldToday: soldTodayCounts[item.id] || 0,
                soldYesterday: soldYesterdayCounts[item.id] || 0,
                // Only set firstSoldTodayAt if not already locked in (preserve position)
                firstSoldTodayAt: item.firstSoldTodayAt || firstSoldTodayAtMap[item.id] || null,
              }))
              // Re-sort: sold-today items by firstSoldTodayAt ASC, then unsold by purchase history
              return [...updated].sort((a, b) => {
                const aSold = (a.soldToday || 0) > 0
                const bSold = (b.soldToday || 0) > 0
                if (aSold !== bSold) return aSold ? -1 : 1
                if (aSold && bSold) {
                  const aTime = a.firstSoldTodayAt ? new Date(a.firstSoldTodayAt).getTime() : Infinity
                  const bTime = b.firstSoldTodayAt ? new Date(b.firstSoldTodayAt).getTime() : Infinity
                  return aTime - bTime
                }
                if ((b as any).purchaseCount !== (a as any).purchaseCount) return (b as any).purchaseCount - (a as any).purchaseCount
                return a.name.localeCompare(b.name)
              })
            })
          }
        }
      } catch (error) {
        console.error('[POS] Stats refresh failed:', error)
      }
    }, 30000)

    return () => clearInterval(interval)
  }, [currentBusinessId, isRestaurantBusiness, useServerTime])

  // Reload daily sales and menu items after completing an order
  useEffect(() => {
    if (completedOrder && currentBusinessId) {
      // Reload sales data and menu (WiFi token counts) after a short delay to allow order to be processed
      setTimeout(() => {
        loadDailySales()
        loadMenuItems() // Refresh WiFi token availability badges
        loadPrepInventory()
        loadRecentTransactions()
        setFinancialRefreshKey(k => k + 1)

        // Desktop only: scroll so menu items align with the top of the sticky Order Summary panel
        if (typeof window !== 'undefined' && window.innerWidth >= 1024 && menuSectionRef.current) {
          const top = menuSectionRef.current.getBoundingClientRect().top + window.scrollY - 80
          window.scrollTo({ top, behavior: 'smooth' })
        }
      }, 500)
    }
  }, [completedOrder])

  // Show loading while session or business context is loading
  // ── MBM-329 — free samples & sample receipt redemption ──────────────────────
  const sampleProducts = useMemo<SampleProductOption[]>(() => menuItems
    .filter(m => !(m as any).esp32Token && !(m as any).r710Token && !m.isCombo && !(m as any).isAYLICombo
      && !String(m.id).startsWith('inv_') && !(m as any).attributes?.isCustomBulk && !m.isSoldByWeight)
    .map(m => ({ id: m.id, name: m.name, price: Number(m.price), category: m.category, isAvailable: m.isAvailable })), [menuItems])

  // Minimum purchase total before a sample can be given (Restaurant → POS Settings, default $4.00)
  const [sampleMinPurchase, setSampleMinPurchase] = useState(4)
  // Free substitutes follow the same preset free-items list and price cap as promised items
  const [sampleFreeConfig, setSampleFreeConfig] = useState<{ ids: string[]; maxPrice: number }>({ ids: [], maxPrice: 0 })
  useEffect(() => {
    if (!currentBusinessId) return
    fetch(`/api/restaurant/sample-offers/settings?businessId=${currentBusinessId}`)
      .then(r => r.json())
      .then(d => {
        if (!d.success) return
        setSampleMinPurchase(Number(d.minPurchase))
        setSampleFreeConfig({ ids: d.freeItemProductIds || [], maxPrice: Number(d.maxFreeItemPrice) || 0 })
      })
      .catch(() => {})
  }, [currentBusinessId])

  // The modal itself asks for the customer (existing search or quick-register) when none is selected
  const openGiveSample = () => setShowGiveSample(true)

  const selectSampleCustomer = (c: any) => {
    setSelectedCustomer(c)
    setAppliedReward(null)
    setSkipRewardThisTime(true)
    setShowRewardHistory(false)
    autoAppliedForRef.current = null
  }

  const cancelSampleRedemption = () => {
    setCart(prev => {
      const next = prev.filter(i => !(i as any).sampleOfferId)
      broadcastCartState(next)
      return next
    })
    setSampleRedemption(null)
    setSampleSubTarget(null)
  }

  // An already-redeemed offer: the customer still wants the item, so it's a
  // regular sale at today's price (no offer tag, no free items)
  const handleRedeemedOfferRegularSale = async (redeemed: RedeemedOfferItem) => {
    const menuItem = menuItems.find(m => m.id === redeemed.item.productId)
    if (!menuItem) { toast.error(`${redeemed.item.name} is not on the menu right now.`); return }
    setSelectedCustomer({
      id: redeemed.customer.id,
      customerNumber: redeemed.customer.customerNumber,
      name: redeemed.customer.name,
      phone: redeemed.customer.phone ?? undefined,
      email: redeemed.customer.email ?? undefined,
      customerType: redeemed.customer.customerType,
    })
    setRedeemSampleCode(null)
    await addToCart(menuItem)
  }

  const handleSampleOfferValidated = (offer: ValidatedSampleOffer, phone: string) => {
    const menuFor = (id: string) => menuItems.find(m => m.id === id)
    const promotedMenu = menuFor(offer.promoted.productId)
    const lines: CartItem[] = [
      {
        ...(promotedMenu || {}),
        id: 'sample:paid',
        name: offer.promoted.name,
        category: promotedMenu?.category || 'sample-offer',
        price: promotedMenu ? Number(promotedMenu.price) : offer.promoted.price,
        quantity: 1,
        sampleOfferId: offer.id,
        sampleRole: 'PROMOTED',
        sampleProductId: offer.promoted.productId,
      } as any,
      ...offer.promoItems.map(p => {
        const m = menuFor(p.productId)
        return {
          ...(m || {}),
          id: `sample:free:${p.promoItemId}`,
          name: `${p.name} (FREE - sample offer)`,
          category: m?.category || 'sample-offer',
          price: 0,
          quantity: p.quantity,
          sampleOfferId: offer.id,
          sampleRole: 'FREE_PROMO',
          samplePromoItemId: p.promoItemId,
          sampleProductId: p.productId,
        } as any
      }),
    ]
    setSelectedCustomer({
      id: offer.customer.id,
      customerNumber: offer.customer.customerNumber,
      name: offer.customer.name,
      phone: offer.customer.phone ?? undefined,
      email: offer.customer.email ?? undefined,
      customerType: offer.customer.customerType,
    })
    setCart(prev => {
      const next = [...prev.filter(i => !(i as any).sampleOfferId), ...lines]
      broadcastCartState(next)
      return next
    })
    setPendingSample(null)
    setSampleRedemption({ offer, phone, substitutions: [] })
    setRedeemSampleCode(null)
    const unavailable = [offer.promoted, ...offer.promoItems].filter(p => !p.available).map(p => p.name)
    toast.push(
      unavailable.length > 0
        ? `Sample offer added. Unavailable: ${unavailable.join(', ')}. Offer the customer a substitute or cancel the redemption.`
        : 'Sample offer verified and added to the cart.',
      { type: unavailable.length > 0 ? 'warning' : 'success', duration: 6000 }
    )
  }

  const applySampleSubstitution = (
    target: { cartId: string; lineRole: 'PAID' | 'FREE'; originalProductId: string; originalName: string; promoItemId?: string },
    product: SampleProductOption
  ) => {
    const m = menuItems.find(x => x.id === product.id)
    setCart(prev => {
      const next = prev.map(i => i.id !== target.cartId ? i : ({
        ...(m || {}),
        ...i,
        name: target.lineRole === 'PAID' ? `${product.name} (sub for ${target.originalName})` : `${product.name} (FREE - sub for ${target.originalName})`,
        category: m?.category || i.category,
        price: target.lineRole === 'PAID' ? Number(product.price) : 0,
        sampleProductId: product.id,
        substitutedFrom: target.originalName,
      } as any))
      broadcastCartState(next)
      return next
    })
    setSampleRedemption(prev => prev ? {
      ...prev,
      substitutions: [
        ...prev.substitutions.filter(s => !(s.lineRole === target.lineRole && (s.promoItemId || null) === (target.promoItemId || null))),
        { lineRole: target.lineRole, promoItemId: target.promoItemId || null, originalProductId: target.originalProductId, substituteProductId: product.id },
      ],
    } : prev)
    setSampleSubTarget(null)
  }

  // waitFirst: pause before the first slip when it follows the sales receipt on the same printer
  const printSampleSlips = async (targetPrinterId: string, waitFirst = true): Promise<boolean> => {
    const jobs = pendingSampleEscPosRef.current
    if (!jobs.length || !currentBusinessId) return false
    pendingSampleEscPosRef.current = []
    let ok = true
    for (const [i, job] of jobs.entries()) {
      if (waitFirst || i > 0) await new Promise(r => setTimeout(r, 1500))
      try {
        await printRawEscPos(targetPrinterId, atob(job), currentBusinessId)
      } catch { ok = false; toast.error('Sample receipt failed to print. Reprint it from the Sample Offers report.') }
    }
    return ok
  }

  // Scanned sample receipt (global barcode modal, Step 2c) → phone verification modal
  useEffect(() => {
    const handler = (e: Event) => {
      const code = (e as CustomEvent).detail?.offerCode
      if (code) setRedeemSampleCode(code)
    }
    window.addEventListener('pos:scan-sample-offer', handler)
    return () => window.removeEventListener('pos:scan-sample-offer', handler)
  }, [])

  // Keep sample state consistent with the cart / selected customer
  useEffect(() => {
    if (pendingSample && pendingSample.customerId !== selectedCustomer?.id) setPendingSample(null)
    if (sampleRedemption && selectedCustomer?.id !== sampleRedemption.offer.customer.id) {
      cancelSampleRedemption()
      toast.push('Sample offer redemption cancelled because the customer changed.', { type: 'warning', duration: 5000 })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustomer?.id])
  useEffect(() => {
    if (sampleRedemption && !cart.some(i => (i as any).sampleOfferId)) setSampleRedemption(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart])

  if (status === 'loading' || businessLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900"></div>
      </div>
    )
  }

  // Don't render if no session or no business access
  if (!session || !isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-gray-900 mb-2">Access Denied</h2>
          <p className="text-gray-600">You need to be logged in to use the POS system.</p>
        </div>
      </div>
    )
  }

  // Check if user has any restaurant businesses
  const restaurantBusinesses = businesses.filter(b => b.businessType === 'restaurant' && b.isActive)
  const hasRestaurantBusinesses = restaurantBusinesses.length > 0

  // For non-admin users: require restaurant business selection
  if (!isAdmin) {
    // If current business is not restaurant (and one is selected), show error
    if (currentBusiness && !isRestaurantBusiness) {
      return <BusinessTypeRedirect />
    }

    // If no restaurant business selected, show prompt
    if (!currentBusinessId || !isRestaurantBusiness) {
      return (
        <div className="min-h-screen flex items-center justify-center">
          <div className="text-center max-w-md">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-2">Select a Restaurant Business</h2>
            <p className="text-gray-600 dark:text-gray-400 mb-4">
              Please select a restaurant business from the sidebar to access the POS system.
            </p>
            {hasRestaurantBusinesses && (
              <div className="space-y-2">
                <p className="text-sm text-gray-500">Available restaurant businesses:</p>
                {restaurantBusinesses.slice(0, 3).map(business => (
                  <div key={business.businessId} className="p-3 bg-gray-50 dark:bg-gray-800 rounded-lg">
                    <p className="font-medium">{business.businessName}</p>
                    <p className="text-sm text-gray-600 dark:text-gray-400">Role: {business.role}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )
    }
  }

  // Get businessId for order processing - use current business or first restaurant business
  const businessId = currentBusinessId || restaurantBusinesses[0]?.businessId || ''

  

  const addToCart = async (item: MenuItem) => {
    console.log('➕ Adding to cart:', item.name, 'Price:', item.price)

    // Block all additions while an AYLI combo session is active
    if (aylicSession) return

    // Intercept AYLI combo cards — open the combo modal
    if ((item as any).isAYLICombo) {
      const combo = aylicCombos.find(c => c.id === (item as any).aylicComboId)
      if (combo) setAylicSession(combo)
      return
    }

    // Intercept weight-sold items — open the weigh modal instead
    if (item.isSoldByWeight && item.pricePerKg) {
      setWeighingItem(item)
      return
    }

    const isESP32Token = (item as any).esp32Token === true
    const isR710Token = (item as any).r710Token === true
    const isAnyWiFiToken = isESP32Token || isR710Token

    // Block out-of-stock inventory-tracked items
    if (item.isInventoryTracked && (item.stockQuantity ?? 0) === 0) {
      toast.push(`"${item.name}" is out of stock.`, { type: 'warning', duration: 4000 })
      return
    }

    // Check portal health before adding ESP32 WiFi tokens
    if (isESP32Token) {
      try {
        const healthResponse = await fetch(`/api/wifi-portal/integration/health?businessId=${currentBusinessId}`)
        const healthData = await healthResponse.json()

        if (!healthData.success || healthData.health?.status !== 'healthy') {
          toast.push(`ESP32 WiFi Portal is currently unavailable. Cannot add ESP32 WiFi tokens to cart.`, {
            type: 'warning',
            duration: 6000
          })
          return
        }
      } catch (error) {
        toast.push(`Failed to verify ESP32 WiFi Portal status. Please try again.`, {
          type: 'warning',
          duration: 6000
        })
        return
      }
    }

    // Check available quantity for ESP32 WiFi tokens. MBM-338: R710 passes are
    // never blocked — with no ready code one is made on the device at payment.
    if (isESP32Token) {
      const availableQuantity = (item as any).availableQuantity || 0
      const currentCartQuantity = cart.find(c => c.id === item.id)?.quantity || 0

      if (availableQuantity <= currentCartQuantity) {
        const tokenType = isR710Token ? 'R710 WiFi' : 'ESP32 WiFi'
        if (availableQuantity === 0) {
          toast.push(`No ${tokenType} tokens available for "${item.name}".\n\nPlease create more tokens in the portal.`, {
            type: 'warning',
            duration: 7000
          })
        } else {
          toast.push(`Only ${availableQuantity} ${tokenType} token${availableQuantity === 1 ? '' : 's'} available for "${item.name}".`, {
            type: 'warning',
            duration: 6000
          })
        }
        return
      }
    }

    // Prevent adding $0 items to cart (except WiFi tokens)
    const isWiFiToken = isAnyWiFiToken
    if (!isWiFiToken && (!item.price || item.price <= 0)) {
      toast.push(`Cannot add "${item.name}" with $0 price to cart. Please set a price first or use discounts for price reductions.`, {
        type: 'warning',
        duration: 6000
      })
      return
    }

    // Check if item requires a companion item (e.g., side dish that needs a main)
    if (item.requiresCompanionItem) {
      // Check if cart has any items from the same category
      const hasCompanionInCart = cart.some(cartItem =>
        cartItem.category === item.category && !cartItem.requiresCompanionItem
      )

      if (!hasCompanionInCart) {
        console.log('⚠️ Companion item required, blocking add')
        toast.error(`"${item.name}" cannot be sold alone. Please add a main item from ${item.category} first.`)
        return
      }
    }

    const special = todaysSpecialRef.current
    const isTodaysSpecialItem = special && item.id === special.productId

    setCart(prev => {
      const existing = prev.find(i => i.id === item.id)
      let newCart: CartItem[]
      if (existing) {
        console.log('✅ Item already in cart, incrementing quantity')
        newCart = prev.map(i =>
          i.id === item.id ? { ...i, quantity: i.quantity + 1 } : i
        )
      } else {
        const cartItem: CartItem = isTodaysSpecialItem
          ? {
              ...item,
              price: special!.specialPrice,
              originalPrice: item.price,
              isTodaysSpecial: true,
              dailySpecialId: special!.specialId,
              quantity: 1,
            }
          : { ...item, quantity: 1 }

        newCart = [...prev, cartItem]

        // Auto-add add-on items + credit lines (only once per special)
        if (isTodaysSpecialItem && special!.addOns.length > 0) {
          const alreadyHasAddOns = prev.some(i => i.isTodaysSpecialAddOn)
          if (!alreadyHasAddOns) {
            for (const addOn of special!.addOns) {
              const addOnCartId = `special-addon-${addOn.addOnId}`
              const creditCartId = `special-credit-${addOn.addOnId}`
              newCart.push({
                id: addOnCartId,
                name: addOn.productName,
                price: addOn.unitPrice,
                category: 'special-addon',
                quantity: addOn.quantity,
                isTodaysSpecialAddOn: true,
                dailySpecialId: special!.specialId,
              } as CartItem)
              newCart.push({
                id: creditCartId,
                name: `Special Credit: ${addOn.productName}`,
                price: -addOn.unitPrice,
                category: 'special-credit',
                quantity: addOn.quantity,
                isTodaysSpecialCredit: true,
                forProductId: addOn.productId,
                dailySpecialId: special!.specialId,
              } as CartItem)
            }
          }
        }
      }
      // Broadcast updated cart to customer display
      broadcastCartState(newCart)
      return newCart
    })
  }
  // Keep ref current on every render so pos:add-to-cart event handler is never null
  addToCartRef.current = addToCart

  const handleReorder = (orderItems: any[]) => {
    setCart(prev => {
      const next = [...prev]
      for (const item of orderItems) {
        const name = item.product_variants?.business_products?.name || item.attributes?.productName || item.notes || 'Item'
        const variantId = item.productVariantId || item.id
        const price = Number(item.unitPrice) || 0
        const qty = Number(item.quantity) || 1
        const idx = next.findIndex(c => c.id === variantId)
        if (idx >= 0) {
          next[idx] = { ...next[idx], quantity: next[idx].quantity + qty }
        } else {
          next.push({ id: variantId, name, price, category: '', quantity: qty })
        }
      }
      return next
    })
    toast.push('Items added to cart', { type: 'success' })
  }

  const handleProductScanned = (product: any, variantId?: string) => {
    // Check if product is available
    if (!(product as any).isAvailable) {
      toast.push(`${product.name} is currently unavailable`)
      return
    }

    // If variant is specified, check variant availability
    const variant = variantId ? (product.variants || []).find((v: any) => v.id === variantId) : undefined
    if (variant && !(variant as any).isAvailable) {
      toast.push(`${product.name} (${variant.name}) is currently unavailable`)
      return
    }

    // Convert UniversalProduct to MenuItem format
    const menuItem: MenuItem = {
      id: variantId ? `${product.id}-${variantId}` : product.id,
      name: product.name + (variant?.name ? ` (${variant.name})` : ''),
      price: variant?.price || product.basePrice,
      category: 'scanned',
      isAvailable: true, // We've already checked availability
      originalPrice: (product as any).originalPrice,
      discountPercent: (product as any).discountPercent,
      spiceLevel: (product as any).spiceLevel,
      preparationTime: (product as any).preparationTime
    }

    addToCart(menuItem)
  }

  const removeFromCart = (itemId: string) => {
    // MBM-329 — removing any offer line cancels the whole redemption (offer stays valid)
    if (itemId.startsWith('sample:')) {
      cancelSampleRedemption()
      toast.push('Sample offer redemption cancelled. The offer is still valid until it expires.')
      return
    }
    setCart(prev => {
      const removedItem = prev.find(i => i.id === itemId)
      let newCart = prev.filter(i => i.id !== itemId)
      // If the today's special main item is removed, also remove its add-ons and credits
      if (removedItem?.isTodaysSpecial) {
        newCart = newCart.filter(i => !i.isTodaysSpecialAddOn && !i.isTodaysSpecialCredit)
      }
      // Broadcast updated cart to customer display
      broadcastCartState(newCart)
      return newCart
    })
  }

  const updateQuantity = (itemId: string, quantity: number) => {
    if (itemId.startsWith('sample:') && quantity > 0) {
      toast.push('Sample offer quantities are fixed. Add extra portions as a separate item.', { type: 'warning', duration: 4000 })
      return
    }
    if (quantity <= 0) {
      removeFromCart(itemId)
      return
    }
    // Cap WiFi token items at available quantity
    const cartItem = cart.find(i => i.id === itemId)
    if (cartItem && (cartItem as any).esp32Token) {
      const available = (cartItem as any).availableQuantity || 0
      if (quantity > available) {
        toast.push(`Only ${available} token${available === 1 ? '' : 's'} available for "${cartItem.name}".`, {
          type: 'warning',
          duration: 4000
        })
        return
      }
    }
    setCart(prev => {
      const newCart = prev.map(i => i.id === itemId ? { ...i, quantity } : i)
      // Broadcast updated cart to customer display
      broadcastCartState(newCart)
      return newCart
    })
  }

  const subtotal = Math.round(cart.reduce((sum, item) => sum + (Number(item.price) * item.quantity), 0) * 100) / 100
  const rewardCredit = (appliedReward && !skipRewardThisTime) ? Math.min(Number(appliedReward.rewardAmount), subtotal) : 0
  const couponDiscount = appliedCoupon ? Math.min(appliedCoupon.discountAmount, Math.max(0, subtotal - rewardCredit)) : 0
  const total = Math.round(Math.max(0, subtotal - rewardCredit - couponDiscount) * 100) / 100

  // Manual cart helpers
  const addToManualCart = (item: ManualCartItem) => {
    // If the success modal is showing, dismiss it and start fresh with this item
    if (manualSuccessActive) {
      setManualSuccessActive(false)
      setManualResetTrigger(n => n + 1)
      setManualCart([item])
      return
    }
    setManualCart(prev => {
      // For custom items, always add as new entry
      if (item.isCustom) return [...prev, item]
      // For menu items, increment quantity if already in cart
      const existing = prev.find(c => c.id === item.id)
      if (existing) {
        return prev.map(c => c.id === item.id ? { ...c, quantity: c.quantity + 1 } : c)
      }
      return [...prev, item]
    })
  }

  const updateManualCartQuantity = (id: string, qty: number) => {
    if (qty <= 0) {
      setManualCart(prev => prev.filter(c => c.id !== id))
    } else {
      setManualCart(prev => prev.map(c => c.id === id ? { ...c, quantity: qty } : c))
    }
  }

  const removeFromManualCart = (id: string) => {
    setManualCart(prev => prev.filter(c => c.id !== id))
  }

  const clearManualCart = () => setManualCart([])

  // Map category filter names to actual database category names
  const getCategoryFilter = (filterName: string): string => {
    const categoryMap: Record<string, string> = {
      'appetizers': 'Appetizers',
      'mains': 'Main Courses',
      'desserts': 'Desserts',
      'beverages': 'Beverages'
    }
    return categoryMap[filterName] || filterName
  }

  const categoryFiltered = selectedCategory === 'all'
    ? menuItems
    : selectedCategory === 'combos'
    ? menuItems.filter(item => item.isCombo === true)
    : menuItems.filter(item => item.category === getCategoryFilter(selectedCategory))

  // MBM-291: menu-number search — digit-first input shaped like a real menu
  // number (1+ digits, optional single trailing letter — same shape Menu
  // Numbers enforces) is treated as an exact-match number lookup across ALL
  // items regardless of category tab, not a fuzzy name search. Falls back to
  // normal text search the moment the input deviates from that shape (a
  // space, a second letter, etc.) — no fixed length cutoff.
  const trimmedSearch = searchTerm.trim()
  const isNumberSearch = /^[1-9][0-9]*[a-z]?$/i.test(trimmedSearch)
  const numberSearchMatch = isNumberSearch
    ? menuItems.find(item => {
        const num = (item as any).menuNumber as string | null | undefined
        return !!num && num.toLowerCase() === trimmedSearch.toLowerCase()
      }) ?? null
    : null

  const filteredItems = (searchTerm.trim() && !isNumberSearch
    ? categoryFiltered.filter(item => {
        const term = searchTerm.toLowerCase().trim()
        // "ayli" returns all AYLI combos regardless of name match
        if (term === 'ayli') return !!(item as any).isAYLICombo
        return item.name.toLowerCase().includes(term)
      })
    : categoryFiltered
  ).sort((a, b) => {
    const aSold = (a.soldToday || 0) > 0
    const bSold = (b.soldToday || 0) > 0

    // Sold-today items always come first
    if (aSold !== bSold) return aSold ? -1 : 1

    if (aSold && bSold) {
      // Both sold today — preserve first-sale-time order (position locked for the day)
      const aTime = a.firstSoldTodayAt ? new Date(a.firstSoldTodayAt).getTime() : Infinity
      const bTime = b.firstSoldTodayAt ? new Date(b.firstSoldTodayAt).getTime() : Infinity
      return aTime - bTime
    }

    // Both unsold — sort by purchase history then name
    const aPurchase = (a as any).purchaseCount || 0
    const bPurchase = (b as any).purchaseCount || 0
    if (bPurchase !== aPurchase) return bPurchase - aPurchase
    return a.name.localeCompare(b.name)
  })

  // MBM-350: before payment, correct any plain menu/inventory line whose price
  // changed since it was added (the till keeps the price it loaded; the orders
  // API charges it). Specials, combos, samples, weighed items and WiFi tokens
  // are priced differently and are left alone. Returns false when it changed
  // the cart, so the cashier checks the new total first.
  const checkCartPrices = async (): Promise<boolean> => {
    const changes = await findPriceChanges(businessId, cart
      .filter(i => {
        const a: any = i
        return !(i.isTodaysSpecial || i.isTodaysSpecialAddOn || i.isTodaysSpecialCredit || i.isCombo ||
          i.isSoldByWeight || a.sampleProductId || a.isAYLICombo || a.aylicData || a.esp32Token || a.r710Token ||
          a.wifiToken || a.isWiFiToken || a.attributes?.isCustomBulk)
      })
      .map(i => ({
        key: i.id,
        name: i.name,
        price: i.price,
        ...((i as any).attributes?.inventoryItemId
          ? { inventoryItemId: (i as any).attributes.inventoryItemId as string }
          : lineIdsFromCartId(i.id)),
      })))
    if (changes.length === 0) return true
    const byKey = new Map(changes.map(c => [c.key, c.newPrice]))
    const newCart = cart.map(i => byKey.has(i.id) && !i.isTodaysSpecial ? { ...i, price: byKey.get(i.id)! } : i)
    setCart(newCart)
    void customAlert(priceChangeAlert(changes))
    return false
  }

  const handleProcessOrderClick = async () => {
    console.log('🔄 Process Order clicked')
    if (cart.length === 0) {
      console.log('❌ Cart is empty, not processing')
      return
    }

    if (paymentMethod === 'CREDIT' && !selectedCustomer) {
      toast.error('Select a customer before using store credit.')
      return
    }

    // Delivery validations
    if (orderType === 'delivery' && !selectedCustomer) {
      toast.error('Please select a customer for delivery orders')
      return
    }
    if (orderType === 'delivery' && deliveryAccount?.isBlacklisted) {
      toast.error(`Delivery blocked: ${deliveryAccount.blacklistReason || 'Customer is blacklisted from delivery'}`)
      return
    }

    if (!(await checkCartPrices())) return

    // Calculate totals for payment broadcast (must match component-level total with discounts)
    const subtotal = cart.reduce((sum, item) => sum + (item.price * item.quantity), 0)
    const tax = taxIncludedInPrice
      ? subtotal * (taxRate / (100 + taxRate))
      : subtotal * (taxRate / 100)
    const baseTotal = taxIncludedInPrice ? subtotal : subtotal + tax
    const total = Math.max(0, baseTotal - rewardCredit - couponDiscount)
    const { fee: _ecoFee, total: displayTotal } = paymentMethod === 'ECOCASH'
      ? getEcocashSummary(total, currentBusiness)
      : { fee: 0, total }

    // Broadcast payment started to customer display
    sendToDisplay('PAYMENT_STARTED', {
      subtotal,
      tax,
      total: displayTotal,
      ecocashFee: _ecoFee,
      paymentMethod: paymentMethod
    })

    // If credit fully covers a dine-in/takeaway order, auto-select CREDIT payment
    const creditAvailable = (applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted)
      ? Math.min(deliveryAccount.balance, total) : 0
    if (creditAvailable >= total && total > 0 && orderType !== 'delivery') {
      setPaymentMethod('CREDIT')
    }

    // Open payment modal
    setAmountReceived('') // Start at zero so cashier can enter amount received
    setEcocashTxCode('')
    setShowPaymentModal(true)
  }

  const completeOrderWithPayment = async () => {
    // Meal-program cash payment — create transaction now that payment is collected
    if (mealProgramCashDue !== null) {
      const received = parseFloat(amountReceived) || 0
      if (pendingMealTransaction) {
        // Submit the transaction to the API now (after payment confirmed)
        setOrderSubmitting(true)
        try {
          const res = await fetch('/api/restaurant/meal-program/transactions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              businessId: currentBusinessId,
              ...(pendingMealTransaction.participantId
                ? { participantId: pendingMealTransaction.participantId }
                : { employeeId: pendingMealTransaction.employeeId }),
              subsidizedItem: pendingMealTransaction.subsidizedItem,
              cashItems: pendingMealTransaction.cashItems,
              soldByEmployeeId: employeeId,
            }),
          })
          const data = await res.json()
          if (!res.ok || !data.success) {
            toast.error(data.error || 'Transaction failed')
            setOrderSubmitting(false)
            return
          }
          setCompletedOrder((prev: any) => prev ? {
            ...prev,
            orderNumber: data.data.orderNumber,
            customerName: pendingMealTransaction.participantName,
            paymentMethod: 'CASH',
            amountReceived: received,
            change: Math.max(0, received - mealProgramCashDue),
          } : prev)
          setPendingMealTransaction(null)
          setMealPanelKey(k => k + 1)
        } catch {
          toast.error('Transaction failed')
          setOrderSubmitting(false)
          return
        }
        setOrderSubmitting(false)
      } else {
        // Transaction already saved (fully subsidised path shouldn't reach here, but handle gracefully)
        setCompletedOrder((prev: any) => prev ? {
          ...prev,
          paymentMethod: 'CASH',
          amountReceived: received,
          change: Math.max(0, received - mealProgramCashDue),
        } : prev)
      }
      setShowPaymentModal(false)
      setMealProgramCashDue(null)
      setAmountReceived('')
      setEcocashTxCode('')
      setShowReceiptModal(true)
      return
    }

    console.log('💳 Completing order with payment')
    console.log('Cart items:', cart)
    console.log('Payment method:', paymentMethod)
    console.log('Amount received:', amountReceived)

    // Prevent duplicate concurrent submissions
    if (submitInFlightRef.current || orderSubmitting) {
      console.log('⏸️ Already processing an order, skipping')
      return
    }
    submitInFlightRef.current = true
    setOrderSubmitting(true)
    sendToDisplay('PROCESSING_PAYMENT', { subtotal: cart.reduce((s, i) => s + Number(i.price) * i.quantity, 0), tax: 0, total: 0 })

    try {
      console.log('📤 Sending order request...')
      // Generate a simple idempotency key per submission
      const idempotencyKey = generateUuid()

      // A1 — Compute credit/EcoCash split ONCE so every downstream use is consistent
      // Note: delivery credit is applied via the delivery API separately, but ecoBase must still
      // account for the credit amount so the EcoCash fee is calculated on the correct remainder.
      const creditApplied = (applyCredit && (deliveryAccount?.balance ?? 0) > 0)
        ? Math.min(deliveryAccount!.balance, total) : 0
      const ecoBase = Math.max(0, total - creditApplied)  // the portion EcoCash actually charges
      const ecocashFee = paymentMethod === 'ECOCASH'
        ? calcEcocashFeeFromBusiness(ecoBase, currentBusiness)  // A1: was `total`
        : 0

      // Auto-add free WiFi token if cart has a today's special and no WiFi token yet
      // MBM-329 — offer lines use a 'sample:' cart key; the server needs the real product id
      let cartForOrder = cart.map(i => (i as any).sampleProductId ? ({ ...i, id: (i as any).sampleProductId } as CartItem) : i)
      const hasSpecialInCart = cartForOrder.some(i => i.isTodaysSpecial && todaysSpecial?.includeWifi)
      const hasWifiAlready = cartForOrder.some(i => (i as any).esp32Token || (i as any).r710Token)
      if (hasSpecialInCart && !hasWifiAlready) {
        // Prefer a token with stock, but fall back to any token — server will generate fresh if pool is empty
        const wifiMenuItem =
          menuItems.find(i => ((i as any).esp32Token || (i as any).r710Token) && (i as any).availableQuantity > 0) ??
          menuItems.find(i => (i as any).esp32Token || (i as any).r710Token)
        if (wifiMenuItem) {
          cartForOrder.push({
            ...wifiMenuItem,
            price: 0,
            quantity: 1,
            name: `${wifiMenuItem.name} (Free — Today's Special)`,
          } as CartItem)
        }
        // No WiFi menu item at all — proceed without, server handles gracefully
      }

      // Use rounded total if cash rounding was applied without distributing to items
      const effectiveTotal = (paymentMethod === 'CASH' && cashRoundedTotal !== null) ? cashRoundedTotal : total

      const requestBody = {
        items: cartForOrder,
        total: effectiveTotal,
        discountAmount: rewardCredit + couponDiscount,
        rewardId: (appliedReward && !skipRewardThisTime) ? appliedReward.id : undefined,
        ...(appliedCoupon ? {
          couponId: appliedCoupon.id,
          couponCode: appliedCoupon.code,
          couponDiscount: couponDiscount,
          couponCustomerPhone: appliedCoupon.customerPhone
        } : {}),
        businessId: businessId,
        paymentMethod: paymentMethod === 'CREDIT' ? 'STORE_CREDIT' : paymentMethod,
        // A2 — For EcoCash send only the post-credit remainder, not the full food total
        amountReceived: paymentMethod === 'CASH' ? parseFloat(amountReceived)
          : (paymentMethod === 'ON_DELIVERY' || paymentMethod === 'ON_PICKUP') ? 0
          : paymentMethod === 'ECOCASH' ? ecoBase
          : total,
        ...(paymentMethod === 'ECOCASH' ? {
          ecocashTxCode: ecocashTxCode.trim(),
          ecocashFeeType: currentBusiness?.ecocashFeeType,
          ecocashFeeValue: currentBusiness?.ecocashFeeValue,
          // A3 — Send pre-computed values so server trusts client calculation (incl. minimumFee)
          ecocashBase: ecoBase,
          ecocashFeeAmount: ecocashFee,
        } : {}),
        idempotencyKey,
        customerId: selectedCustomer?.id || null,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(selectedSalesperson?.employeeId ? { salespersonEmployeeId: selectedSalesperson.employeeId } : {}),
        ...(pendingSample ? {
          sampleIssue: {
            productId: pendingSample.productId,
            promoItems: pendingSample.promoItems.map(p => ({ productId: p.productId, quantity: p.quantity })),
          },
        } : {}),
        ...(sampleRedemption ? {
          sampleRedemption: {
            offerId: sampleRedemption.offer.id,
            offerCode: sampleRedemption.offer.offerCode,
            phone: sampleRedemption.phone,
            substitutions: sampleRedemption.substitutions,
          },
        } : {}),
      }
      console.log('Request body:', requestBody)

      const response = await fetch('/api/restaurant/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      })

      console.log('Response status:', response.status)
      console.log('Response ok:', response.ok)

      if (response.ok) {
        const result = await response.json()

        // DEBUG: Log API response to see token data
        console.log('🔍 [API Response - Full Result]:', result)
        console.log('📡 [ESP32 Tokens]:', result.wifiTokens)
        console.log('📶 [R710 Tokens]:', result.r710Tokens)
        console.log('🏢 [Business Info]:', result.businessInfo)

        // Store completed order with all details for receipt
        // Build items array — include free reward product if API returned one
        const receiptItems: CartItem[] = [...cart]
        if (result.rewardFreeItem) {
          receiptItems.push({ ...result.rewardFreeItem, id: 'reward-free', category: 'promo' })
        }
        // MBM-329 — the free sample shows on the sales receipt at $0
        if (result.sampleOffer) {
          receiptItems.push({ id: 'sample-free', name: `FREE SAMPLE - ${result.sampleOffer.sampledProductName}`, price: 0, quantity: 1, category: 'sample' } as CartItem)
        }
        // MBM-338 — WiFi whose code couldn't be made was not charged; the server
        // lowered the order total, so the receipt takes it off too.
        const wifiNotCharged = Number(result.attributes?.wifiNotCharged || 0)
        if (wifiNotCharged > 0) {
          receiptItems.push({ id: 'wifi-not-issued', name: '📶 WiFi not issued — not charged', price: -wifiNotCharged, quantity: 1, category: 'wifi' } as CartItem)
          toast.push(`📶 WiFi not issued — $${wifiNotCharged.toFixed(2)} not charged. Give this back to the customer.`, { type: 'error', duration: 15000 })
        }
        const chargedTotal = total - wifiNotCharged

        console.log('🟢 [completeOrder] paymentMethod:', paymentMethod, 'ecocashTxCode:', ecocashTxCode)
        // Note: ecocashFee and ecoBase are computed above (A1) and reused here

        const orderForReceipt: {
          orderNumber: any; items: any[]; subtotal: number; total: number;
          discountAmount?: number; rewardCouponCode?: string;
          paymentMethod: string; amountReceived: number; change: number; date: string;
          wifiTokens: any; r710Tokens: any; businessInfo: any; footerMessage?: string;
          customerName?: string; customerPhone?: string;
          ecocashFeeAmount?: number; ecocashTransactionCode?: string; ecocashBase?: number;
          customerAddress?: string; customerCity?: string;
          orderId?: string; orderType?: string; deliveryNote?: string;
          creditPayment?: { openingBalance: number; creditUsed: number; changeToCredit?: number; closingBalance: number };
          customerCreditBalance?: number;
        } = {
          orderNumber: result.orderNumber,
          items: receiptItems,
          subtotal: chargedTotal + rewardCredit, // show pre-discount subtotal
          total: chargedTotal,
          discountAmount: rewardCredit > 0 ? rewardCredit : undefined,
          rewardCouponCode: (appliedReward && !skipRewardThisTime) ? appliedReward.couponCode : undefined,
          paymentMethod: paymentMethod,
          amountReceived: (paymentMethod === 'ON_DELIVERY' || paymentMethod === 'ON_PICKUP') ? 0
            : paymentMethod === 'CASH' ? parseFloat(amountReceived) : chargedTotal,
          change: (paymentMethod === 'ON_DELIVERY' || paymentMethod === 'ON_PICKUP') ? 0
            : paymentMethod === 'CASH' ? parseFloat(amountReceived) - chargedTotal : 0,
          ecocashFeeAmount: paymentMethod === 'ECOCASH' ? ecocashFee : undefined,
          ecocashTransactionCode: paymentMethod === 'ECOCASH' ? ecocashTxCode.trim() : undefined,
          // A4 — ecocashBase: the post-credit portion that EcoCash actually charged
          ecocashBase: paymentMethod === 'ECOCASH' ? ecoBase : undefined,
          date: formatDateTime(new Date()),
          wifiTokens: result.wifiTokens || [], // ESP32 tokens
          r710Tokens: result.r710Tokens || [],  // R710 tokens
          businessInfo: result.businessInfo,    // Business details (address, phone)
          customerName: selectedCustomer?.name,
          customerPhone: selectedCustomer?.phone,
          customerAddress: selectedCustomer?.address,
          customerCity: selectedCustomer?.city,
          orderId: result.id,
          orderType: orderType,
          deliveryNote: deliveryNote || undefined,
          customerCreditBalance: (() => {
            if (!selectedCustomer || (deliveryAccount?.balance ?? 0) <= 0) return undefined
            const creditApplied = (applyCredit && !deliveryAccount?.isBlacklisted)
              ? Math.min(deliveryAccount!.balance, total) : 0
            const cashChange = parseFloat(amountReceived || '0') - total
            const changeSaved = (saveChangeToCredit && cashChange > 0) ? cashChange : 0
            return Math.max(0, deliveryAccount!.balance - creditApplied + changeSaved)
          })(),
          creditPayment: (() => {
            const creditToApply = (applyCredit && (deliveryAccount?.balance ?? 0) > 0)
              ? Math.min(deliveryAccount!.balance, total) : 0
            const cashReceived = parseFloat(amountReceived || '0')
            const cashChange = Math.max(0, cashReceived - total)
            const changeSave = (saveChangeToCredit && cashChange > 0) ? cashChange : 0
            const openingBal = deliveryAccount?.balance ?? 0
            // MBM-291: the receipt must always show a customer's credit balance
            // when they have one — not only when this transaction touched it.
            if (creditToApply <= 0 && changeSave <= 0) {
              if (!selectedCustomer || openingBal <= 0) return undefined
              return { openingBalance: openingBal, creditUsed: 0, changeToCredit: undefined, closingBalance: openingBal }
            }
            const closingBal = Math.max(0, openingBal - creditToApply + changeSave)
            return { openingBalance: openingBal, creditUsed: creditToApply, changeToCredit: changeSave > 0 ? changeSave : undefined, closingBalance: closingBal }
          })(),
        }

        // Post-checkout: run campaign eligibility for attached customer
        const customerForReward = selectedCustomer
        if (customerForReward && businessId) {
          try {
            const runRes = await fetch(`/api/business/${businessId}/promo-campaigns/run`, { method: 'POST' })
            const runData = await runRes.json()
            if (runData.success && runData.data.newRewardsCount > 0) {
              toast.push(`${customerForReward.name} earned a new reward!`, { type: 'success', duration: 5000 })
              // Fetch earned reward code to print on receipt
              try {
                const rewardRes = await fetch(`/api/customers/${customerForReward.id}/rewards?businessId=${businessId}`)
                const rewardData = await rewardRes.json()
                if (rewardData.success && rewardData.data.length > 0) {
                  const earned = rewardData.data[0]
                  const expiryDate = new Date(earned.expiresAt).toLocaleDateString()
                  const rewardLabel = earned.rewardType === 'CREDIT'
                    ? `$${Number(earned.rewardAmount).toFixed(2)} credit`
                    : 'Free WiFi'
                  orderForReceipt.footerMessage = `NEW REWARD EARNED: ${rewardLabel}! Code: ${earned.couponCode} (valid until ${expiryDate})\nThank you for dining with us!`
                }
              } catch { /* non-critical */ }
            }
          } catch { /* non-critical */ }
        }

        setCompletedOrder(orderForReceipt)

        // Delivery: pre-generate ESC/POS strings for kitchen + customer copies
        if (orderType === 'delivery') {
          const biz = businessDetails || currentBusiness
          // Use short sequence only (e.g. DEL-0009) — same char count as inventory barcodes → fat scannable bars
          const seq = orderForReceipt.orderNumber.split('-').pop() || '0000'
          const barcodeText = `DEL-${seq}`
          const barcodeEscPos = await generateBarcodeEscPos(barcodeText).catch(() => undefined)
          const bizId = businessDetails?.id || currentBusiness?.id || ''
          const dailyCountRes = await fetch(`/api/restaurant/delivery/daily-count?businessId=${bizId}`).catch(() => null)
          const dailyCountData = dailyCountRes?.ok ? await dailyCountRes.json().catch(() => null) : null
          const dailyDeliveryCount: number | undefined = dailyCountData?.deliveryCount
          // Compute delivery credit fields from POS state
          const _openingBal = deliveryAccount?.balance ?? 0
          const _creditUsed = (applyCredit && _openingBal > 0) ? Math.min(_openingBal, total) : 0
          const _creditBal = Math.max(0, _openingBal - _creditUsed)
          // When EcoCash paid the remainder at POS, the delivery is fully prepaid — no balance owed on delivery
          const _ecoCoversRemainder = paymentMethod === 'ECOCASH' && _creditUsed > 0 && _creditUsed < total
          const _payMode: 'PREPAID' | 'PARTIAL' | 'ON_DELIVERY' =
            _creditUsed >= total ? 'PREPAID'
            : _ecoCoversRemainder ? 'PREPAID'
            : _creditUsed > 0 ? 'PARTIAL'
            : 'ON_DELIVERY'

          const deliveryPrintData: DeliveryReceiptData = {
            businessName: biz?.businessName || orderForReceipt.businessInfo?.businessName || '',
            businessAddress: biz?.address || orderForReceipt.businessInfo?.address || undefined,
            businessPhone: biz?.phone || orderForReceipt.businessInfo?.phone || undefined,
            orderNumber: orderForReceipt.orderNumber,
            orderId: result.id,
            customerName: selectedCustomer?.name || '',
            customerPhone: selectedCustomer?.phone || undefined,
            items: cart.map(i => ({ name: i.name, quantity: i.quantity })),
            deliveryNote: deliveryNote || undefined,
            transactionDate: new Date(),
            orderTotal: total,
            openingCreditBalance: _openingBal > 0 ? _openingBal : undefined,
            creditUsed: _creditUsed > 0 ? _creditUsed : undefined,
            creditBalance: _openingBal > 0 ? _creditBal : undefined,
            paymentMode: _payMode,
            ecocashPaid: _ecoCoversRemainder ? ecoBase + ecocashFee : undefined,
            barcodeEscPos,
            dailyDeliveryCount,
          }
          const toB64 = (s: string) => {
            const bytes = new Uint8Array(s.length)
            for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff
            let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b) }); return btoa(bin)
          }
          const kitchenEsc = generateDeliveryKitchenReceipt(deliveryPrintData)
          const customerEsc = generateDeliveryCustomerReceipt(deliveryPrintData)
          setPendingDeliveryEscPos([toB64(kitchenEsc), toB64(customerEsc)])
        } else {
          setPendingDeliveryEscPos([])
        }

        // MBM-329 — pre-generate the separate sample receipt (printed after the sales receipt)
        if (result.sampleOffer) {
          const so = result.sampleOffer
          const barcodeEscPos = await generateBarcodeEscPos(so.offerCode).catch(() => undefined)
          const esc = generateSampleOfferReceipt({ ...so, barcodeEscPos })
          const jobs = [escPosToBase64(esc)]
          pendingSampleEscPosRef.current = jobs
          setPendingSampleEscPos(jobs)
        } else {
          pendingSampleEscPosRef.current = []
          setPendingSampleEscPos([])
        }
        if (result.sampleOfferWarning) {
          toast.push(result.sampleOfferWarning, { type: 'warning', duration: 8000 })
        }
        setPendingSample(null)
        setSampleRedemption(null)

        // Delivery: attach delivery meta (pass explicit applyCredit flag)
        if (orderType === 'delivery' && selectedCustomer) {
          fetch('/api/restaurant/delivery/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderId: result.id, customerId: selectedCustomer.id, deliveryNote: deliveryNote || undefined, applyCredit }),
          }).catch(() => {})
        }

        // Dine-in / takeaway: apply credit and/or save change to credit (one combined call)
        if (orderType !== 'delivery' && selectedCustomer && currentBusinessId) {
          const creditToApply = (applyCredit && (deliveryAccount?.balance ?? 0) > 0)
            ? Math.min(deliveryAccount!.balance, total) : 0
          const cashReceived = parseFloat(amountReceived || '0')
          const cashChange = Math.max(0, cashReceived - total)
          const changeSave = (saveChangeToCredit && cashChange > 0) ? cashChange : 0
          if (creditToApply > 0 || changeSave > 0) {
            fetch('/api/restaurant/orders/apply-credit', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                orderId: result.id,
                customerId: selectedCustomer.id,
                businessId: currentBusinessId,
                creditToApply,
                changeToCredit: changeSave > 0 ? changeSave : undefined,
                orderType,
              }),
            }).catch(() => {})
          }
        }

        // Close payment modal
        setShowPaymentModal(false)

        // Show receipt modal
        setShowReceiptModal(true)

        // Broadcast payment complete to customer display (cart will clear after 4 seconds on display)
        // effectiveTotal (not total) — the actual order was submitted with
        // the rounded total (see requestBody.total above); the customer's
        // final on-screen confirmation must match what they were actually
        // charged, not the pre-rounding figure.
        sendToDisplay('PAYMENT_COMPLETE', {
          subtotal: effectiveTotal,
          tax: 0,
          total: effectiveTotal,
          customerName: selectedCustomer?.name || null
        })

        // Optimistic stock update: decrement stockQuantity for sold inventory-tracked items
        // (cart is still the pre-clear snapshot here — React async closure)
        const inventorySold = cart.filter(i => i.isInventoryTracked)
        if (inventorySold.length > 0) {
          setMenuItems(prev => prev.map(menuItem => {
            const sold = inventorySold.find(c => c.id === menuItem.id)
            if (sold) {
              return { ...menuItem, stockQuantity: Math.max(0, (menuItem.stockQuantity ?? 0) - sold.quantity) }
            }
            return menuItem
          }))
        }

        // Clear cart on POS and global cart
        setCart([])
        clearGlobalCart()
        // Clear any coupon applied via mini-cart
        removeCoupon()
        window.dispatchEvent(new Event('coupon-removed'))

        // Reset customer for next sale
        setSelectedCustomer(null)
        setAppliedReward(null)
        setSkipRewardThisTime(false)
        setShowRewardHistory(false)
        setApplyCredit(true)
        setSaveChangeToCredit(false)
        autoAppliedForRef.current = null
        setShowQuickRegister(false)
        setOrderType('dine-in')
        setDeliveryNote('')
        setDeliveryAccount(null)

        // Reset payment fields
        setPaymentMethod('CASH')
        setAmountReceived('')
        setEcocashTxCode('')
        setCashRoundingApplied(false)
        setCashRoundedTotal(null)

        console.log('✅ Order created:', result.orderNumber)

      } else if (response.status === 409) {
        const errorData = await response.json().catch(() => null)
        const errorMessage = errorData?.error || errorData?.message || 'Failed to process order'
        toast.error(`Order Failed:\n\n${errorMessage}`)
      } else {
        // Handle error response
        const errorData = await response.json().catch(() => null)
        const errorMessage = errorData?.error || errorData?.message || 'Failed to process order'
        console.error('Order processing failed:', errorMessage, errorData)

        // Use error toast with longer duration for critical errors
        toast.error(`Order Failed:\n\n${errorMessage}`)
      }
    } catch (error: any) {
      console.error('Order processing error:', error)
      toast.error(`Order Failed:\n\n${error.message || 'Network error occurred. Please try again.'}`)
    }
    finally {
      submitInFlightRef.current = false
      setOrderSubmitting(false)
    }
  }

  // Simple UUID generator (v4-like). Good enough for client-side idempotency keys.
  const generateUuid = () => {
    // Return a RFC4122 v4 compliant UUID via simple random approach
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8)
      return v.toString(16)
    })
  }
  return (
    <BusinessTypeRoute requiredBusinessType="restaurant">
      {/* ── AYLI Combo Modal (session-exclusive, blocks all other POS interaction) ── */}
      {aylicSession && (
        <AYLIComboModal
          combo={aylicSession}
          cashRoundingConfig={getCashRoundingConfig((currentBusiness ?? {}) as any)}
          onCancel={() => {
            aylicInProgressRef.current = null
            setAylicSession(null)
            broadcastCartState(cart)
          }}
          onProgress={(snapshot) => {
            const totalPrice = snapshot.basePrice + snapshot.lines.reduce((s, l) => s + l.linePrice, 0)
            aylicInProgressRef.current = {
              id: 'aylic-in-progress',
              name: `🥗 ${snapshot.comboName} (${snapshot.size.charAt(0).toUpperCase() + snapshot.size.slice(1)}) — Building...`,
              price: totalPrice,
              quantity: 1,
              category: 'ayli-combos',
              isAYLICombo: true,
              aylicData: { ...snapshot, totalPrice },
            }
            broadcastCartState(cart)
          }}
          onConfirm={(data: AYLIComboData) => {
            aylicInProgressRef.current = null
            const comboCartItem: CartItem = {
              id: `aylic-${data.comboId}-${Date.now()}`,
              name: `${data.comboName} (${data.size.charAt(0).toUpperCase() + data.size.slice(1)})`,
              price: data.totalPrice,
              quantity: 1,
              category: 'ayli-combos',
              isAYLICombo: true,
              aylicData: data,
            } as any
            if (data.roundingDiscount && data.roundingDiscount > 0) {
              const discountItem: CartItem = {
                id: `rounding-discount-${Date.now()}`,
                name: 'Promotional Discount (CR)',
                price: -data.roundingDiscount,
                quantity: 1,
                category: 'discount',
                isRoundingDiscount: true,
              } as any
              setCart(prev => [...prev, comboCartItem, discountItem])
            } else {
              setCart(prev => [...prev, comboCartItem])
            }
            setAylicSession(null)
          }}
        />
      )}

      {/* ── Weigh Item Modal ──────────────────────────────────────────────── */}
      {weighingItem && weighingItem.pricePerKg && (
        <WeighItemModal
          itemName={weighingItem.name}
          pricePerKg={weighingItem.pricePerKg}
          onCancel={() => setWeighingItem(null)}
          onConfirm={(weightKg, totalPrice) => {
            const weightedItem: MenuItem = {
              ...weighingItem,
              price: totalPrice,
              name: `${weighingItem.name} (${weightKg.toFixed(3)} kg)`,
            }
            setCart((prev) => {
              const existing = prev.find((c) => c.id === weighingItem.id && c.name === weightedItem.name)
              if (existing) {
                return prev.map((c) => c.id === weighingItem.id && c.name === weightedItem.name
                  ? { ...c, quantity: c.quantity + 1 }
                  : c
                )
              }
              return [...prev, { ...weightedItem, quantity: 1 }]
            })
            setWeighingItem(null)
            tareScale()
          }}
        />
      )}

      {/* ── Stock Take in-progress warning dialog ─────────────────────────── */}
      {showStockTakeWarning && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[9999]">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-sm w-full mx-4 overflow-hidden">
            <div className="px-5 py-4 bg-amber-500 dark:bg-amber-600 flex items-center gap-3">
              <span className="text-2xl">⚠️</span>
              <h3 className="text-base font-bold text-white">Stock Take In Progress</h3>
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-gray-600 dark:text-gray-300">
                A stock take is currently in progress for this business. Processing this sale may affect stock count accuracy.
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-300 mt-2">
                Do you want to proceed with this sale?
              </p>
            </div>
            <div className="px-5 pb-4 flex gap-2 justify-end">
              <button
                onClick={() => { setShowStockTakeWarning(false); setPendingStockTakeOrderBody(null) }}
                className="px-4 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
                Cancel
              </button>
              <button
                onClick={async () => {
                  setShowStockTakeWarning(false)
                  if (!pendingStockTakeOrderBody) return
                  try {
                    setOrderSubmitting(true)
                    const retryBody = { ...pendingStockTakeOrderBody }
                    const response = await fetch('/api/restaurant/orders', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(retryBody),
                    })
                    if (response.ok) {
                      const result = await response.json()
                      setCompletedOrder({ orderNumber: result.orderNumber, items: [...cart], subtotal: 0, total: 0, paymentMethod, amountReceived: 0, change: 0, date: new Date().toISOString(), wifiTokens: result.wifiTokens, r710Tokens: result.r710Tokens, businessInfo: result.businessInfo })
                      setShowPaymentModal(false)
                      setShowReceiptModal(true)
                      setCart([])
                    } else {
                      const errData = await response.json().catch(() => null)
                      toast.error(errData?.error || 'Failed to process order')
                    }
                  } finally {
                    setOrderSubmitting(false)
                    setPendingStockTakeOrderBody(null)
                  }
                }}
                className="px-4 py-2 text-sm bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-medium">
                Proceed Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Cart validation warning dialog ────────────────────────────────── */}
      {showCartWarning && cartValidationWarnings.length > 0 && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[9999]">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 overflow-hidden">
            <div className="px-5 py-4 bg-amber-500 dark:bg-amber-600 flex items-center gap-3">
              <span className="text-2xl">⚠️</span>
              <div>
                <h3 className="text-base font-bold text-white">Stale cart items removed</h3>
                <p className="text-xs text-amber-100">
                  {cartValidationWarnings.length} item{cartValidationWarnings.length !== 1 ? 's' : ''} from your saved cart
                  {cartValidationWarnings.length !== 1 ? ' were' : ' was'} no longer valid and{' '}
                  {cartValidationWarnings.length !== 1 ? 'have' : 'has'} been removed automatically.
                </p>
              </div>
            </div>
            <div className="px-5 py-4 space-y-2 max-h-64 overflow-y-auto">
              {cartValidationWarnings.map((w, i) => (
                <div key={i} className="flex items-start gap-2 py-1.5 border-b border-gray-100 dark:border-gray-700 last:border-0">
                  <span className="text-red-500 mt-0.5 shrink-0">✕</span>
                  <div>
                    <p className="text-sm font-medium text-gray-900 dark:text-white">{w.name}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">{w.reason}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-5 pb-4 pt-2">
              <button
                onClick={() => {
                  setShowCartWarning(false)
                  setCartValidationWarnings([])
                }}
                className="w-full py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-semibold text-sm"
              >
                OK — Continue with valid items
              </button>
            </div>
          </div>
        </div>
      )}

      {currentBusinessId && (
        <RecordExpenseModal
          businessId={currentBusinessId}
          isOpen={showRecordExpense}
          onClose={() => { setShowRecordExpense(false); setRecordExpenseRefresh(n => n + 1) }}
        />
      )}

      <div className="min-h-screen page-background bg-white dark:bg-gray-900">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 lg:gap-6 p-2 lg:p-4 lg:items-start">
          <div className="lg:col-span-2 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-lg sm:text-2xl font-bold text-primary">Point of Sale</h1>
                {currentBusinessId && (
                  <RecordExpenseButton
                    businessId={currentBusinessId}
                    refreshKey={recordExpenseRefresh}
                    onClick={() => setShowRecordExpense(true)}
                  />
                )}
              </div>
              {/* MBM-299 — collapsed by default (mobile + desktop), matching
                  the same treatment applied to grocery POS. */}
              {/* MBM-360: shortcuts, always visible */}
              <div className="flex items-start gap-2">
              <PosQuickLinks businessType="restaurant" businessId={currentBusinessId} className="shrink-0 pt-0.5" />
              <CollapsibleSection className="flex-1 min-w-0" title="Quick Actions" icon="🔗">
              <div className="flex gap-1.5 sm:gap-2 flex-wrap">
                {/* No second screen to put this on a phone/tablet — see
                    the isMobile comment above. */}
                {!isMobile && (
                  <button
                    onClick={async () => {
                      try {
                        await openDisplay()
                      } catch (error) {
                        toast.error('Failed to open customer display. Please allow popups for this site.')
                      }
                    }}
                    className="px-2 sm:px-4 py-1.5 sm:py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-xs sm:text-sm font-medium"
                    title="Open Customer Display"
                  >
                    🖥️ <span className="hidden sm:inline">Display</span>
                  </button>
                )}
                <Link
                  href="/restaurant/settings/pos"
                  className="px-2 sm:px-4 py-1.5 sm:py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors text-xs sm:text-sm font-medium"
                  title="POS Settings"
                >
                  ⚙️ <span className="hidden sm:inline">Settings</span>
                </Link>
                {/* Menu Management - Only for users with canManageMenu permission */}
                {(isAdmin || hasPermission('canManageMenu')) && (
                  <Link
                    href="/restaurant/menu"
                    className="px-2 sm:px-4 py-1.5 sm:py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-xs sm:text-sm font-medium"
                  >
                    📋 <span className="hidden sm:inline">Menu</span>
                  </Link>
                )}
                <Link
                  href="/restaurant/orders"
                  className="px-2 sm:px-4 py-1.5 sm:py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors text-xs sm:text-sm font-medium"
                >
                  📦 <span className="hidden sm:inline">Orders</span>
                </Link>
                {/* Reports - Only for users with report access */}
                {(isAdmin || hasPermission('canViewWifiReports') || hasPermission('canAccessFinancialData')) && (
                  <>
                    <Link
                      href="/restaurant/reports"
                      className="px-2 sm:px-4 py-1.5 sm:py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-xs sm:text-sm font-medium"
                    >
                      📊 <span className="hidden sm:inline">Reports</span>
                    </Link>
                    <Link
                      href="/restaurant/reports/end-of-day"
                      className="px-2 sm:px-4 py-1.5 sm:py-2 bg-green-700 text-white rounded-lg hover:bg-green-800 transition-colors text-xs sm:text-sm font-medium"
                    >
                      🌙 <span className="hidden sm:inline">End of Day</span>
                    </Link>
                  </>
                )}
              </div>
              </CollapsibleSection>
              </div>
            </div>

            {/* Live / Manual Entry Mode Toggle + Scale Toggle — MBM-299:
                collapsed by default, matching grocery POS's toolbar. */}
            {(isAdmin || hasPermission('canEnterManualOrders')) && (
              <CollapsibleSection title="POS Mode & Tools" icon="🛠️">
              <div className="flex items-center gap-2 flex-wrap">
              <div className="flex gap-1 bg-gray-100 dark:bg-gray-800 rounded-lg p-1 w-fit">
                <button
                  onClick={() => setPosMode('live')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    posMode === 'live'
                      ? 'bg-white dark:bg-gray-700 text-blue-600 dark:text-blue-400 shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                  }`}
                >
                  Live POS
                </button>
                <button
                  onClick={() => setPosMode('manual')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    posMode === 'manual'
                      ? 'bg-white dark:bg-gray-700 text-orange-600 dark:text-orange-400 shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                  }`}
                >
                  Manual Entry
                </button>
                <button
                  onClick={() => setPosMode('meal_program')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    posMode === 'meal_program'
                      ? 'bg-white dark:bg-gray-700 text-amber-600 dark:text-amber-400 shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                  }`}
                >
                  🍱 Meal Program
                </button>
              </div>
              {scaleEnabled && (
                <button
                  onClick={() => setScaleVisible(v => !v)}
                  title={scaleVisible ? 'Hide scale' : 'Show scale'}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-medium transition-colors ${
                    scaleVisible
                      ? 'border-green-500 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300'
                      : 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:border-gray-400'
                  }`}
                >
                  ⚖️ Scale
                </button>
              )}
              </div>
              </CollapsibleSection>
            )}

            {/* Scale panel */}
            {scaleVisible && (
              <div className="bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-lg">⚖️</span>
                    <span className="font-medium text-sm">Scale</span>
                    <span className={`inline-block w-2 h-2 rounded-full ${isScaleConnected ? 'bg-green-500' : 'bg-red-500'}`}></span>
                    <span className="text-xs text-gray-500">{isScaleConnected ? 'Connected' : 'Disconnected'}</span>
                  </div>
                  <div className="text-2xl font-mono font-bold min-w-[80px] text-right">
                    {scaleWeight ? scaleWeight.weight.toFixed(3) : '0.000'} kg
                  </div>
                </div>
                <div className="mt-2">
                  <button
                    onClick={tareScale}
                    className="px-3 py-2 bg-gray-600 text-white rounded text-sm"
                  >
                    Tare
                  </button>
                </div>
                {/* Sell-by-weight product cards */}
                {(() => {
                  const canSeeFinancials = isAdmin || hasPermission('canAccessFinancialData')
                  const canSeeSoldCount = canSeeFinancials || hasPermission('canViewPOSSoldCount')
                  const weightItems = menuItems
                    .filter((item: any) => item.isSoldByWeight && item.pricePerKg)
                    .slice()
                    .sort((a: any, b: any) => {
                      const aSoldToday = (a.soldToday || 0) > 0
                      const bSoldToday = (b.soldToday || 0) > 0
                      if (aSoldToday !== bSoldToday) return aSoldToday ? -1 : 1
                      if (aSoldToday && bSoldToday) {
                        const aTime = a.firstSoldTodayAt ? new Date(a.firstSoldTodayAt).getTime() : Infinity
                        const bTime = b.firstSoldTodayAt ? new Date(b.firstSoldTodayAt).getTime() : Infinity
                        return aTime - bTime
                      }
                      return (a.name || '').localeCompare(b.name || '')
                    })
                  return (
                    <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-600">
                      <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Tap to Weigh & Sell</div>
                      {weightItems.length === 0 ? (
                        <p className="text-xs text-gray-400 dark:text-gray-500 italic">No sell-by-weight products found.</p>
                      ) : (
                        <div className="grid grid-cols-2 gap-2">
                          {weightItems.map((item: any) => {
                            const soldToday = item.soldToday || 0
                            const soldYesterday = item.soldYesterday || 0
                            let barFill = 0
                            let barColorClass = 'bg-red-500'
                            let barTextColorClass = 'text-red-500 dark:text-red-400'
                            let barLabel = 'Low'
                            const showBar = canSeeSoldCount && soldToday > 0
                            if (showBar) {
                              if (soldYesterday > 0) {
                                const ratio = soldToday / soldYesterday
                                barFill = Math.min(100, ratio * 100)
                                if (ratio >= 1.0) { barColorClass = 'bg-green-500'; barTextColorClass = 'text-green-500 dark:text-green-400'; barLabel = 'Good' }
                                else if (ratio >= 0.5) { barColorClass = 'bg-amber-400'; barTextColorClass = 'text-amber-500 dark:text-amber-400'; barLabel = 'Fair' }
                              } else {
                                barFill = 60; barColorClass = 'bg-green-500'; barTextColorClass = 'text-green-500 dark:text-green-400'; barLabel = 'New'
                              }
                            }
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => addToCart(item)}
                                className="flex flex-col p-3 rounded-lg bg-white dark:bg-gray-700 border-2 border-blue-200 dark:border-blue-700 hover:border-blue-400 dark:hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors text-left w-full"
                              >
                                <div className="flex items-start justify-between w-full gap-1">
                                  <div className="flex items-center gap-1 min-w-0">
                                    {item.categoryEmoji && <span className="text-base flex-shrink-0">{item.categoryEmoji}</span>}
                                    <span className="text-xs font-semibold text-gray-800 dark:text-gray-100 leading-tight line-clamp-2">{item.name}</span>
                                  </div>
                                  <span className="text-base flex-shrink-0">⚖️</span>
                                </div>
                                {/* Price + sold count row */}
                                <div className="flex items-end justify-between w-full mt-1">
                                  <span className="text-xs font-bold text-blue-600 dark:text-blue-400 font-mono">${Number(item.pricePerKg).toFixed(2)}<span className="font-normal opacity-70">/kg</span></span>
                                  {canSeeSoldCount && soldToday > 0 && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium text-green-700 dark:text-green-400 bg-green-100 dark:bg-green-900/50 whitespace-nowrap">
                                      <span className="text-yellow-500 font-bold">{soldToday}</span> sold
                                    </span>
                                  )}
                                </div>
                                {/* Revenue — financial users only */}
                                {canSeeFinancials && soldToday > 0 && (
                                  <span className={`text-sm font-black leading-none mt-0.5 ${barTextColorClass}`}>
                                    ${(item.revenueToday ?? 0).toFixed(2)}
                                  </span>
                                )}
                                {/* Performance bar */}
                                {showBar && (
                                  <div className="mt-1.5 flex items-center gap-1.5 w-full">
                                    <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${barColorClass}`} />
                                    <div className="flex-1 h-1.5 bg-gray-300 dark:bg-gray-600 rounded-full overflow-hidden">
                                      <div className={`h-full transition-all duration-500 ${barColorClass} opacity-70`} style={{ width: `${barFill}%` }} />
                                    </div>
                                    <span className={`text-[10px] font-semibold flex-shrink-0 ${barTextColorClass}`}>{barLabel}</span>
                                  </div>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      )}
                      <a
                        href={`/restaurant/settings/pos?businessId=${currentBusinessId}`}
                        className="mt-2 inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        ⚙️ Configure pricing rules →
                      </a>
                    </div>
                  )
                })()}

                {/* AYLI Combo section */}
                {aylicCombos.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-600">
                    <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">🥗 As-You-Like-It Combos</div>
                    <div className="grid grid-cols-2 gap-2">
                      {aylicCombos.map((combo: any) => {
                        const sizes = [...(combo.sizes ?? [])].sort((a: any, b: any) =>
                          ['small', 'medium', 'large'].indexOf(a.sizeName) - ['small', 'medium', 'large'].indexOf(b.sizeName)
                        )
                        return (
                          <button
                            key={combo.id}
                            type="button"
                            disabled={!!aylicSession}
                            onClick={() => setAylicSession(combo)}
                            className="flex flex-col p-3 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border-2 border-emerald-200 dark:border-emerald-700 hover:border-emerald-400 dark:hover:border-emerald-500 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors text-left w-full disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <div className="flex items-start justify-between w-full gap-1 mb-1">
                              <span className="text-xs font-semibold text-gray-800 dark:text-gray-100 leading-tight line-clamp-2">{combo.name}</span>
                              <span className="text-base flex-shrink-0">⚖️</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {sizes.map((s: any) => {
                                const sizeColor =
                                  s.sizeName === 'small'  ? 'text-emerald-600 dark:text-emerald-400' :
                                  s.sizeName === 'medium' ? 'text-sky-600 dark:text-sky-400' :
                                                            'text-amber-600 dark:text-amber-400'
                                return (
                                  <span key={s.sizeName} className={`text-[10px] font-semibold ${sizeColor}`}>
                                    {s.sizeName[0].toUpperCase()} ${Number(s.basePrice).toFixed(2)}
                                  </span>
                                )
                              })}
                            </div>
                            <div className="text-[10px] text-gray-400 dark:text-gray-500 mt-0.5">
                              up to {combo.maxWeightKg} kg · {combo.maxItems} items
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Daily Sales Summary Widget - Only for users with financial access; hidden when scale panel is open */}
            {dailySales && !scaleVisible && (isAdmin || hasPermission('canAccessFinancialData') || hasPermission('canViewWifiReports')) && (
              <div className="card bg-gradient-to-r from-blue-50 to-green-50 dark:from-blue-900/20 dark:to-green-900/20 rounded-lg shadow overflow-hidden">
                {/* Clickable header — always visible */}
                <button
                  className="w-full flex items-center justify-between px-4 py-3 hover:bg-blue-50/50 dark:hover:bg-blue-900/10 transition-colors"
                  onClick={() => setShowDailySales(v => !v)}
                >
                  <h2 className="text-base font-bold text-primary flex items-center gap-2">
                    📈 Today&apos;s Sales
                    <span className="text-xs font-normal text-gray-500 dark:text-gray-400">
                      ({formatDate(dailySales.businessDay.start)} - {formatDate(dailySales.businessDay.end)})
                    </span>
                  </h2>
                  <div className="flex items-center gap-3">
                    <span className="text-base font-bold text-green-600 dark:text-green-400">
                      ${dailySales.summary.totalSales.toFixed(2)}
                    </span>
                    <SalesPerfBadge sales={dailySales.summary.totalSales} thresholds={perfThresholds} />
                    <span className="text-gray-400 dark:text-gray-500 text-sm">{showDailySales ? '▲' : '▼'}</span>
                  </div>
                </button>

                {showDailySales && <div className="px-4 pb-4">

                {/* Summary Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-white dark:bg-gray-800 p-3 rounded-lg shadow-sm">
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Total Sales</div>
                    <div className="text-xl font-bold text-green-600 dark:text-green-400">
                      ${dailySales.summary.totalSales.toFixed(2)}
                    </div>
                    {yesterdaySales && (() => {
                      const yVal = yesterdaySales.summary?.totalSales ?? 0
                      const diff = dailySales.summary.totalSales - yVal
                      const pct = yVal > 0 ? (diff / yVal) * 100 : null
                      return (
                        <div className="text-xs mt-0.5 flex items-center justify-between gap-1">
                          <span className={diff >= 0 ? 'text-green-500' : 'text-red-500'}>
                            {diff >= 0 ? '↑' : '↓'} vs yesterday ${yVal.toFixed(2)}
                            {pct !== null && ` (${Math.abs(pct).toFixed(0)}%)`}
                          </span>
                          <SalesPerfBadge sales={yVal} size="sm" thresholds={perfThresholds} />
                        </div>
                      )
                    })()}
                    {dayBeforeYesterdaySales && (() => {
                      const dbVal = dayBeforeYesterdaySales.summary?.totalSales ?? 0
                      const diff = dailySales.summary.totalSales - dbVal
                      const pct = dbVal > 0 ? (diff / dbVal) * 100 : null
                      return (
                        <div className="text-xs mt-0.5 flex items-center justify-between gap-1">
                          <span className={diff >= 0 ? 'text-green-500' : 'text-red-500'}>
                            {diff >= 0 ? '↑' : '↓'} vs 2 days ago ${dbVal.toFixed(2)}
                            {pct !== null && ` (${Math.abs(pct).toFixed(0)}%)`}
                          </span>
                          <SalesPerfBadge sales={dbVal} size="sm" thresholds={perfThresholds} />
                        </div>
                      )
                    })()}
                  </div>
                  <div className="bg-white dark:bg-gray-800 p-3 rounded-lg shadow-sm">
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Orders</div>
                    <div className="text-xl font-bold text-blue-600 dark:text-blue-400">
                      {dailySales.summary.totalOrders}
                    </div>
                    {yesterdaySales && (() => {
                      const yOrders = yesterdaySales.summary?.totalOrders ?? 0
                      const diff = dailySales.summary.totalOrders - yOrders
                      return (
                        <div className={`text-xs mt-0.5 ${diff >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                          {diff >= 0 ? '↑' : '↓'} {Math.abs(diff)} vs yesterday ({yOrders})
                        </div>
                      )
                    })()}
                    {dayBeforeYesterdaySales && (() => {
                      const dbOrders = dayBeforeYesterdaySales.summary?.totalOrders ?? 0
                      const diff = dailySales.summary.totalOrders - dbOrders
                      return (
                        <div className={`text-xs mt-0.5 ${diff >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                          {diff >= 0 ? '↑' : '↓'} {Math.abs(diff)} vs 2 days ago ({dbOrders})
                        </div>
                      )
                    })()}
                  </div>
                  <div className="bg-white dark:bg-gray-800 p-3 rounded-lg shadow-sm">
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Avg Order</div>
                    <div className="text-xl font-bold text-purple-600 dark:text-purple-400">
                      ${dailySales.summary.averageOrderValue.toFixed(2)}
                    </div>
                    {recentTransactions.length > 0 && (() => {
                      const last = recentTransactions[0]
                      const items = (last?.business_order_items || []).filter((item: any) => {
                        const name = item?.product_variants?.business_products?.name || item?.attributes?.productName || item?.notes
                        return !!name
                      })
                      const visibleItems = lastOrderExpanded ? items : items.slice(0, 2)
                      const hasMore = items.length > 2
                      return (
                        <div className="mt-1.5 border-t border-gray-100 dark:border-gray-700 pt-1.5">
                          <div className="flex items-center justify-between mb-0.5">
                            <div className="text-[10px] text-gray-400 dark:text-gray-500">Last Order Total</div>
                            <div className="text-xs font-bold text-blue-600 dark:text-blue-400">${Number(last?.totalAmount || 0).toFixed(2)}</div>
                          </div>
                          <div className="space-y-0.5">
                            {visibleItems.map((item: any, i: number) => {
                              const name = item?.product_variants?.business_products?.name || item?.attributes?.productName || item?.notes
                              const isComboItem = !!(item?.attributes?.isCombo)
                              return (
                                <div key={i} className="text-[10px] text-gray-500 dark:text-gray-400 truncate flex items-center gap-1">
                                  {isComboItem && <span className="text-[8px] font-bold bg-purple-600 text-white px-0.5 rounded leading-none flex-shrink-0">✦</span>}
                                  {item.quantity}× {name}
                                </div>
                              )
                            })}
                          </div>
                          {hasMore && (
                            <button
                              type="button"
                              onClick={() => setLastOrderExpanded(prev => !prev)}
                              className="text-[10px] text-blue-400 dark:text-blue-500 hover:text-blue-600 dark:hover:text-blue-300 mt-0.5"
                            >
                              {lastOrderExpanded ? '▲ less' : `▼ +${items.length - 2} more`}
                            </button>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                  <div className="bg-white dark:bg-gray-800 p-3 rounded-lg shadow-sm">
                    <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Receipts</div>
                    <div className="text-xl font-bold text-orange-600 dark:text-orange-400">
                      {dailySales.summary.receiptsIssued}
                    </div>
                  </div>
                </div>

                {/* Cash / EcoCash breakdown */}
                {(dailySales.paymentMethods?.CASH || dailySales.paymentMethods?.ECOCASH) && (
                  <div className="flex gap-2 mt-2">
                    {dailySales.paymentMethods?.CASH && (
                      <div className="flex-1 bg-white dark:bg-gray-800 px-3 py-2 rounded-lg shadow-sm flex items-center justify-between">
                        <span className="text-xs text-gray-500 dark:text-gray-400">💵 Cash</span>
                        <div className="text-right">
                          <span className="text-sm font-bold text-green-600 dark:text-green-400">${Number(dailySales.paymentMethods.CASH.total).toFixed(2)}</span>
                          <span className="text-xs text-gray-400 ml-1">({dailySales.paymentMethods.CASH.count} orders)</span>
                        </div>
                      </div>
                    )}
                    {dailySales.paymentMethods?.ECOCASH && (
                      <div className="flex-1 bg-white dark:bg-gray-800 px-3 py-2 rounded-lg shadow-sm flex items-center justify-between">
                        <span className="text-xs text-gray-500 dark:text-gray-400">📱 EcoCash</span>
                        <div className="text-right">
                          <span className="text-sm font-bold text-green-600 dark:text-green-400">${Number(dailySales.paymentMethods.ECOCASH.total).toFixed(2)}</span>
                          <span className="text-xs text-gray-400 ml-1">({dailySales.paymentMethods.ECOCASH.count} orders)</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Meal Program Mini-Bar — always visible when there are transactions today */}
                {dailySales.expenseAccountSales?.count > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowMealProgramDetails(true)}
                    className="mt-3 w-full flex items-center justify-between px-3 py-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
                  >
                    <span className="text-sm font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                      🍱 Meal Program
                      <span className="text-xs bg-amber-200 dark:bg-amber-800 text-amber-800 dark:text-amber-200 px-1.5 py-0.5 rounded-full font-semibold">
                        {dailySales.expenseAccountSales.count}
                      </span>
                    </span>
                    <div className="flex items-center gap-3 text-xs">
                      <span className="text-green-600 dark:text-green-400">Sub ${dailySales.expenseAccountSales.subsidyTotal.toFixed(2)}</span>
                      <span className="text-blue-600 dark:text-blue-400">Cash ${dailySales.expenseAccountSales.cashTotal.toFixed(2)}</span>
                      <span className="font-semibold text-gray-900 dark:text-gray-100">= ${dailySales.expenseAccountSales.total.toFixed(2)}</span>
                      <svg className="w-3.5 h-3.5 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </div>
                  </button>
                )}

                {/* Recent Transactions Toggle */}
                <div className="mt-3">
                  <button
                    onClick={() => {
                      const next = !showRecentTransactions
                      setShowRecentTransactions(next)
                      if (next && recentTransactions.length === 0) loadRecentTransactions()
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 bg-white dark:bg-gray-800 rounded-lg shadow-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                  >
                    <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Last 5 Transactions</span>
                    <div className="flex items-center gap-2">
                      {recentTransactions.length > 0 && (
                        <span className="text-sm font-bold text-green-600 dark:text-green-400">
                          ${recentTransactions.reduce((sum, o) => sum + Number(o.totalAmount || 0), 0).toFixed(2)}
                        </span>
                      )}
                      <span className={`text-xs text-gray-400 transition-transform ${showRecentTransactions ? 'rotate-180' : ''}`}>
                        &#9660;
                      </span>
                    </div>
                  </button>

                  {showRecentTransactions && (
                    <div className="mt-1 bg-white dark:bg-gray-800 rounded-lg shadow-sm overflow-hidden">
                      {loadingRecent ? (
                        <div className="flex justify-center py-4">
                          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-600"></div>
                        </div>
                      ) : recentTransactions.length === 0 ? (
                        <div className="text-center py-4 text-sm text-gray-400">No transactions yet</div>
                      ) : (
                        <div className="divide-y divide-gray-100 dark:divide-gray-700">
                          {recentTransactions.map((order: any) => {
                            const isExpanded = expandedOrderId === order.id
                            const items = order.business_order_items || []
                            return (
                              <div key={order.id}>
                                <div
                                  onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                                  className="w-full px-3 py-2.5 flex items-center gap-3 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors cursor-pointer"
                                >
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className={`flex-shrink-0 text-xs text-gray-400 transition-transform ${isExpanded ? 'rotate-90' : ''}`}>&#9654;</span>
                                      <span className="flex-shrink-0 text-sm font-medium text-gray-900 dark:text-white">#{order.orderNumber}</span>
                                      <span className={`flex-shrink-0 px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                                        order.status === 'COMPLETED'
                                          ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                                          : order.status === 'REFUNDED'
                                            ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                                            : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'
                                      }`}>{order.status}</span>
                                      {isExpanded && items.length > 0 && (
                                        <button
                                          onClick={(e) => { e.stopPropagation(); handleReorder(items) }}
                                          className="flex-shrink-0 px-2 py-0.5 text-[10px] font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                                        >
                                          + Re-order
                                        </button>
                                      )}
                                      {!isExpanded && items.length > 0 && (() => {
                                        const fi = items[0]
                                        const fn = fi?.product_variants?.business_products?.name || fi?.attributes?.productName || fi?.notes
                                        return fn ? (
                                          <span className="text-xs text-gray-400 dark:text-gray-500 truncate">· {fi.quantity}× {fn}</span>
                                        ) : null
                                      })()}
                                    </div>
                                    <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 pl-5">
                                      {new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                      {order.paymentMethod && <span className="ml-2">{order.paymentMethod}</span>}
                                      {items.length > 0 && (() => {
                                        const totalQty = items.reduce((sum: number, it: any) => sum + (Number(it.quantity) || 1), 0)
                                        return <span className="ml-2">{totalQty} item{totalQty !== 1 ? 's' : ''}</span>
                                      })()}
                                    </div>
                                  </div>
                                  <div className="text-sm font-bold text-green-600 dark:text-green-400 whitespace-nowrap">
                                    ${Number(order.totalAmount || 0).toFixed(2)}
                                  </div>
                                </div>

                                {isExpanded && items.length > 0 && (
                                  <div className="px-3 pb-3 pl-8">
                                    <div className="bg-gray-50 dark:bg-gray-700/40 rounded-lg p-2 space-y-1">
                                      {items.map((item: any, idx: number) => {
                                        const name = item.product_variants?.business_products?.name
                                          || item.attributes?.productName
                                          || item.notes
                                          || 'Item'
                                        return (
                                          <div key={item.id || idx} className="flex items-center justify-between text-xs">
                                            <div className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                                              <span className="text-gray-400">{item.quantity}x</span>
                                              <span>{name}</span>
                                            </div>
                                            <span className="font-medium text-gray-900 dark:text-white">
                                              ${Number(item.totalPrice || item.unitPrice * item.quantity || 0).toFixed(2)}
                                            </span>
                                          </div>
                                        )
                                      })}
                                      {(Number(order.discountAmount) > 0 || Number(order.taxAmount) > 0) && (
                                        <div className="border-t border-gray-200 dark:border-gray-600 pt-1 mt-1 space-y-0.5">
                                          {Number(order.discountAmount) > 0 && (
                                            <div className="flex justify-between text-xs text-red-500">
                                              <span>Discount</span>
                                              <span>-${Number(order.discountAmount).toFixed(2)}</span>
                                            </div>
                                          )}
                                          {Number(order.taxAmount) > 0 && (
                                            <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
                                              <span>Tax</span>
                                              <span>${Number(order.taxAmount).toFixed(2)}</span>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                      <div className="border-t border-gray-200 dark:border-gray-600 pt-1 mt-1 flex justify-between text-xs font-bold text-gray-900 dark:text-white">
                                        <span>Total</span>
                                        <span>${Number(order.totalAmount || 0).toFixed(2)}</span>
                                      </div>
                                      <div className="pt-2">
                                        <button
                                          onClick={(e) => { e.stopPropagation(); handleReorder(items) }}
                                          className="w-full py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                                        >
                                          + Re-order
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Detailed Breakdown (Collapsible) */}
                {showDailySales && (
                  <div className="mt-4 space-y-3">
                    {/* Payment Methods */}
                    <div className="bg-white dark:bg-gray-800 p-3 rounded-lg">
                      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Payment Methods</h3>
                      <div className="grid grid-cols-3 gap-2">
                        {Object.entries(dailySales.paymentMethods).map(([method, data]: [string, any]) => (
                          <div key={method} className="text-center p-2 bg-gray-50 dark:bg-gray-700 rounded">
                            <div className="text-xs text-gray-500 dark:text-gray-400">{method}</div>
                            <div className="text-sm font-bold text-primary">${data.total.toFixed(2)}</div>
                            <div className="text-xs text-gray-400">({data.count} orders)</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Expense Account (Meal Program) Breakdown */}
                    {dailySales.expenseAccountSales && dailySales.expenseAccountSales.count > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowMealProgramDetails(true)}
                        className="w-full text-left bg-amber-50 dark:bg-amber-900/20 p-3 rounded-lg border border-amber-200 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <h3 className="text-sm font-semibold text-amber-700 dark:text-amber-400">🍱 Meal Program</h3>
                          <span className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1">
                            View details
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                            </svg>
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-sm">
                          <div className="text-center p-2 bg-white dark:bg-gray-800 rounded">
                            <div className="text-xs text-gray-500 dark:text-gray-400">Transactions</div>
                            <div className="font-bold text-primary">{dailySales.expenseAccountSales.count}</div>
                          </div>
                          <div className="text-center p-2 bg-white dark:bg-gray-800 rounded">
                            <div className="text-xs text-gray-500 dark:text-gray-400">Subsidy</div>
                            <div className="font-bold text-green-600 dark:text-green-400">${dailySales.expenseAccountSales.subsidyTotal.toFixed(2)}</div>
                          </div>
                          <div className="text-center p-2 bg-white dark:bg-gray-800 rounded">
                            <div className="text-xs text-gray-500 dark:text-gray-400">Cash</div>
                            <div className="font-bold text-blue-600 dark:text-blue-400">${dailySales.expenseAccountSales.cashTotal.toFixed(2)}</div>
                          </div>
                        </div>
                        <div className="flex justify-between text-xs text-gray-600 dark:text-gray-400 mt-2 pt-2 border-t border-amber-200 dark:border-amber-700">
                          <span>Total meal program revenue:</span>
                          <span className="font-semibold text-primary">${dailySales.expenseAccountSales.total.toFixed(2)}</span>
                        </div>
                      </button>
                    )}

                    {/* Top Items */}
                    {dailySales.topItems && dailySales.topItems.length > 0 && (
                      <div className="bg-white dark:bg-gray-800 p-3 rounded-lg">
                        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">Top Items</h3>
                        <div className="space-y-1">
                          {dailySales.topItems.slice(0, 5).map((item: any) => {
                            const unitPrice = item.quantity > 0 ? item.totalSales / item.quantity : 0
                            return (
                              <div key={item.name} className="flex justify-between items-center text-sm">
                                <span className="text-gray-700 dark:text-gray-300">{item.name}</span>
                                <div className="text-right">
                                  <span className="font-semibold text-primary">${unitPrice.toFixed(2)}</span>
                                  <span className="text-xs text-gray-500 dark:text-gray-400 ml-1">×{item.quantity}</span>
                                  <span className="text-xs text-gray-400 dark:text-gray-500 ml-1.5">=&nbsp;${item.totalSales.toFixed(2)}</span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  {/* Close Books Button */}
                  {(isAdmin || hasPermission('canCloseBooks')) && currentBusinessId && (
                    <div className="pt-2">
                      <CloseBooksBanner
                        businessId={currentBusinessId}
                        date={dailySales.businessDay.date}
                        managerName={sessionUser?.name || sessionUser?.email || 'Manager'}
                      />
                    </div>
                  )}
                  </div>
                )}
                </div>}
              </div>
            )}

            {/* Today's Expenses Widget — same permission gate as daily sales */}
            {currentBusinessId && (isAdmin || hasPermission('canAccessFinancialData') || hasPermission('canViewWifiReports')) && (
              <TodayExpensesWidget
                businessId={currentBusinessId}
                refreshKey={financialRefreshKey}
              />
            )}

            {/* POS Performance Indicator — minimal badge for POS-role users */}
            {dailySales && !isAdmin && !hasPermission('canAccessFinancialData') && !hasPermission('canViewWifiReports') && (
              <div className="flex items-center justify-between px-3 py-2 bg-white dark:bg-gray-800 rounded-lg shadow-sm">
                <span className="text-xs text-gray-500 dark:text-gray-400">Today's Performance</span>
                <SalesPerfBadge sales={dailySales.summary.totalSales} thresholds={perfThresholds} />
              </div>
            )}

            {/* POS User Widget — Last order banner + collapsible recent orders */}
            {recentTransactions.length > 0 && !isAdmin && !hasPermission('canAccessFinancialData') && !hasPermission('canViewWifiReports') && (() => {
              const lastOrder = recentTransactions[0]
              const lastItems = lastOrder?.business_order_items || []
              return (
                <>
                  {/* ── Always-visible Last Order banner ── */}
                  <div className="card bg-white dark:bg-gray-800 rounded-lg shadow overflow-hidden">
                    {/* Header */}
                    <div className={`px-4 py-3 flex items-center justify-between ${
                      lastOrder.status === 'COMPLETED'
                        ? 'bg-green-50 dark:bg-green-900/20 border-b border-green-200 dark:border-green-700'
                        : lastOrder.status === 'REFUNDED'
                          ? 'bg-red-50 dark:bg-red-900/20 border-b border-red-200 dark:border-red-700'
                          : 'bg-yellow-50 dark:bg-yellow-900/20 border-b border-yellow-200 dark:border-yellow-700'
                    }`}>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100">Last Order</span>
                        <span className="text-sm text-gray-500 dark:text-gray-400">#{lastOrder.orderNumber}</span>
                        <span className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                          lastOrder.status === 'COMPLETED'
                            ? 'bg-green-200 text-green-800 dark:bg-green-800 dark:text-green-200'
                            : lastOrder.status === 'REFUNDED'
                              ? 'bg-red-200 text-red-800 dark:bg-red-800 dark:text-red-200'
                              : 'bg-yellow-200 text-yellow-800 dark:bg-yellow-800 dark:text-yellow-200'
                        }`}>{lastOrder.status}</span>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          {new Date(lastOrder.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {lastOrder.paymentMethod && <span className="ml-2">{lastOrder.paymentMethod}</span>}
                        </p>
                      </div>
                    </div>

                    {/* Items */}
                    <div className="px-4 py-3 space-y-1.5">
                      {lastItems.length === 0 ? (
                        <p className="text-xs text-gray-400 text-center py-2">No item details</p>
                      ) : lastItems.map((item: any, idx: number) => {
                        const name = item.product_variants?.business_products?.name
                          || item.attributes?.productName
                          || item.notes
                          || 'Item'
                        const isComboItem = !!(item?.attributes?.isCombo)
                        return (
                          <div key={item.id || idx} className="flex items-center justify-between text-sm">
                            <div className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                              <span className="text-xs text-gray-400 w-5 text-right">{item.quantity}×</span>
                              {isComboItem && <span className="text-[9px] font-bold bg-purple-600 text-white px-1 py-0.5 rounded leading-none">✦</span>}
                              <span>{name}</span>
                            </div>
                            <span className="font-medium text-gray-900 dark:text-white">
                              ${Number(item.totalPrice || 0).toFixed(2)}
                            </span>
                          </div>
                        )
                      })}

                      {(Number(lastOrder.discountAmount) > 0 || Number(lastOrder.taxAmount) > 0) && (
                        <div className="border-t border-gray-100 dark:border-gray-700 pt-1 mt-1 space-y-1">
                          {Number(lastOrder.discountAmount) > 0 && (
                            <div className="flex justify-between text-xs text-red-500">
                              <span>Discount</span>
                              <span>-${Number(lastOrder.discountAmount).toFixed(2)}</span>
                            </div>
                          )}
                          {Number(lastOrder.taxAmount) > 0 && (
                            <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
                              <span>Tax</span>
                              <span>${Number(lastOrder.taxAmount).toFixed(2)}</span>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="border-t border-gray-200 dark:border-gray-600 pt-2 mt-1 flex justify-between text-sm font-bold text-gray-900 dark:text-white">
                        <span>Total</span>
                        <span>${Number(lastOrder.totalAmount || 0).toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  {/* ── Collapsible Recent Orders (last 5) ── */}
                  <div className="card bg-white dark:bg-gray-800 rounded-lg shadow overflow-hidden">
                    <button
                      onClick={() => setShowRecentTransactions(v => !v)}
                      className="w-full px-4 py-3 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                    >
                      <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">📋 Recent Orders</span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-gray-500 dark:text-gray-400">{recentTransactions.length} orders</span>
                        <span className={`text-xs text-gray-400 transition-transform duration-200 ${showRecentTransactions ? 'rotate-180' : ''}`}>▼</span>
                      </div>
                    </button>

                    {showRecentTransactions && (
                      <div className="divide-y divide-gray-100 dark:divide-gray-700 border-t border-gray-100 dark:border-gray-700">
                        {recentTransactions.map((order: any, index: number) => {
                          const isExpanded = expandedOrderId === order.id
                          const items = order.business_order_items || []
                          return (
                            <div key={order.id}>
                              <button
                                onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                                className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-left"
                              >
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className={`flex-shrink-0 text-xs text-gray-400 transition-transform ${isExpanded ? 'rotate-90' : ''}`}>&#9654;</span>
                                    <span className="flex-shrink-0 text-sm font-medium text-gray-900 dark:text-white">#{order.orderNumber}</span>
                                    <span className={`flex-shrink-0 px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                                      order.status === 'COMPLETED'
                                        ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                                        : order.status === 'REFUNDED'
                                          ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                                          : 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'
                                    }`}>{order.status}</span>
                                    {index === 0 && <span className="flex-shrink-0 text-[10px] bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 px-1.5 py-0.5 rounded font-medium">latest</span>}
                                    {!isExpanded && items.length > 0 && (() => {
                                      const fi = items[0]
                                      const fn = fi?.product_variants?.business_products?.name || fi?.attributes?.productName || fi?.notes
                                      return fn ? (
                                        <span className="text-xs text-gray-400 dark:text-gray-500 truncate">· {fi.quantity}× {fn}</span>
                                      ) : null
                                    })()}
                                  </div>
                                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 pl-5">
                                    {new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    {order.paymentMethod && <span className="ml-2">{order.paymentMethod}</span>}
                                    {items.length > 0 && <span className="ml-2">{items.length} item{items.length > 1 ? 's' : ''}</span>}
                                  </div>
                                </div>
                                <div className="text-sm font-bold text-green-600 dark:text-green-400 whitespace-nowrap">
                                  ${Number(order.totalAmount || 0).toFixed(2)}
                                </div>
                              </button>

                              {isExpanded && items.length > 0 && (
                                <div className="px-4 pb-3 pl-9">
                                  <div className="bg-gray-50 dark:bg-gray-700/40 rounded-lg p-2 space-y-1">
                                    {items.map((item: any, idx: number) => {
                                      const name = item.product_variants?.business_products?.name
                                        || item.attributes?.productName
                                        || item.notes
                                        || 'Item'
                                      return (
                                        <div key={item.id || idx} className="flex items-center justify-between text-xs">
                                          <div className="flex items-center gap-2 text-gray-700 dark:text-gray-300">
                                            <span className="text-gray-400">{item.quantity}×</span>
                                            <span>{name}</span>
                                          </div>
                                          <span className="font-medium text-gray-900 dark:text-white">
                                            ${Number(item.totalPrice || 0).toFixed(2)}
                                          </span>
                                        </div>
                                      )
                                    })}
                                    <div className="border-t border-gray-200 dark:border-gray-600 pt-1 mt-1 flex justify-between text-xs font-bold text-gray-900 dark:text-white">
                                      <span>Total</span>
                                      <span>${Number(order.totalAmount || 0).toFixed(2)}</span>
                                    </div>
                                    {/* E1 — EcoCash payment details in expanded order history */}
                                    {order.attributes?.ecocashTransactionCode && (
                                      <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
                                        <span>EcoCash Ref:</span>
                                        <span className="font-mono">{order.attributes.ecocashTransactionCode}</span>
                                      </div>
                                    )}
                                    {Number(order.attributes?.ecocashBase) > 0 && (
                                      <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
                                        <span>EcoCash charged:</span>
                                        <span>${Number(order.attributes.ecocashBase).toFixed(2)}</span>
                                      </div>
                                    )}
                                    {Number(order.attributes?.ecocashFeeAmount) > 0 && (
                                      <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
                                        <span>EcoCash Fee:</span>
                                        <span>${Number(order.attributes.ecocashFeeAmount).toFixed(2)}</span>
                                      </div>
                                    )}
                                    <div className="pt-2">
                                      <button
                                        onClick={() => handleReorder(items)}
                                        className="w-full py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                                      >
                                        + Re-order
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </>
              )
            })()}

            {/* Manual Entry Mode */}
            {posMode === 'manual' && currentBusinessId && (
              <ManualEntryTab
                businessId={currentBusinessId}
                businessType="restaurant"
                menuItems={menuItems}
                categories={categories}
                getCategoryLabel={getCategoryLabel}
                getCategoryFilter={getCategoryFilter}
                onAddItem={addToManualCart}
                manualCartItems={manualCart}
              />
            )}

            {/* Live POS Mode */}
            {posMode === 'live' && (<>
            <div ref={menuSectionRef} className="sticky top-14 sm:top-16 z-10 bg-white dark:bg-gray-900 pb-2">
            <div className="flex items-center gap-2 mb-2">
              <div className="relative flex-1">
                <input
                  ref={searchInputRef}
                  type="text"
                  placeholder="Search products..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-8 pr-8 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-primary dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-sm">
                  🔍
                </span>
                {searchTerm && (
                  <button
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm"
                  >
                    ✕
                  </button>
                )}
              </div>
              <BarcodeScanner
                onProductScanned={handleProductScanned}
                onNotFound={(barcode) => setQuickStockBarcode(barcode)}
                onProductNeedsActivation={(product, barcode, variantId) => {
                  setQuickStockExistingProduct({ id: product.id, name: product.name, variantId })
                  setQuickStockBarcode(barcode)
                }}
                businessId={businessId}
                showScanner={showBarcodeScanner}
                onToggleScanner={() => setShowBarcodeScanner(!showBarcodeScanner)}
              />
              {isAdmin && (
                <button
                  onClick={() => setShowBulkStockPanel(true)}
                  className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-sm font-medium whitespace-nowrap"
                  title="Bulk Stock"
                >
                  📦
                </button>
              )}
              {quickStockBarcode && (
                <AddStockPanel
                  businessId={businessId}
                  prefillBarcode={quickStockBarcode}
                  isPosRoute={true}
                  hideBaleTab={true}
                  disablePrint={true}
                  onClose={() => {
                    setQuickStockBarcode(null)
                    setQuickStockExistingProduct(null)
                  }}
                  onItemAdded={() => {
                    setQuickStockBarcode(null)
                    setQuickStockExistingProduct(null)
                  }}
                />
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 mb-0">
              {(categoriesOpen ? categories : [selectedCategory]).map(category => (
                <button
                  key={category}
                  onClick={() => { setSelectedCategory(category); setSearchTerm(''); setCategoriesOpen(false) }}
                  className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    selectedCategory === category
                      ? 'bg-blue-600 text-white'
                      : 'card text-primary dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-700'
                  }`}
                >
                  {getCategoryLabel(category)}
                </button>
              ))}
              <button
                onClick={() => setCategoriesOpen(v => !v)}
                className="px-3 py-2 rounded-lg text-sm font-medium border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-blue-400 hover:text-blue-500 transition-colors"
                aria-expanded={categoriesOpen}
              >
                {categoriesOpen ? '▴ Fewer' : `▾ Categories (${categories.length - 1})`}
              </button>
              {/* POS Quick-Edit Mode (MBM-290) — moved here (MBM-291 follow-up) to
                  fill the empty cells the category grid leaves after "R710 WiFi"
                  on the last row, instead of crowding the header action bar. */}
              {canQuickEditPOS && (
                <QuickEditModeButtons
                  activeMode={quickEditMode}
                  onToggleImage={toggleImageMode}
                  onTogglePrice={togglePriceMode}
                />
              )}
            </div>
            </div>{/* end sticky search+categories */}

            {/* WiFi Flier shortcut — visible when a WiFi category tab is active */}
            {(selectedCategory === 'esp32-wifi' || selectedCategory === 'r710-wifi') && (
              <div className="flex items-center justify-end mb-2">
                <button
                  onClick={() => setShowWifiFlierModal(true)}
                  className="flex items-center gap-2 px-3 py-1.5 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700"
                >
                  <span>📶</span>
                  <span>Print Flier</span>
                </button>
              </div>
            )}

            {/* WiFi Flier Modal */}
            {showWifiFlierModal && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
                <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md p-6">
                  <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-4">📶 Print WiFi Advertising Flier</h2>
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Network Name (SSID)
                      </label>
                      <input
                        type="text"
                        value={wifiFlierSsid}
                        onChange={e => setWifiFlierSsid(e.target.value)}
                        placeholder="WiFi network name"
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Tagline <span className="font-normal text-gray-500">(optional)</span>
                      </label>
                      <input
                        type="text"
                        value={wifiFlierTagline}
                        onChange={e => setWifiFlierTagline(e.target.value)}
                        placeholder="e.g. Fast and reliable internet for all"
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                      />
                    </div>
                  </div>
                  <div className="flex gap-3 mt-6">
                    <button
                      onClick={() => setShowWifiFlierModal(false)}
                      className="flex-1 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handlePrintWifiFlier}
                      disabled={wifiFlierPrinting}
                      className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                    >
                      {wifiFlierPrinting ? 'Generating...' : 'Print PDF'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ── Today's Special quick-add banner ── */}
            {todaysSpecial && (
              <div
                onClick={() => {
                  const menuItem = menuItems.find(i => i.id === todaysSpecial.productId)
                  if (menuItem) addToCart(menuItem)
                }}
                className="flex items-center gap-3 mb-3 px-4 py-3 rounded-xl cursor-pointer
                  bg-amber-500/15 border border-amber-500/40 hover:bg-amber-500/25
                  active:scale-[0.99] transition-all select-none"
              >
                {/* Menu number */}
                {todaysSpecial.menuNumber && (
                  <span className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-amber-500 text-white font-black text-sm flex-shrink-0">
                    {todaysSpecial.menuNumber}
                  </span>
                )}

                {/* Photo — shown when the special has one */}
                {todaysSpecial.imageUrl && (
                  <img
                    src={todaysSpecial.imageUrl}
                    alt=""
                    className="w-9 h-9 rounded-lg object-cover flex-shrink-0"
                    onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
                  />
                )}

                {/* Star + label */}
                <span className="text-amber-400 text-lg flex-shrink-0">⭐</span>
                <span className="text-[10px] font-black text-amber-400 uppercase tracking-widest flex-shrink-0 hidden sm:block">
                  Today&apos;s Special
                </span>

                {/* Name */}
                <span className="font-semibold text-sm text-primary flex-1 truncate">
                  {todaysSpecial.productName}
                </span>

                {/* Price */}
                <div className="flex items-baseline gap-2 flex-shrink-0">
                  <span className="font-black text-amber-400 text-base">${todaysSpecial.specialPrice.toFixed(2)}</span>
                  <span className="text-secondary line-through text-xs">${todaysSpecial.basePrice.toFixed(2)}</span>
                </div>

                {/* Add button */}
                <span className="flex-shrink-0 bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold px-3 py-1.5 rounded-lg">
                  + Add
                </span>
              </div>
            )}

            {isNumberSearch ? (
              numberSearchMatch ? (
                <div className="card p-5 rounded-xl border-2 border-blue-400 dark:border-blue-500 bg-blue-50 dark:bg-blue-900/20 flex items-center gap-4">
                  <span className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 font-black text-xl leading-none shadow-md flex-shrink-0">
                    {(numberSearchMatch as any).menuNumber.toUpperCase()}
                  </span>
                  {(numberSearchMatch as any).imageUrl && (
                    <img
                      src={(numberSearchMatch as any).imageUrl}
                      alt=""
                      className="w-16 h-16 rounded-lg object-cover flex-shrink-0"
                      onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-lg text-primary truncate">{numberSearchMatch.name}</div>
                    <div className="font-black text-blue-600 dark:text-blue-400 text-xl">${Number(numberSearchMatch.price).toFixed(2)}</div>
                  </div>
                  <div className="flex-shrink-0 flex items-center gap-2">
                    <button
                      onClick={() => setSearchTerm('')}
                      className="bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold px-4 py-3 rounded-lg text-sm"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => {
                        addToCart(numberSearchMatch)
                        setSearchTerm('')
                      }}
                      className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-5 py-3 rounded-lg text-sm"
                    >
                      + Add to Cart
                    </button>
                  </div>
                </div>
              ) : (
                <div className="text-center py-12 text-secondary">
                  <div className="text-3xl mb-2">🔍</div>
                  <div className="font-medium">No menu item found for №{trimmedSearch.toUpperCase()}</div>
                  <div className="text-xs mt-1">Check the number and try again</div>
                  <button
                    onClick={() => setSearchTerm('')}
                    className="mt-4 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold px-4 py-2 rounded-lg text-sm"
                  >
                    Cancel
                  </button>
                </div>
              )
            ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-2 sm:gap-4">
              {filteredItems.map(item => {
                const hasDiscount = !!(item.originalPrice) && Number(item.originalPrice) > 0 && Number(item.originalPrice) > Number(item.price)
                const isOutOfStock = item.isInventoryTracked === true && (item.stockQuantity ?? 0) === 0
                const isUnavailable = item.isAvailable === false || isOutOfStock
                const cartItem = cart.find(c => c.id === item.id)
                const cartQuantity = cartItem?.quantity || 0
                const canSeeFinancials = isAdmin || hasPermission('canAccessFinancialData')
                const canSeeSoldCount = canSeeFinancials || hasPermission('canViewPOSSoldCount')
                const canSeeStockCount = canSeeFinancials || hasPermission('canViewPOSStockCount')

                // Performance bar metrics — computed once, shared by badge color and bar
                const soldToday = item.soldToday || 0
                const soldYesterday = item.soldYesterday || 0
                let barFill = 0
                let barColorClass = 'bg-red-500'
                let barTextColorClass = 'text-red-500 dark:text-red-400'
                let barLabel = 'Low'
                const showBar = soldToday > 0
                if (showBar) {
                  if (soldYesterday > 0) {
                    // Ratio-based: today vs yesterday for this specific item
                    // ratio=1.0 means matched yesterday → full bar (100%)
                    // ratio>1 is capped at 100%; ratio<1 fills proportionally
                    const ratio = soldToday / soldYesterday
                    barFill = Math.min(100, ratio * 100)
                    if (ratio >= 1.0) {
                      barColorClass = 'bg-green-500'
                      barTextColorClass = 'text-green-500 dark:text-green-400'
                      barLabel = 'Good'
                    } else if (ratio >= 0.5) {
                      barColorClass = 'bg-amber-400'
                      barTextColorClass = 'text-amber-500 dark:text-amber-400'
                      barLabel = 'Fair'
                    }
                    // else: stays Red / "Low" (ratio < 0.5)
                  } else {
                    // No yesterday baseline — any sale today is a new win
                    barFill = 60
                    barColorClass = 'bg-green-500'
                    barTextColorClass = 'text-green-500 dark:text-green-400'
                    barLabel = 'New'
                  }
                }

                const isTodaysSpecialCard = todaysSpecial && item.id === todaysSpecial.productId
                const displayPrice = isTodaysSpecialCard ? todaysSpecial!.specialPrice : item.price

                return (
                  <div
                    key={item.id}
                    onClick={() => !isUnavailable && addToCart(item)}
                    className={`card p-3 sm:p-4 rounded-lg shadow hover:shadow-lg transition-shadow text-left min-h-[80px] touch-manipulation relative ${
                      isUnavailable ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      isTodaysSpecialCard
                        ? 'bg-amber-50 dark:bg-amber-900/20 border-2 border-amber-400 dark:border-amber-500'
                        : (item as any).isAYLICombo
                          ? 'bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-700 hover:border-emerald-400'
                          : 'bg-white dark:bg-gray-800'
                    }`}
                  >
                    {/* Today's Special badge */}
                    {isTodaysSpecialCard && (
                      <div className="absolute top-0 left-0 right-0 bg-amber-400 dark:bg-amber-500 text-white text-xs font-bold text-center py-0.5 rounded-t-lg">
                        ⭐ TODAY&apos;S SPECIAL
                      </div>
                    )}

                    {/* Unavailable indicator — moved to top-left (MBM-291): the menu
                        number badge now unconditionally owns top-right */}
                    {isUnavailable && (
                      <div className="absolute top-1 left-1">
                        <span className="text-red-500 text-xs">❌</span>
                      </div>
                    )}

                    {/* Discount indicator — top-left */}
                    {hasDiscount && !isUnavailable && !isTodaysSpecialCard && (
                      <div className="absolute top-1 left-1">
                        <span className="bg-red-500 text-white text-xs px-1 rounded">
                          {item.discountPercent ? `-${item.discountPercent}%` : 'SALE'}
                        </span>
                      </div>
                    )}

                    {/* Scale indicator — weight-priced items — top-left */}
                    {(item as any).isSoldByWeight && !isUnavailable && !hasDiscount && (
                      <div className="absolute top-1 left-1">
                        <span className="text-xs" title="Sold by weight — scale will open at POS">⚖️</span>
                      </div>
                    )}

                    {/* POS Quick-Edit Mode (MBM-290) corner button — excludes menu
                        combos, AYLI combos, and WiFi/R710 token pseudo-items, none
                        of which are plain BusinessProducts rows the generic
                        products endpoint can edit. Barcode-scanned inventory items
                        (id starts with "inv_") ARE real, editable items — just via
                        a different table, handled in the dialogs below. */}
                    {quickEditMode !== 'none' && !(item as any).isCombo && !(item as any).isAYLICombo &&
                      !(item as any).wifiToken && !(item as any).r710Token && (
                      <QuickEditCardButton mode={quickEditMode} onClick={() => setQuickEditItem(item)} />
                    )}

                    {/* Menu number circle badge — top-right, unconditional whenever assigned
                        (MBM-291 — must always be visible regardless of any other indicator) */}
                    {(item as any).menuNumber && (
                      <div className="absolute top-1 right-1 z-20">
                        <span className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-white dark:bg-gray-900 text-gray-900 dark:text-white text-sm font-black leading-none shadow-md border border-gray-200 dark:border-gray-600">
                          {(item as any).menuNumber.toUpperCase()}
                        </span>
                      </div>
                    )}

                    {/* Image slot — always same height to keep all cards uniform */}
                    <div className={`w-full h-14 sm:h-16 rounded overflow-hidden mb-1.5 bg-gray-100 dark:bg-gray-700/40 flex-shrink-0 ${isTodaysSpecialCard ? 'mt-4' : ''}`}>
                      {/* adImageId for AYLI combos takes priority over imageUrl */}
                      {(item as any).adImageId ? (
                        <img
                          src={`/api/images/${(item as any).adImageId}`}
                          alt={item.name}
                          className="w-full h-full object-cover"
                          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }}
                        />
                      ) : item.imageUrl && (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          className="w-full h-full object-cover"
                          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }}
                        />
                      )}
                    </div>

                    {/* Spice level indicator */}
                    {item.spiceLevel != null && item.spiceLevel > 0 && (
                      <div className="absolute top-1 left-1">
                        <span className="text-xs">{'🌶️'.repeat(Math.min(item.spiceLevel, 3))}</span>
                      </div>
                    )}

                    {/* AYLI combo badge */}
                    {(item as any).isAYLICombo && (
                      <div className="absolute top-1 left-1 z-10">
                        <span className="text-[9px] font-bold bg-emerald-600 dark:bg-emerald-700 text-white px-1.5 py-0.5 rounded leading-none tracking-wide">
                          ⚖️ AYLI
                        </span>
                      </div>
                    )}

                    {/* Combo indicator with hover tooltip listing combo contents */}
                    {(item as any).isCombo && (
                      <div className={`absolute left-1 ${item.spiceLevel != null && item.spiceLevel > 0 ? 'top-5' : 'top-1'} group z-10`}>
                        <span className="text-[9px] font-bold bg-purple-600 dark:bg-purple-700 text-white px-1 py-0.5 rounded leading-none tracking-wide cursor-default">
                          ✦ COMBO
                        </span>
                        {/* Hover popup */}
                        {(item as any).comboItems && (item as any).comboItems.length > 0 && (
                          <div className="absolute left-0 top-full mt-1 hidden group-hover:block w-44 bg-gray-900 dark:bg-gray-950 border border-purple-500/40 rounded-lg shadow-xl p-2 pointer-events-none">
                            <p className="text-[10px] font-semibold text-purple-300 mb-1 uppercase tracking-wide">Includes</p>
                            {(item as any).comboItems.map((ci: any, idx: number) => (
                              <div key={idx} className="flex items-center gap-1 text-[11px] text-gray-200 py-0.5">
                                {ci.tokenConfigId || ci.wifiToken ? (
                                  <><span>📶</span><span className="truncate">{ci.wifiToken?.name || ci.product?.name || 'WiFi Access'}</span></>
                                ) : (
                                  <><span className="text-purple-400">•</span><span className="truncate">{ci.product?.name || ci.name || 'Item'}</span>{ci.quantity > 1 && <span className="text-gray-400 flex-shrink-0">×{ci.quantity}</span>}</>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <h3 className="font-semibold text-[10px] sm:text-xs line-clamp-2 mt-2">
                      {(item as any).isAYLICombo ? item.name.replace(/^🥗\s*/, '') : item.name}
                      {item.requiresCompanionItem && (
                        <span className="ml-1 text-xs bg-orange-500 text-white px-1 rounded" title="Requires main item">+</span>
                      )}
                    </h3>

                    {/* Price row + revenue — two-column when user can see sold count */}
                    {canSeeSoldCount && soldToday > 0 ? (
                      <div className="flex items-stretch gap-2 mt-1">
                        {/* Left column: price on top, sold badge below */}
                        <div className="flex flex-col justify-between">
                          {(item as any).isAYLICombo && (item as any).aylicSizes?.length > 0 ? (
                            <div className="flex flex-col gap-0.5 mt-0.5">
                              {(item as any).aylicSizes.map((s: any) => (
                                <div key={s.sizeName} className="flex items-center gap-1">
                                  <span className="text-[9px] font-semibold text-emerald-400 uppercase w-3">{s.sizeName[0]}</span>
                                  <span className="text-xs font-bold text-sky-400 dark:text-sky-300">${Number(s.basePrice).toFixed(2)}</span>
                                </div>
                              ))}
                            </div>
                          ) : (
                          <p className={`text-sm sm:text-base font-bold leading-tight ${isTodaysSpecialCard ? 'text-amber-600 dark:text-amber-400' : hasDiscount ? 'text-red-500' : 'text-sky-400 dark:text-sky-300'}`}>
                            {(item as any).isSoldByWeight && (item as any).pricePerKg
                              ? <>${Number((item as any).pricePerKg).toFixed(2)}<span className="text-xs font-normal opacity-70">/kg</span></>
                              : <>${Number(displayPrice).toFixed(2)}</>
                            }
                            {isTodaysSpecialCard && (
                              <span className="ml-1 text-xs text-secondary line-through font-normal">
                                ${Number(item.price).toFixed(2)}
                              </span>
                            )}
                            {!isTodaysSpecialCard && hasDiscount && (
                              <span className="ml-1 text-xs text-secondary line-through font-normal">
                                ${Number(item.originalPrice || 0).toFixed(2)}
                              </span>
                            )}
                          </p>
                          )}
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium text-green-700 dark:text-green-400 bg-green-100 dark:bg-green-900/50 whitespace-nowrap self-start mt-0.5">
                            <span className="text-yellow-400 font-bold">{soldToday}</span> sold
                          </span>
                        </div>
                        {/* Right column: large revenue in bar color — only for financial users */}
                        {canSeeFinancials && (
                          <div className="flex items-center justify-end flex-1">
                            <span className={`text-lg sm:text-xl font-black leading-none ${barTextColorClass}`}>
                              ${((item as any).revenueToday > 0 ? (item as any).revenueToday : Number(item.price) * soldToday).toFixed(2)}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1 mt-1">
                        {(item as any).isAYLICombo && (item as any).aylicSizes?.length > 0 ? (
                          <div className="flex items-center gap-2">
                            {(item as any).aylicSizes.map((s: any) => (
                              <div key={s.sizeName} className="flex items-center gap-0.5">
                                <span className="text-[9px] font-semibold text-emerald-400 uppercase">{s.sizeName[0]}</span>
                                <span className="text-xs font-bold text-sky-400 dark:text-sky-300">${Number(s.basePrice).toFixed(2)}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                        <p className={`text-sm sm:text-base font-bold ${isTodaysSpecialCard ? 'text-amber-600 dark:text-amber-400' : hasDiscount ? 'text-red-500' : 'text-sky-400 dark:text-sky-300'}`}>
                          {(item as any).isSoldByWeight && (item as any).pricePerKg
                            ? <>${Number((item as any).pricePerKg).toFixed(2)}<span className="text-xs font-normal opacity-70">/kg</span></>
                            : <>${Number(displayPrice).toFixed(2)}</>
                          }
                        </p>
                        )}
                        {isTodaysSpecialCard && (
                          <p className="text-xs text-secondary line-through">
                            ${Number(item.price).toFixed(2)}
                          </p>
                        )}
                        {!isTodaysSpecialCard && hasDiscount && (
                          <p className="text-xs text-secondary line-through">
                            ${Number(item.originalPrice || 0).toFixed(2)}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Sold count hidden from non-financial users */}

                    {/* WiFi token details - Duration and Bandwidth (ESP32 only) */}
                    {(item as any).esp32Token && (item as any).tokenConfig && (
                      <div className="mt-1 text-[10px] text-gray-500 dark:text-gray-400 space-y-0.5">
                        <div>⏱️ {formatDuration((item as any).tokenConfig.durationMinutes || 0)}</div>
                        {((item as any).tokenConfig.bandwidthDownMb || (item as any).tokenConfig.bandwidthUpMb) && (
                          <div>
                            📊 ↓{formatDataAmount((item as any).tokenConfig.bandwidthDownMb || 0)} / ↑{formatDataAmount((item as any).tokenConfig.bandwidthUpMb || 0)}
                          </div>
                        )}
                      </div>
                    )}

                    {/* R710 token details - Duration only */}
                    {(item as any).r710Token && (item as any).tokenConfig && (
                      <div className="mt-1 text-[10px] text-gray-500 dark:text-gray-400">
                        ⏱️ {(item as any).tokenConfig.durationValue} {(item as any).tokenConfig.durationUnit?.split('_')[1] || (item as any).tokenConfig.durationUnit}
                      </div>
                    )}

                    {/* Combo with WiFi indicator */}
                    {(item as any).isCombo && (item as any).comboItems?.some((ci: any) => ci.tokenConfigId || ci.wifiToken) && (
                      <div className="mt-1 flex items-center gap-1">
                        <span className="text-[10px] bg-blue-100 dark:bg-blue-900 text-blue-700 dark:text-blue-300 px-1.5 py-0.5 rounded-full flex items-center gap-1">
                          📶 Includes WiFi
                        </span>
                      </div>
                    )}

                    {/* WiFi token quantity indicator */}
                    {((item as any).esp32Token || (item as any).r710Token) && (() => {
                      const remaining = (item.availableQuantity || 0) - cartQuantity;
                      const onTheFly = (item as any).r710Token && remaining <= 0;
                      return (
                      <div className="mt-1 space-y-1">
                        {onTheFly ? (
                          <span className="text-xs font-medium block text-blue-600 dark:text-blue-400" title="No ready codes — a new code is made on the WiFi device when the customer pays">
                            ⚡ code made at payment
                          </span>
                        ) : (
                        <span className={`text-xs font-medium block ${remaining <= 0 ? 'text-red-500' : remaining < 5 ? 'text-orange-500' : 'text-green-600'}`}>
                          📦 {remaining} {(item as any).r710Token ? 'ready' : 'available'}
                        </span>
                        )}
                        {/* Request more tokens button - only show when quantity < 5 and user has permission */}
                        {item.availableQuantity < 5 && (isAdmin || hasPermission('canSellWifiTokens')) && (
                          <button
                            onClick={async (e) => {
                              e.stopPropagation(); // Prevent adding to cart
                              const tokenConfigId = (item as any).tokenConfigId;
                              const isR710 = (item as any).r710Token === true;

                              // Add to requesting set to disable button
                              setRequestingMore(prev => new Set(prev).add(tokenConfigId));

                              try {
                                const apiUrl = isR710
                                  ? '/api/r710/tokens'
                                  : '/api/wifi-portal/tokens/bulk';

                                const response = await fetch(apiUrl, {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({
                                    businessId: currentBusinessId,
                                    tokenConfigId: tokenConfigId,
                                    quantity: 5
                                  })
                                });

                                const result = await response.json();

                                if (response.ok) {
                                  // Optimistic UI update - immediately increment the quantity
                                  const tokensCreated = result.tokensCreated || result.tokensGenerated || 5;
                                  setMenuItems(prev => prev.map(menuItem => {
                                    if ((menuItem as any).tokenConfigId === tokenConfigId) {
                                      return {
                                        ...menuItem,
                                        availableQuantity: ((menuItem as any).availableQuantity || 0) + tokensCreated
                                      };
                                    }
                                    return menuItem;
                                  }));

                                  const tokenType = isR710 ? 'R710' : 'ESP32';
                                  toast.push(`✅ Successfully created ${tokensCreated} ${tokenType} ${item.tokenConfig?.name || item.name} token${tokensCreated !== 1 ? 's' : ''}!`, {
                                    type: 'success',
                                    duration: 5000
                                  });

                                  // Background refresh to confirm quantities
                                  loadMenuItems();
                                } else {
                                  toast.error(`❌ Failed to create tokens: ${result.error || 'Unknown error'}`);
                                }
                              } catch (error) {
                                console.error('Error creating tokens:', error);
                                toast.error('❌ Error creating tokens. Please try again.');
                              } finally {
                                // Remove from requesting set to re-enable button
                                setRequestingMore(prev => {
                                  const next = new Set(prev);
                                  next.delete(tokenConfigId);
                                  return next;
                                });
                              }
                            }}
                            disabled={requestingMore.has((item as any).tokenConfigId)}
                            className="text-xs bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed text-white px-2 py-1 rounded w-full transition-colors"
                          >
                            {requestingMore.has((item as any).tokenConfigId) ? '⏳ Requesting...' : '+ Request 5 More'}
                          </button>
                        )}
                      </div>
                      );
                    })()}

                    {/* Preparation time */}
                    {item.preparationTime != null && item.preparationTime > 0 && (
                      <p className="text-xs text-secondary mt-1">
                        ⏱️ {item.preparationTime}min
                      </p>
                    )}

                    {isUnavailable && !isOutOfStock && (
                      <p className="text-xs text-red-500 mt-1 font-medium">Unavailable</p>
                    )}

                    {/* Stock badge — only for inventory-tracked items with permission */}
                    {canSeeStockCount && item.isInventoryTracked && (() => {
                      const stock = item.stockQuantity ?? 0
                      const reorder = item.reorderLevel ?? 0
                      if (stock === 0) {
                        return <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400 mt-1 block">Out of Stock</span>
                      } else if (stock <= reorder) {
                        return <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/50 text-amber-600 dark:text-amber-400 mt-1 block">{stock} left</span>
                      } else {
                        return <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-green-100 dark:bg-green-900/50 text-green-700 dark:text-green-400 mt-1 block">{stock} in stock</span>
                      }
                    })()}

                    {/* Prep inventory remaining badge */}
                    {canSeeStockCount && prepRemaining.has(item.id) && (() => {
                      const rem = prepRemaining.get(item.id)!
                      if (rem <= 0) return (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400 mt-1 block">Out of prep</span>
                      )
                      if (rem <= 5) return (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-orange-100 dark:bg-orange-900/50 text-orange-600 dark:text-orange-400 mt-1 block">{rem} left</span>
                      )
                      return (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-orange-100 dark:bg-orange-900/50 text-orange-700 dark:text-orange-300 mt-1 block">{rem} left</span>
                      )
                    })()}

                    {/* Performance comparison bar — all users, whenever soldToday > 0 */}
                    {showBar && (
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <div className={`w-3 h-3 rounded-full flex-shrink-0 shadow ${barColorClass}`} />
                        <div className="flex-1 h-1.5 bg-gray-300 dark:bg-gray-600 rounded-full overflow-hidden">
                          <div className={`h-full transition-all duration-500 ${barColorClass} opacity-70`} style={{ width: `${barFill}%` }} />
                        </div>
                        <span className={`text-[10px] font-semibold flex-shrink-0 ${barTextColorClass}`}>{barLabel}</span>
                      </div>
                    )}

                    {/* Yesterday sold count — shown below bar whenever there's a yesterday baseline */}
                    {showBar && soldYesterday > 0 && (
                      <div className="mt-0.5 flex items-center gap-1">
                        <span className="text-[9px] text-gray-400 dark:text-gray-500">yesterday:</span>
                        <span className="text-[9px] font-semibold text-gray-400 dark:text-gray-500">{soldYesterday}</span>
                      </div>
                    )}

                    {/* Cart quantity badge - bottom right, only show when in cart.
                        − decrements by one (still lets a fast-tapping cashier back
                        out a single extra tap); ✕ clears this item's entire
                        quantity in one go, for "I didn't mean to add this at all".
                        Both skip opening the cart panel. */}
                    {cartQuantity > 0 && (
                      <div className="absolute bottom-1 right-1 flex flex-col items-end gap-0.5">
                        <div className="flex items-center gap-1">
                          <button
                            onClick={(e) => { e.stopPropagation(); updateQuantity(item.id, cartQuantity - 1) }}
                            title="Remove one"
                            className="inline-flex items-center justify-center bg-gray-700 hover:bg-gray-600 text-white text-xs font-bold rounded-full w-5 h-5 shadow"
                          >
                            −
                          </button>
                          <button
                            onClick={(e) => { e.stopPropagation(); removeFromCart(item.id) }}
                            title="Remove from cart"
                            className="inline-flex items-center justify-center bg-gray-700 hover:bg-red-600 text-white text-xs font-bold rounded-full w-5 h-5 shadow"
                          >
                            ✕
                          </button>
                        </div>
                        <span className="inline-flex items-center justify-center bg-blue-600 text-white text-sm font-bold rounded-full w-6 h-6">
                          {cartQuantity}
                        </span>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            )}
            </>)}
          </div>

          {/* Manual Order Summary (right panel) */}
          {posMode === 'manual' && currentBusinessId && (
            <ManualOrderSummary
              businessId={currentBusinessId}
              businessType="restaurant"
              items={manualCart}
              onUpdateQuantity={updateManualCartQuantity}
              onRemoveItem={removeFromManualCart}
              onClearAll={clearManualCart}
              onSuccess={() => setManualSuccessActive(true)}
              resetTrigger={manualResetTrigger}
            />
          )}

          {/* Meal Program Panel (right panel) */}
          {posMode === 'meal_program' && currentBusinessId && (
            <div className="card overflow-hidden sticky top-14 sm:top-16 self-start" style={{ minHeight: '480px' }}>
              <MealProgramPanel
                key={mealPanelKey}
                businessId={currentBusinessId}
                soldByEmployeeId={employeeId}
                allMenuItems={menuItems.map((m) => ({
                  id: m.id,
                  name: m.name,
                  price: Number(m.price),
                  category: m.category,
                }))}
                onTransactionComplete={(result) => {
                  // Fully subsidised path — transaction already created, go straight to receipt
                  const orderForReceipt = {
                    orderNumber: result.orderNumber,
                    customerName: result.participantName,
                    items: result.items.map((i) => ({
                      ...i,
                      sku: undefined,
                    })),
                    subtotal: Number(result.totalAmount),
                    total: Number(result.totalAmount),
                    paymentMethod: 'EXPENSE_ACCOUNT',
                    amountReceived: Number(result.totalAmount),
                    change: 0,
                    wifiTokens: [],
                    r710Tokens: [],
                    businessInfo: businessDetails || currentBusiness,
                    attributes: {
                      mealProgram: true,
                      participantName: result.participantName,
                      expenseAmount: result.subsidyAmount,
                      cashAmount: result.cashAmount,
                    },
                  }
                  setCompletedOrder(orderForReceipt)
                  setShowReceiptModal(true)
                  // Refresh daily sales so meal program count/totals appear immediately
                  setTimeout(() => loadDailySales(), 800)
                }}
                onCashPaymentRequired={(pending) => {
                  // Cash-due path — hold transaction data, collect payment first
                  const orderForReceipt = {
                    orderNumber: 'PENDING',
                    customerName: pending.participantName,
                    items: pending.items.map((i) => ({ ...i, sku: undefined })),
                    subtotal: Number((0.50 + pending.cashAmount).toFixed(2)),
                    total: Number((0.50 + pending.cashAmount).toFixed(2)),
                    paymentMethod: 'CASH',
                    amountReceived: 0,
                    change: 0,
                    wifiTokens: [],
                    r710Tokens: [],
                    businessInfo: businessDetails || currentBusiness,
                    attributes: {
                      mealProgram: true,
                      participantName: pending.participantName,
                      expenseAmount: '0.50',
                      cashAmount: pending.cashAmount.toFixed(2),
                    },
                  }
                  setPendingMealTransaction(pending)
                  setCompletedOrder(orderForReceipt)
                  setMealProgramCashDue(pending.cashAmount)
                  setAmountReceived('')
                  setEcocashTxCode('')
                  setPaymentMethod('CASH')
                  setShowPaymentModal(true)
                  // Transaction already saved — refresh daily sales
                  setTimeout(() => loadDailySales(), 800)
                }}
                onCancel={() => setPosMode('live')}
              />
            </div>
          )}

          {/* Live Order Summary (right panel) */}
          {posMode === 'live' && (
          <div id="pos-cart-panel" className="card bg-white dark:bg-gray-900 p-4 rounded-lg shadow sticky top-14 sm:top-16 self-start flex flex-col max-h-[calc(100vh-5.5rem)] overflow-hidden">
            <div className="flex items-center justify-between mb-3 flex-shrink-0">
              <h2 className="text-xl font-bold text-primary">Order Summary</h2>
              {dailySales && (isAdmin || hasPermission('canAccessFinancialData') || hasPermission('canViewWifiReports')) && (
                <SalesPerfBadge sales={dailySales.summary.totalSales} thresholds={perfThresholds} />
              )}
            </div>

            {/* Order Type Toggle */}
            <div className="mb-3 flex-shrink-0">
              <div className="flex gap-1 bg-gray-100 dark:bg-gray-700 rounded-lg p-1">
                {(['dine-in', 'takeaway', 'delivery'] as const).map(type => (
                  <button
                    key={type}
                    onClick={() => setOrderType(type)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors ${orderType === type ? 'bg-white dark:bg-gray-600 text-primary shadow' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'}`}
                  >
                    {type === 'dine-in' ? 'Dine-In' : type === 'takeaway' ? 'Takeaway' : 'Delivery'}
                  </button>
                ))}
              </div>
            </div>

            {/* Delivery Address / Note — shown immediately when delivery selected */}
            {orderType === 'delivery' && (
              <div className="mb-3 flex-shrink-0">
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">
                  📍 Delivery Address / Note
                </label>
                <textarea
                  value={deliveryNote}
                  onChange={e => setDeliveryNote(e.target.value)}
                  placeholder="e.g. 12 Main St, ring bell at gate..."
                  rows={2}
                  className="w-full text-sm border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 resize-none"
                />
              </div>
            )}

            {/* Customer Section */}
            {currentBusinessId && (
              <div className="mb-4 space-y-2 flex-shrink-0">
                {showQuickRegister ? (
                  <CustomerQuickRegister
                    businessId={currentBusinessId}
                    businessName={currentBusiness?.businessName || undefined}
                    businessPhone={currentBusiness?.phone || undefined}
                    onCreated={(c) => { setSelectedCustomer(c); setShowQuickRegister(false) }}
                    onCancel={() => setShowQuickRegister(false)}
                  />
                ) : (
                  <CustomerLookup
                    businessId={currentBusinessId}
                    selectedCustomer={selectedCustomer}
                    onSelectCustomer={(c) => {
                      setSelectedCustomer(c)
                      setAppliedReward(null)
                      setSkipRewardThisTime(true)
                      setShowRewardHistory(false)
                      autoAppliedForRef.current = null
                    }}
                    onCreateCustomer={() => setShowQuickRegister(true)}
                    allowWalkIn={false}
                    businessName={currentBusiness?.businessName || undefined}
                    businessPhone={currentBusiness?.phone || undefined}
                  />
                )}

                {/* Salesperson selector */}
                {currentBusinessId && sessionUser?.id && (
                  <div className="mt-2">
                    <SalespersonSelector
                      businessId={currentBusinessId}
                      currentUserId={sessionUser.id}
                      currentUserName={sessionUser.name || 'Staff'}
                      onSalespersonChange={(sp) => {
                        setSelectedSalesperson(sp)
                        selectedSalespersonRef.current = sp
                        sendToDisplay('SET_GREETING', { employeeName: sp.name, employeePhotoUrl: sp.photoUrl ?? undefined })
                      }}
                    />
                  </div>
                )}

                {/* MBM-288: today's sales target progress — renders nothing
                    unless target tracking is enabled for this business. */}
                {currentBusinessId && (
                  <div className="mt-2">
                    <TargetProgressWidget businessId={currentBusinessId} />
                  </div>
                )}

                {/* Customer credit account info (all order types) */}
                {selectedCustomer && (
                  deliveryAccountLoading ? (
                    <div className="p-3 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-xs text-gray-500">
                      Loading account...
                    </div>
                  ) : (orderType === 'delivery' && deliveryAccount?.isBlacklisted) ? (
                    <div className="p-3 bg-red-50 dark:bg-red-900/30 border-2 border-red-400 dark:border-red-600 rounded-lg">
                      <p className="text-sm font-bold text-red-700 dark:text-red-300">🚫 Delivery Blocked</p>
                      <p className="text-xs text-red-600 dark:text-red-400 mt-1">
                        This customer is blacklisted from delivery.
                        {deliveryAccount?.blacklistReason && (
                          <span className="block mt-0.5 font-medium">Reason: {deliveryAccount.blacklistReason}</span>
                        )}
                      </p>
                      <p className="text-xs text-red-500 dark:text-red-400 mt-1 italic">
                        The customer may still purchase in-store for cash.
                      </p>
                    </div>
                  ) : (deliveryAccount?.balance ?? 0) > 0 ? (
                    <div className="p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-lg text-xs">
                      <span className="text-blue-700 dark:text-blue-300">
                        Credit balance: <span className="font-semibold">${(deliveryAccount?.balance ?? 0).toFixed(2)}</span>
                      </span>
                    </div>
                  ) : null
                )}

                {/* Outside delivery window warning */}
                {orderType === 'delivery' && (() => {
                  const h = new Date().getHours()
                  return (h < 12 || h >= 14) ? (
                    <div className="text-xs text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg px-3 py-2">
                      Outside delivery window (12:00–14:00)
                    </div>
                  ) : null
                })()}

                {/* Applied Reward */}
                {appliedReward && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg px-3 py-2">
                      <div className="text-xs">
                        <div className="font-medium text-green-800 dark:text-green-300">
                          🎁 {[
                            Number(appliedReward.rewardAmount) > 0 && `$${Number(appliedReward.rewardAmount).toFixed(2)} credit`,
                            appliedReward.rewardProduct && `Free ${appliedReward.rewardProduct.name}`,
                            appliedReward.wifiConfig && `Free WiFi (${appliedReward.wifiConfig.name})`
                          ].filter(Boolean).join(' + ') || 'Reward'} available
                        </div>
                        <div className="text-green-600 dark:text-green-500 font-mono">{appliedReward.couponCode}</div>
                      </div>
                      <button onClick={() => setAppliedReward(null)} className="text-green-500 hover:text-green-700 ml-2 text-xs">✕</button>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer px-1">
                      <input
                        type="checkbox"
                        checked={!skipRewardThisTime}
                        onChange={e => setSkipRewardThisTime(!e.target.checked)}
                        className="rounded w-3.5 h-3.5"
                      />
                      <span className="text-xs text-gray-500 dark:text-gray-400">Apply reward to this order</span>
                    </label>
                  </div>
                )}

                {/* Reward history icon — click to view used/expired rewards */}
                {selectedCustomer && customerUsedRewards.length > 0 && (
                  <div>
                    <button
                      onClick={() => setShowRewardHistory(h => !h)}
                      className="flex items-center gap-1 text-[11px] text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
                    >
                      🕐 {showRewardHistory ? 'Hide' : 'View'} reward history ({customerUsedRewards.length})
                    </button>
                    {showRewardHistory && (
                      <div className="mt-1 space-y-1">
                        {customerUsedRewards.map(r => (
                          <div key={r.id} className="flex items-center gap-2 bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-lg px-3 py-2">
                            <div className="text-xs text-gray-500 dark:text-gray-400 flex-1">
                              <span className="font-medium">{r.promo_campaigns.name}</span> —{' '}
                              {r.status === 'REDEEMED' ? 'Used' : r.status === 'DEACTIVATED' ? 'Deactivated' : 'Expired'}
                              {' '}<span className="font-mono text-[10px]">{r.couponCode}</span>
                              {r.redeemedAt && ` · ${new Date(r.redeemedAt).toLocaleDateString()}`}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 flex-1 min-h-0 overflow-y-auto mb-4">
              {cart.map(item => (
                <div key={`${item.id}_${item.name}`} className={`border-b border-gray-100 dark:border-gray-700 pb-2 last:border-b-0 ${(item as any).isTodaysSpecialCredit ? 'ml-4' : ''}`}>
                  <div className="flex justify-between items-center">
                    <div className="flex-1">
                      <div className={`font-medium text-sm flex items-center gap-1.5 ${(item as any).isTodaysSpecialCredit ? 'text-green-600 dark:text-green-400' : (item as any).isRoundingDiscount ? 'text-blue-600 dark:text-blue-400' : ''}`}>
                        {(item as any).isCombo && <span className="text-[9px] font-bold bg-purple-600 text-white px-1 py-0.5 rounded leading-none flex-shrink-0">✦</span>}
                        {(item as any).isTodaysSpecial && <span className="text-[9px] font-bold bg-amber-500 text-white px-1 py-0.5 rounded leading-none flex-shrink-0">⭐</span>}
                        {(item as any).isTodaysSpecialAddOn && <span className="text-[9px] text-amber-600 dark:text-amber-400 flex-shrink-0">+</span>}
                        {(item as any).isTodaysSpecialCredit && <span className="text-[9px] flex-shrink-0">↳</span>}
                        {(item as any).isRoundingDiscount && <span className="text-[9px] font-bold bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-300 px-1 py-0.5 rounded leading-none flex-shrink-0">↓</span>}
                        {(item as any).menuNumber && (
                          <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 font-black text-[9px] leading-none flex-shrink-0">
                            {(item as any).menuNumber.toUpperCase()}
                          </span>
                        )}
                        {item.name}
                      </div>
                      <div className={`${(item as any).isTodaysSpecialCredit || (item as any).isRoundingDiscount ? 'text-blue-600 dark:text-blue-400' : 'text-green-600'}`}>
                        {(item as any).isTodaysSpecialCredit || (item as any).isRoundingDiscount ? '-' : ''}${Math.abs(Number(item.price)).toFixed(2)}
                      </div>
                    </div>
                    {/* No +/- controls for add-on, credit, or rounding discount lines */}
                    {!(item as any).isTodaysSpecialAddOn && !(item as any).isTodaysSpecialCredit && !(item as any).isRoundingDiscount && (
                    <div className="flex items-center space-x-2">
                      <button
                        onClick={() => updateQuantity(item.id, item.quantity - 1)}
                        className="w-10 h-10 sm:w-8 sm:h-8 bg-gray-200 dark:bg-gray-600 rounded text-center hover:bg-gray-300 dark:hover:bg-gray-500 text-primary dark:text-gray-100 touch-manipulation"
                      >
                        -
                      </button>
                      <span className="w-8 text-center font-medium">{item.quantity}</span>
                      <button
                        onClick={() => updateQuantity(item.id, item.quantity + 1)}
                        className="w-10 h-10 sm:w-8 sm:h-8 bg-gray-200 dark:bg-gray-600 rounded text-center hover:bg-gray-300 dark:hover:bg-gray-500 text-primary dark:text-gray-100 touch-manipulation"
                      >
                        +
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromCart(item.id)}
                        className="text-red-500 hover:text-red-700 text-xs touch-manipulation"
                        title="Remove this item"
                      >
                        Remove
                      </button>
                    </div>
                    )}
                  </div>
                  {/* Show AYLI combo itemized lines */}
                  {(item as any).isAYLICombo && (item as any).aylicData?.lines && (
                    <div className="mt-1 ml-2 text-xs text-gray-500 dark:text-gray-400 space-y-0.5">
                      <div className="text-gray-400 dark:text-gray-500">Base ({(item as any).aylicData.size}): ${Number((item as any).aylicData.basePrice).toFixed(2)}</div>
                      {(item as any).aylicData.lines.map((l: any, idx: number) => (
                        <div key={idx} className="flex justify-between gap-2">
                          <span>{l.emoji || '🍽️'} {l.productName} {l.weightKg.toFixed(3)} kg × ${Number(l.pricePerKg).toFixed(2)}/kg</span>
                          <span className="flex-shrink-0">${l.linePrice.toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Show combo contents including WiFi tokens */}
                  {(item as any).isCombo && (item as any).comboItems && (
                    <div className="mt-1 ml-2 text-xs text-gray-500 dark:text-gray-400">
                      <div className="font-medium text-gray-600 dark:text-gray-300">Includes:</div>
                      {(item as any).comboItems.map((ci: any, idx: number) => (
                        <div key={idx} className="flex items-center gap-1 ml-2">
                          {ci.tokenConfigId || ci.wifiToken ? (
                            <>
                              <span className="text-blue-500">📶</span>
                              <span>{ci.wifiToken?.name || ci.product?.name || 'WiFi Access'}</span>
                              <span className="text-blue-400">(WiFi)</span>
                            </>
                          ) : (
                            <>
                              <span>•</span>
                              <span>{ci.product?.name || ci.name || 'Item'}</span>
                              {ci.quantity > 1 && <span className="text-gray-400">x{ci.quantity}</span>}
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            
            {cart.length === 0 && (
              <p className="text-secondary text-center py-8">No items in cart</p>
            )}
            
            <div className="border-t border-gray-200 dark:border-gray-700 pt-4 flex-shrink-0">
              {rewardCredit > 0 && (
                <div className="flex justify-between items-center mb-1 text-sm text-green-600 dark:text-green-400">
                  <span>🎁 Reward credit</span>
                  <span>-${rewardCredit.toFixed(2)}</span>
                </div>
              )}
              {couponDiscount > 0 && appliedCoupon && (
                <div className="flex justify-between items-center mb-1 text-sm text-green-600 dark:text-green-400">
                  <span className="flex items-center gap-1">
                    🏷 Coupon ({appliedCoupon.code})
                    <button
                      onClick={() => { removeCoupon(); window.dispatchEvent(new Event('coupon-removed')) }}
                      className="ml-1 text-gray-400 hover:text-red-500 dark:hover:text-red-400 leading-none"
                      title="Remove coupon"
                    >
                      ✕
                    </button>
                  </span>
                  <span>-${couponDiscount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center mb-4">
                <span className="font-bold text-lg">Total:</span>
                <span className="font-bold text-xl text-green-600">${total.toFixed(2)}</span>
              </div>

              {selectedCustomer && !deliveryAccount?.isBlacklisted && (deliveryAccount?.balance ?? 0) > 0 && (
                <div className="mb-4 px-3 py-2 bg-sky-50 dark:bg-sky-900/20 border border-sky-200 dark:border-sky-700 rounded-lg text-sm space-y-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyCredit}
                      onChange={e => setApplyCredit(e.target.checked)}
                      className="rounded w-3.5 h-3.5"
                    />
                    <span className="text-sky-700 dark:text-sky-300 font-medium">
                      Apply ${Math.min(deliveryAccount?.balance ?? 0, total).toFixed(2)} credit
                    </span>
                  </label>
                  {applyCredit && (() => {
                    const credit = Math.min(deliveryAccount?.balance ?? 0, total)
                    const due = total - credit
                    return credit > 0 ? (
                      <>
                        <div className="flex justify-between text-sky-600 dark:text-sky-400 text-xs">
                          <span>Opening balance:</span>
                          <span>${(deliveryAccount?.balance ?? 0).toFixed(2)}</span>
                        </div>
                        <div className="flex justify-between text-sky-700 dark:text-sky-300">
                          <span>Credit applied:</span>
                          <span className="font-semibold">-${credit.toFixed(2)}</span>
                        </div>
                        <div className="flex justify-between font-semibold">
                          <span>{due === 0 ? (orderType === 'delivery' ? 'Fully prepaid' : 'Fully covered') : (orderType === 'delivery' ? 'Due on delivery:' : 'Remaining due:')}</span>
                          <span className={due === 0 ? 'text-green-600 dark:text-green-400' : 'text-orange-600 dark:text-orange-400'}>
                            ${due.toFixed(2)}
                          </span>
                        </div>
                      </>
                    ) : null
                  })()}
                  {!applyCredit && (
                    <div className="text-xs text-gray-500 dark:text-gray-400">Credit will not be applied to this order</div>
                  )}
                </div>
              )}

              {/* MBM-329 — free sample / sample receipt redemption */}
              <div className="mb-3 space-y-2">
                {sampleRedemption && (
                  <div className="rounded-lg border border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-900/20 p-2 text-sm space-y-1">
                    <div className="font-medium text-teal-800 dark:text-teal-200">
                      🎟 Sample offer {sampleRedemption.offer.offerCode} — {sampleRedemption.offer.customer.name}
                    </div>
                    {cart.filter(i => (i as any).sampleOfferId).map(i => {
                      const line = i as any
                      const isPaid = line.sampleRole === 'PROMOTED'
                      const promo = !isPaid ? sampleRedemption.offer.promoItems.find(p => p.promoItemId === line.samplePromoItemId) : null
                      const original = isPaid ? sampleRedemption.offer.promoted : promo
                      const unavailable = original && line.sampleProductId === original.productId && !original.available
                      return (
                        <div key={i.id} className="flex items-center justify-between gap-2">
                          <span className="text-primary">
                            {i.name} {isPaid ? `$${Number(i.price).toFixed(2)}` : ''}
                            {unavailable && <span className="ml-1 text-xs text-red-600">unavailable</span>}
                          </span>
                          {original && (
                            <button
                              type="button"
                              className="text-xs text-teal-700 dark:text-teal-300 underline"
                              onClick={() => setSampleSubTarget({ cartId: i.id, lineRole: isPaid ? 'PAID' : 'FREE', originalProductId: original.productId, originalName: original.name, promoItemId: promo?.promoItemId })}
                            >Substitute</button>
                          )}
                        </div>
                      )
                    })}
                    <button type="button" onClick={() => { cancelSampleRedemption(); toast.push('Sample offer redemption cancelled. The offer is still valid until it expires.') }} className="text-xs text-red-600 underline">
                      Cancel redemption
                    </button>
                  </div>
                )}
                {pendingSample && (
                  <div className="rounded-lg border border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-900/20 p-2 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-teal-800 dark:text-teal-200">🎁 FREE SAMPLE — {pendingSample.productName}</span>
                      <span className="text-green-600">$0.00</span>
                    </div>
                    {pendingSample.promoItems.length > 0 && (
                      <div className="text-xs text-secondary">Promised for next visit: {pendingSample.promoItems.map(p => `${p.quantity > 1 ? `${p.quantity} x ` : ''}${p.name}`).join(', ')}</div>
                    )}
                    {total + 0.0001 < sampleMinPurchase && (
                      <div className="text-xs text-red-600">Order total is below ${sampleMinPurchase.toFixed(2)}. Add items or remove the sample.</div>
                    )}
                    <button type="button" onClick={() => setPendingSample(null)} className="text-xs text-red-600 underline">Remove sample</button>
                  </div>
                )}
                {!sampleRedemption && !pendingSample && (
                  <>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={cart.length === 0 || total + 0.0001 < sampleMinPurchase}
                      title={total + 0.0001 < sampleMinPurchase ? `Free samples are given with purchases of $${sampleMinPurchase.toFixed(2)} or more` : undefined}
                      onClick={openGiveSample}
                      className="flex-1 py-2 text-sm rounded-lg border border-teal-500 text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-900/20 disabled:opacity-50 disabled:cursor-not-allowed"
                    >🎁 Give Free Sample</button>
                    <button
                      type="button"
                      onClick={() => setRedeemSampleCode('')}
                      className="flex-1 py-2 text-sm rounded-lg border border-teal-500 text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-900/20"
                    >🎟 Redeem Sample Receipt</button>
                  </div>
                  {cart.length > 0 && total + 0.0001 < sampleMinPurchase && (
                    <p className="text-xs text-secondary">Free sample available on purchases of ${sampleMinPurchase.toFixed(2)} or more.</p>
                  )}
                  </>
                )}
              </div>

              <div className="border-t border-gray-200 dark:border-gray-700 pt-4 mt-2 space-y-2">
              <button
                onClick={handleProcessOrderClick}
                disabled={cart.length === 0 || (orderType === 'delivery' && !!deliveryAccount?.isBlacklisted)}
                className="w-full py-4 sm:py-3 bg-green-600 text-white font-bold rounded-lg hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed touch-manipulation text-lg sm:text-base"
              >
                Process Order
              </button>

              <button
                onClick={() => {
                  setCart([])
                  clearGlobalCart()
                  setSelectedCustomer(null)
                  setAppliedReward(null)
                  setSkipRewardThisTime(false)
                  setShowRewardHistory(false)
                  setApplyCredit(true)
                  setSaveChangeToCredit(false)
                  autoAppliedForRef.current = null
                  // Clear any coupon applied via mini-cart
                  removeCoupon()
                  window.dispatchEvent(new Event('coupon-removed'))
                  // Explicitly clear customer greeting on display
                  sendToDisplayRef.current?.('SET_CUSTOMER', { customerName: null, clearCustomer: true, rewardMessage: null, rewardApplied: false })
                }}
                disabled={cart.length === 0 && !selectedCustomer}
                className="w-full py-3 sm:py-2 bg-gray-500 dark:bg-gray-600 text-white font-medium rounded-lg hover:bg-gray-600 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed touch-manipulation"
              >
                Cancel Order
              </button>
              </div>
            </div>
          </div>
          )}
        </div>
      </div>

      {/* Payment Modal */}
      {showPaymentModal && (() => {
        // Credit fully covers the order — hide all payment options
        const isFullyCovered = mealProgramCashDue === null
          && applyCredit
          && !deliveryAccount?.isBlacklisted
          && (deliveryAccount?.balance ?? 0) >= total
          && total > 0
        return (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-md w-full p-6">
            <h2 className="text-2xl font-bold text-primary mb-4">
              {mealProgramCashDue !== null ? '🍱 Collect Cash Payment' : '💳 Payment'}
            </h2>

            <div className="space-y-4">
              {/* Order Total / Cash Due */}
              <div className="bg-gray-100 dark:bg-gray-700 p-4 rounded-lg">
                {mealProgramCashDue !== null ? (
                  <>
                    <div className="flex justify-between items-center">
                      <span className="text-lg font-medium">Cash Due:</span>
                      <span className="text-2xl font-bold text-green-600">${mealProgramCashDue.toFixed(2)}</span>
                    </div>
                    <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                      Expense account covers ${completedOrder?.attributes?.expenseAmount !== undefined
                        ? Number(completedOrder.attributes.expenseAmount).toFixed(2)
                        : '0.50'} subsidy
                    </div>
                  </>
                ) : (
                  <>
                    {(() => {
                      const _feeType = currentBusiness?.ecocashFeeType
                      const _feeValue = currentBusiness?.ecocashFeeValue ?? 0
                      const _minFee = currentBusiness?.ecocashMinimumFee ?? 0
                      const _rawFee = _feeType === 'PERCENTAGE' ? total * (_feeValue / 100) : (_feeType === 'FIXED' ? _feeValue : 0)
                      const _fee = _feeType === 'PERCENTAGE' ? Math.max(_rawFee, _minFee) : _rawFee
                      const _isEcocash = paymentMethod === 'ECOCASH'
                      const _creditApplied = (applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted)
                        ? Math.min(deliveryAccount.balance, total) : 0
                      const _effectiveBase = (paymentMethod === 'CASH' && cashRoundedTotal !== null) ? cashRoundedTotal : total
                      const _amountDue = Math.max(0, _effectiveBase - _creditApplied)
                      const _displayTotal = _isEcocash ? _amountDue + _fee : _amountDue
                      return (
                        <>
                          {_creditApplied > 0 && (
                            <>
                              <div className="flex justify-between items-center text-sm text-gray-500 dark:text-gray-400 mb-1">
                                <span>Order total:</span>
                                <span>${total.toFixed(2)}</span>
                              </div>
                              <div className="flex justify-between items-center text-sm text-sky-600 dark:text-sky-400 mb-2">
                                <span>Credit applied:</span>
                                <span>−${_creditApplied.toFixed(2)}</span>
                              </div>
                            </>
                          )}
                          <div className="flex justify-between items-center">
                            <span className="text-lg font-medium">
                              {_creditApplied > 0 ? 'Amount Due:' : 'Total Amount:'}
                            </span>
                            <span className={`text-2xl font-bold ${_displayTotal === 0 ? 'text-green-600' : 'text-green-600'}`}>
                              ${_displayTotal.toFixed(2)}
                            </span>
                          </div>
                          <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                            {cart.length} item{cart.length !== 1 ? 's' : ''}
                            {_isEcocash && _fee > 0 && (
                              <span className="ml-2 text-yellow-600 dark:text-yellow-400">· incl. EcoCash fee (${_fee.toFixed(2)})</span>
                            )}
                          </div>
                        </>
                      )
                    })()}
                  </>
                )}
              </div>

              {/* Payment Method — hidden for meal-program tender (always cash) and when fully covered by credit */}
              {mealProgramCashDue === null && !isFullyCovered && <div>
                <label className="block text-sm font-medium text-primary mb-2">Payment Method</label>
                <div className="grid gap-2 grid-cols-2 sm:grid-cols-3">
                  {orderType !== 'delivery' && orderType !== 'takeaway' && (
                    <button
                      onClick={() => setPaymentMethod('CASH')}
                      className={`py-3 px-4 rounded-lg font-medium transition-colors ${
                        paymentMethod === 'CASH'
                          ? 'bg-green-600 text-white'
                          : 'bg-gray-200 dark:bg-gray-700 text-primary hover:bg-gray-300 dark:hover:bg-gray-600'
                      }`}
                    >
                      💵 Cash
                    </button>
                  )}
                  {orderType !== 'delivery' && orderType !== 'takeaway' && (
                    <button
                      onClick={() => setPaymentMethod('CARD')}
                      className={`py-3 px-4 rounded-lg font-medium transition-colors ${
                        paymentMethod === 'CARD'
                          ? 'bg-green-600 text-white'
                          : 'bg-gray-200 dark:bg-gray-700 text-primary hover:bg-gray-300 dark:hover:bg-gray-600'
                      }`}
                    >
                      💳 Card
                    </button>
                  )}
                  {orderType !== 'delivery' && orderType !== 'takeaway' && (
                    <button
                      onClick={() => setPaymentMethod('MOBILE')}
                      className={`py-3 px-4 rounded-lg font-medium transition-colors ${
                        paymentMethod === 'MOBILE'
                          ? 'bg-green-600 text-white'
                          : 'bg-gray-200 dark:bg-gray-700 text-primary hover:bg-gray-300 dark:hover:bg-gray-600'
                      }`}
                    >
                      📱 Mobile
                    </button>
                  )}
                  {currentBusiness?.ecocashEnabled && (
                    <button
                      onClick={() => setPaymentMethod('ECOCASH')}
                      className={`py-3 px-4 rounded-lg font-medium transition-colors ${
                        paymentMethod === 'ECOCASH'
                          ? 'bg-green-600 text-white'
                          : 'bg-gray-200 dark:bg-gray-700 text-primary hover:bg-gray-300 dark:hover:bg-gray-600'
                      }`}
                    >
                      <img src="/images/ecocash-logo.png" alt="" className="h-4 w-auto inline-block mr-1" />EcoCash
                    </button>
                  )}
                  {orderType === 'delivery' && (
                    <button
                      onClick={() => setPaymentMethod('ON_DELIVERY')}
                      className={`py-3 px-4 rounded-lg font-medium transition-colors ${
                        paymentMethod === 'ON_DELIVERY'
                          ? 'bg-sky-600 text-white'
                          : 'bg-gray-200 dark:bg-gray-700 text-primary hover:bg-gray-300 dark:hover:bg-gray-600'
                      }`}
                    >
                      🛵 Pay on Delivery
                    </button>
                  )}
                  {orderType === 'takeaway' && (
                    <button
                      onClick={() => setPaymentMethod('ON_PICKUP')}
                      className={`py-3 px-4 rounded-lg font-medium transition-colors ${
                        paymentMethod === 'ON_PICKUP'
                          ? 'bg-sky-600 text-white'
                          : 'bg-gray-200 dark:bg-gray-700 text-primary hover:bg-gray-300 dark:hover:bg-gray-600'
                      }`}
                    >
                      🛍️ Pay on Pickup
                    </button>
                  )}
                </div>
              </div>}

              {/* Full credit payment notice */}
              {paymentMethod === 'CREDIT' && (
                <div className="p-4 bg-sky-50 dark:bg-sky-900/30 border border-sky-300 dark:border-sky-700 rounded-lg">
                  <div className="font-semibold text-sky-800 dark:text-sky-200 text-lg">💳 Fully Covered by Credit</div>
                  <div className="text-sky-700 dark:text-sky-300 mt-1 text-sm">
                    <span className="font-bold">${total.toFixed(2)}</span> will be deducted from the customer&apos;s credit account.
                    Remaining balance: <span className="font-bold">${Math.max(0, (deliveryAccount?.balance ?? 0) - total).toFixed(2)}</span>
                  </div>
                </div>
              )}

              {/* Deferred payment notice */}
              {(paymentMethod === 'ON_DELIVERY' || paymentMethod === 'ON_PICKUP') && (() => {
                const creditApplied = (applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted)
                  ? Math.min(deliveryAccount.balance, total) : 0
                const amountDue = Math.max(0, total - creditApplied)
                const isFullyPrepaid = creditApplied >= total && total > 0
                return (
                  <div className={`p-4 border rounded-lg ${isFullyPrepaid ? 'bg-green-50 dark:bg-green-900/20 border-green-300 dark:border-green-700' : 'bg-sky-50 dark:bg-sky-900/30 border-sky-300 dark:border-sky-700'}`}>
                    <div className={`font-semibold text-lg ${isFullyPrepaid ? 'text-green-800 dark:text-green-200' : 'text-sky-800 dark:text-sky-200'}`}>
                      {isFullyPrepaid ? '✅ Fully Prepaid by Credit' : paymentMethod === 'ON_DELIVERY' ? '🛵 Pay on Delivery' : '🛍️ Pay on Pickup'}
                    </div>
                    <div className={`mt-1 text-sm ${isFullyPrepaid ? 'text-green-700 dark:text-green-300' : 'text-sky-700 dark:text-sky-300'}`}>
                      {isFullyPrepaid
                        ? `$${total.toFixed(2)} covered by credit — nothing to collect on delivery.`
                        : <span>Collect <span className="font-bold">${amountDue.toFixed(2)}</span> when {paymentMethod === 'ON_DELIVERY' ? 'delivering to customer' : 'customer picks up'}.</span>
                      }
                    </div>
                  </div>
                )
              })()}

              {/* Amount Received — shown for cash (regular or meal-program tender) */}
              {(mealProgramCashDue !== null || (paymentMethod === 'CASH' && total > 0)) && (() => {
                const _creditAppliedForCash = (applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted)
                  ? Math.min(deliveryAccount.balance, total) : 0
                const cashRefBase = mealProgramCashDue ?? Math.max(0, total - _creditAppliedForCash)
                const cashRef = cashRoundedTotal !== null ? cashRoundedTotal : cashRefBase
                return (
                  <div>
                    <label className="block text-sm font-medium text-primary mb-2">Amount Received</label>
                    <input
                      type="number"
                      value={amountReceived}
                      onChange={(e) => setAmountReceived(e.target.value)}
                      step="0.01"
                      min="0"
                      className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-green-500 dark:bg-gray-700 dark:text-white text-lg font-semibold"
                      placeholder="Enter amount received"
                      autoFocus
                    />
                    {amountReceived && parseFloat(amountReceived) >= cashRef && (
                      <>
                        <div className="mt-2 p-2 bg-green-100 dark:bg-green-900 rounded text-green-800 dark:text-green-200 font-medium">
                          💵 Change: ${(parseFloat(amountReceived) - cashRef).toFixed(2)}
                        </div>
                        {/* Save change to credit — dine-in/takeaway only */}
                        {mealProgramCashDue === null && orderType !== 'delivery' && parseFloat(amountReceived) > cashRef && (
                          <div className="mt-2 px-2 py-2 bg-sky-50 dark:bg-sky-900/20 border border-sky-200 dark:border-sky-700 rounded-lg">
                            {selectedCustomer ? (
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={saveChangeToCredit}
                                  onChange={e => setSaveChangeToCredit(e.target.checked)}
                                  className="rounded w-3.5 h-3.5"
                                />
                                <span className="text-sm text-sky-700 dark:text-sky-300">
                                  Save ${(parseFloat(amountReceived) - cashRef).toFixed(2)} change to credit account
                                </span>
                              </label>
                            ) : (
                              <p className="text-xs text-gray-500 dark:text-gray-400">
                                💳 Select a customer to save change to their credit account
                              </p>
                            )}
                          </div>
                        )}
                      </>
                    )}
                    {amountReceived && Math.round(parseFloat(amountReceived) * 100) / 100 < Math.round(cashRef * 100) / 100 && (
                      <div className="mt-2 p-2 bg-red-100 dark:bg-red-900 rounded text-red-800 dark:text-red-200 text-sm">
                        ⚠️ Amount received is less than total (${cashRef.toFixed(2)})
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* Cash Rounding — shown for cash payments when rounding is enabled, not yet applied, and no AYLI combo in cart (AYLI handles rounding before add-to-cart) */}
              {mealProgramCashDue === null && paymentMethod === 'CASH' && total > 0 && !cashRoundingApplied && !cart.some((item: any) => item.isAYLICombo) && (() => {
                const _creditApplied = (applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted)
                  ? Math.min(deliveryAccount.balance, total) : 0
                const cashRef = Math.max(0, total - _creditApplied)
                const roundingConfig = getCashRoundingConfig((currentBusiness ?? {}) as any)
                const rounding = calcCashRounding(cashRef, roundingConfig)
                if (!roundingConfig.enabled || rounding.direction === 'EXACT') return null

                const aylicItem = cart.find((item: any) => (item as any).isAYLICombo && (item as any).aylicData) as any

                const applyRounding = () => {
                  setCashRoundingApplied(true)
                  setCashRoundedTotal(rounding.roundedAmount)
                  sendToDisplay('PAYMENT_STARTED', { subtotal: total, tax: 0, total: rounding.roundedAmount, ecocashFee: 0, paymentMethod: 'CASH' })
                  fetch('/api/universal/cash-rounding-log', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      businessId: currentBusiness?.businessId,
                      direction: rounding.direction,
                      originalAmount: rounding.originalAmount,
                      roundedAmount: rounding.roundedAmount,
                      adjustment: rounding.adjustment,
                    }),
                  }).catch(() => {})
                }

                const distributeToItems = () => {
                  if (!aylicItem) return
                  const result = distributeRoundingAdjustment(aylicItem.aylicData.lines as AYLILine[], rounding.adjustment)
                  const basePrice = Number(aylicItem.aylicData.basePrice) || 0
                  const newItemTotal = Math.round((result.totalPrice + basePrice) * 100) / 100
                  setCart((prev: any[]) => prev.map((item: any) =>
                    item.id === aylicItem.id
                      ? { ...item, price: newItemTotal, aylicData: { ...item.aylicData, lines: result.lines, totalPrice: newItemTotal } }
                      : item
                  ))
                  setCashRoundingApplied(true)
                  sendToDisplay('PAYMENT_STARTED', { subtotal: total, tax: 0, total: rounding.roundedAmount, ecocashFee: 0, paymentMethod: 'CASH' })
                  fetch('/api/universal/cash-rounding-log', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      businessId: currentBusiness?.businessId,
                      direction: 'UP',
                      originalAmount: rounding.originalAmount,
                      roundedAmount: rounding.roundedAmount,
                      adjustment: rounding.adjustment,
                      staffNote: 'Distributed across AYLI items',
                    }),
                  }).catch(() => {})
                }

                const roundDownAmount = Math.round(Math.floor(cashRef / roundingConfig.step) * roundingConfig.step * 100) / 100
                const downDiff = Math.round((cashRef - roundDownAmount) * 100) / 100
                const hasRoundDown = downDiff > 0 && roundDownAmount > 0 && downDiff <= (roundingConfig.maxDownDiscount ?? 0.10)

                const applyRoundDown = () => {
                  setCashRoundingApplied(true)
                  setCashRoundedTotal(roundDownAmount)
                  sendToDisplay('PAYMENT_STARTED', { subtotal: total, tax: 0, total: roundDownAmount, ecocashFee: 0, paymentMethod: 'CASH' })
                  fetch('/api/universal/cash-rounding-log', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      businessId: currentBusiness?.businessId,
                      direction: 'DOWN',
                      originalAmount: cashRef,
                      roundedAmount: roundDownAmount,
                      adjustment: downDiff,
                    }),
                  }).catch(() => {})
                }

                return (
                  <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg space-y-2">
                    <div className="text-sm font-semibold text-amber-800 dark:text-amber-200">🪙 Cash Rounding</div>
                    <div className="text-xs text-amber-700 dark:text-amber-300 space-y-0.5">
                      <div className="flex justify-between"><span>Sub-total:</span><span>${cashRef.toFixed(2)}</span></div>
                      <div className="flex justify-between"><span>↑ Round up (+${rounding.adjustment.toFixed(2)}):</span><span>${rounding.roundedAmount.toFixed(2)}</span></div>
                      {hasRoundDown && <div className="flex justify-between"><span>↓ Round down (−${downDiff.toFixed(2)}):</span><span>${roundDownAmount.toFixed(2)}</span></div>}
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <button
                        onClick={applyRounding}
                        className="flex-1 py-1.5 px-3 text-xs font-medium bg-green-600 hover:bg-green-700 text-white rounded-md"
                      >
                        ↑ ${rounding.roundedAmount.toFixed(2)}
                      </button>
                      {hasRoundDown && (
                        <button
                          onClick={applyRoundDown}
                          className="flex-1 py-1.5 px-3 text-xs font-medium bg-orange-500 hover:bg-orange-600 text-white rounded-md"
                        >
                          ↓ ${roundDownAmount.toFixed(2)}
                        </button>
                      )}
                      <button
                        onClick={() => setCashRoundingApplied(true)}
                        className="flex-1 py-1.5 px-3 text-xs font-medium bg-gray-400 hover:bg-gray-500 text-white rounded-md"
                      >
                        Keep ${cashRef.toFixed(2)}
                      </button>
                    </div>
                  </div>
                )
              })()}

              {/* EcoCash transaction code input */}
              {mealProgramCashDue === null && !isFullyCovered && paymentMethod === 'ECOCASH' && (() => {
                const _ecoCredit = (applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted)
                  ? Math.min(deliveryAccount.balance, total) : 0
                const _ecoBase = Math.max(0, total - _ecoCredit)
                const { fee, total: ecocashTotal, feeLabel } = getEcocashSummary(_ecoBase, currentBusiness)
                return (
                  <div className="space-y-2">
                    <div>
                      <label className="block text-sm font-medium text-primary mb-2">EcoCash Transaction Code</label>
                      <input
                        type="text"
                        value={ecocashTxCode}
                        onChange={(e) => setEcocashTxCode(e.target.value.toUpperCase())}
                        className="w-full px-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-green-500 dark:bg-gray-700 dark:text-white text-lg font-semibold"
                        placeholder="Enter EcoCash transaction code"
                        autoComplete="off"
                        autoFocus
                      />
                    </div>
                    {fee > 0 && (
                      <div className="p-2 bg-yellow-50 dark:bg-yellow-900/20 rounded text-sm text-yellow-800 dark:text-yellow-200 space-y-0.5">
                        <div className="flex justify-between"><span>Subtotal:</span><span>${_ecoBase.toFixed(2)}</span></div>
                        <div className="flex justify-between"><span>EcoCash fee ({feeLabel}):</span><span>${fee.toFixed(2)}</span></div>
                        <div className="flex justify-between font-bold"><span>Total to charge:</span><span>${ecocashTotal.toFixed(2)}</span></div>
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* Free item notice */}
              {mealProgramCashDue === null && paymentMethod === 'CASH' && total === 0 && (
                <div className="p-3 bg-green-100 dark:bg-green-900/30 rounded-lg text-green-800 dark:text-green-200">
                  ✅ Free item - no payment required
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex gap-3 mt-6">
                <button
                  onClick={() => {
                    // Broadcast payment cancelled to customer display
                    const subtotal = cart.reduce((sum, item) => sum + (Number(item.price) * item.quantity), 0)
                    const tax = taxIncludedInPrice
                      ? subtotal * (taxRate / (100 + taxRate))
                      : subtotal * (taxRate / 100)
                    const total = taxIncludedInPrice ? subtotal : subtotal + tax
                    sendToDisplay('PAYMENT_CANCELLED', {
                      subtotal,
                      tax,
                      total
                    })

                    setShowPaymentModal(false)
                    setMealProgramCashDue(null)
                    setPendingMealTransaction(null)
                    setAmountReceived('')
                    setEcocashTxCode('')
                    setSaveChangeToCredit(false)
                    setCashRoundingApplied(false)
                    setCashRoundedTotal(null)
                    setMealPanelKey(k => k + 1)
                  }}
                  disabled={orderSubmitting}
                  className="flex-1 py-3 bg-gray-500 text-white font-medium rounded-lg hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  onClick={completeOrderWithPayment}
                  disabled={orderSubmitting || (isFullyCovered ? false : (
                    mealProgramCashDue !== null
                      ? (mealProgramCashDue > 0 && (!amountReceived || parseFloat(amountReceived) < mealProgramCashDue))
                      : paymentMethod === 'ECOCASH' ? !ecocashTxCode.trim()
                      : paymentMethod === 'ON_DELIVERY' || paymentMethod === 'ON_PICKUP' || paymentMethod === 'CREDIT' ? false
                      // Cash must cover the Amount Due shown above: (rounded) total minus any credit applied
                      : (paymentMethod === 'CASH' && total > 0 && (!amountReceived || Math.round(parseFloat(amountReceived) * 100) / 100 < Math.round(Math.max(0,
                          (cashRoundedTotal !== null ? cashRoundedTotal : total)
                          - ((applyCredit && deliveryAccount && !deliveryAccount.isBlacklisted) ? Math.min(deliveryAccount.balance, total) : 0)
                        ) * 100) / 100))
                  ))}
                  className="flex-1 py-3 bg-green-600 text-white font-bold rounded-lg hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {orderSubmitting ? 'Processing...' : mealProgramCashDue !== null ? 'Confirm & Print Receipt' : 'Complete Order'}
                </button>
              </div>
            </div>
          </div>
        </div>
        )
      })()}

      {/* Completed Order Receipt Modal */}
      {showReceiptModal && completedOrder && (() => {
        // DEBUG: Log what's actually in completedOrder when modal opens
        console.log('🔍 [Order Complete Modal] completedOrder:', completedOrder)
        console.log('🔍 [Order Complete Modal] wifiTokens:', completedOrder.wifiTokens)
        console.log('🔍 [Order Complete Modal] r710Tokens:', completedOrder.r710Tokens)
        return null;
      })()}
      {showReceiptModal && completedOrder && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-md w-full max-h-[90vh] flex flex-col">
            <div className="px-6 pt-6 pb-3 flex-shrink-0 border-b border-gray-200 dark:border-gray-700">
              <div className="flex items-center justify-between">
                <h2 className="text-2xl font-bold text-green-600 dark:text-green-400">✅ Order Complete!</h2>
                <button
                  onClick={() => {
                    setShowReceiptModal(false)
                    setCompletedOrder(null)
                  }}
                  className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                >
                  ✕
                </button>
              </div>
            </div>
            <div className="overflow-y-auto flex-1 px-6">
              <div className="space-y-4 py-4">
                {/* Order Number */}
                <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-lg">
                  <div className="text-sm text-gray-600 dark:text-gray-400">Order Number</div>
                  <div className="text-xl font-bold text-blue-600 dark:text-blue-400">{completedOrder.orderNumber}</div>
                </div>

                {/* Customer info */}
                {completedOrder.customerName && (
                  <div className="flex items-center justify-between px-3 py-2 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm">
                    <div>
                      <span className="font-medium text-gray-800 dark:text-gray-200">{completedOrder.customerName}</span>
                      {completedOrder.customerPhone && (
                        <span className="text-gray-500 dark:text-gray-400 ml-2">{completedOrder.customerPhone}</span>
                      )}
                    </div>
                    {completedOrder.customerCreditBalance !== undefined && (
                      <span className="text-xs text-sky-600 dark:text-sky-400 font-medium">
                        Credit: ${Number(completedOrder.customerCreditBalance).toFixed(2)}
                      </span>
                    )}
                  </div>
                )}

                {/* Order Items */}
                <div>
                  <h3 className="font-semibold mb-2 text-gray-700 dark:text-gray-300">Items:</h3>
                  <div className="space-y-2">
                    {completedOrder.items.map((item: any, index: number) => (
                      <div key={index} className="flex justify-between text-sm">
                        <span className="text-gray-600 dark:text-gray-400 flex items-center gap-1.5">
                          {item.quantity}x
                          {item.isCombo && <span className="text-[9px] font-bold bg-purple-600 text-white px-1 py-0.5 rounded leading-none">✦</span>}
                          {item.name}
                        </span>
                        <span className="font-medium text-gray-900 dark:text-gray-100">
                          ${(item.price * item.quantity).toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* WiFi Tokens (if any) */}
                {completedOrder.wifiTokens && completedOrder.wifiTokens.length > 0 && (
                  <div className="bg-purple-50 dark:bg-purple-900/20 p-4 rounded-lg border-2 border-purple-200 dark:border-purple-700">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="font-semibold text-purple-700 dark:text-purple-300 flex items-center gap-2">
                        📶 WiFi Access Tokens
                      </h3>
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs text-green-600 dark:text-green-400 transition-opacity duration-700 ease-out ${copiedKind === 'wifi' && copiedVisible ? 'opacity-100' : 'opacity-0'}`}
                        >
                          ✅ Copied
                        </span>
                        <button
                          onClick={() => copyTokensToClipboard(completedOrder.wifiTokens.map((t: any) => t.tokenCode).filter(Boolean), 'wifi')}
                          className="text-xs px-2 py-1 rounded border border-purple-300 dark:border-purple-700 text-purple-700 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-900/40"
                        >
                          📋 Copy
                        </button>
                      </div>
                    </div>
                    {completedOrder.wifiTokens.map((token: any, index: number) => {
                      // Check if this token failed
                      const isError = token.success === false || token.error

                      if (isError) {
                        // Show error state
                        return (
                          <div key={index} className="mb-3 last:mb-0 bg-red-50 dark:bg-red-900/20 p-3 rounded border border-red-200 dark:border-red-800">
                            <div className="text-sm font-medium text-red-700 dark:text-red-300">
                              {token.itemName || token.packageName || 'WiFi Token'}
                            </div>
                            <div className="text-sm text-red-600 dark:text-red-400 mt-1">
                              ⚠️ {token.error || 'Token unavailable'}
                            </div>
                          </div>
                        )
                      }

                      // Show success state
                      return (
                        <div key={index} className="mb-3 last:mb-0 bg-white dark:bg-gray-800 p-3 rounded">
                          <div className="text-sm text-gray-600 dark:text-gray-400">{token.packageName}</div>
                          <div className="text-lg font-mono font-bold text-purple-600 dark:text-purple-400">
                            {token.tokenCode}
                          </div>
                          {token.duration && (
                            <div className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                              Duration: {formatDuration(token.duration)}
                            </div>
                          )}
                          {token.instructions && (
                            <div className="text-xs text-gray-600 dark:text-gray-400 mt-1 italic">
                              {token.instructions}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* R710 WiFi Tokens (if any) */}
                {completedOrder.r710Tokens && completedOrder.r710Tokens.length > 0 && (
                  <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-lg border-2 border-blue-200 dark:border-blue-700">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="font-semibold text-blue-700 dark:text-blue-300 flex items-center gap-2">
                        📶 R710 WiFi Access
                      </h3>
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs text-green-600 dark:text-green-400 transition-opacity duration-700 ease-out ${copiedKind === 'r710' && copiedVisible ? 'opacity-100' : 'opacity-0'}`}
                        >
                          ✅ Copied
                        </span>
                        <button
                          onClick={() => copyTokensToClipboard(completedOrder.r710Tokens.map((t: any) => t.password).filter(Boolean), 'r710')}
                          className="text-xs px-2 py-1 rounded border border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40"
                        >
                          📋 Copy
                        </button>
                      </div>
                    </div>
                    {completedOrder.r710Tokens.map((token: any, index: number) => {
                      // Check if this token failed
                      const isError = token.success === false || token.error

                      if (isError) {
                        // Show error state
                        return (
                          <div key={index} className="mb-3 last:mb-0 bg-red-50 dark:bg-red-900/20 p-3 rounded border border-red-200 dark:border-red-800">
                            <div className="text-sm font-medium text-red-700 dark:text-red-300">
                              {token.itemName || token.packageName || 'R710 WiFi Token'}
                            </div>
                            <div className="text-sm text-red-600 dark:text-red-400 mt-1">
                              ⚠️ {token.error || 'Token unavailable'}
                            </div>
                          </div>
                        )
                      }

                      // Show success state
                      return (
                        <div key={index} className="mb-3 last:mb-0 bg-white dark:bg-gray-800 p-3 rounded">
                          <div className="text-sm text-gray-600 dark:text-gray-400">{token.packageName}</div>
                          <div className="text-lg font-mono font-bold text-blue-600 dark:text-blue-400">
                            {token.password}
                          </div>
                          {token.durationValue && token.durationUnit && (
                            <div className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                              Duration: {token.durationValue} {token.durationUnit.split('_')[1] || token.durationUnit}
                            </div>
                          )}
                          {token.ssid && (
                            <div className="text-xs text-gray-600 dark:text-gray-400 mt-1 italic">
                              Connect to WiFi "{token.ssid}" and use password above to log in
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Total */}
                <div className="border-t border-gray-200 dark:border-gray-700 pt-3">
                  {/* Meal program payment breakdown */}
                  {completedOrder.attributes?.mealProgram && (
                    <div className="mb-2 p-2 bg-amber-50 dark:bg-amber-900/20 rounded-lg border border-amber-200 dark:border-amber-700 text-sm space-y-1">
                      <div className="font-semibold text-amber-700 dark:text-amber-400 text-xs uppercase tracking-wide mb-1">🍱 Meal Program Payment</div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Expense account (subsidy):</span>
                        <span className="text-green-600 dark:text-green-400 font-medium">−${Number(completedOrder.attributes.expenseAmount).toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">Cash collected:</span>
                        <span className="text-gray-900 dark:text-gray-100 font-medium">${Number(completedOrder.attributes.cashAmount).toFixed(2)}</span>
                      </div>
                      {completedOrder.attributes.participantName && (
                        <div className="text-xs text-gray-500 dark:text-gray-400 pt-1 border-t border-amber-200 dark:border-amber-700">
                          Participant: {completedOrder.attributes.participantName}
                        </div>
                      )}
                    </div>
                  )}
                  {completedOrder.discountAmount && Number(completedOrder.discountAmount) > 0 && (
                    <>
                      <div className="flex justify-between text-sm mb-1">
                        <span className="text-gray-600 dark:text-gray-400">Subtotal:</span>
                        <span className="text-gray-900 dark:text-gray-100">${Number(completedOrder.subtotal).toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-sm text-green-700 dark:text-green-400 mb-1">
                        <span>🎁 Reward Applied:</span>
                        <span>-${Number(completedOrder.discountAmount).toFixed(2)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-lg font-bold">
                    <span className="text-gray-700 dark:text-gray-300">Total:</span>
                    <span className="text-gray-900 dark:text-gray-100">${Number(completedOrder.total).toFixed(2)}</span>
                  </div>
                  {completedOrder.paymentMethod === 'ECOCASH' && (
                    <>
                      {/* C1 — when credit was also applied, show the EcoCash-charged sub-amount */}
                      {completedOrder.creditPayment && completedOrder.ecocashBase != null && (
                        <div className="flex justify-between text-sm mt-1">
                          <span className="text-gray-600 dark:text-gray-400">EcoCash charged:</span>
                          <span className="text-gray-900 dark:text-gray-100">${Number(completedOrder.ecocashBase).toFixed(2)}</span>
                        </div>
                      )}
                      {completedOrder.ecocashFeeAmount > 0 && (
                        <div className="flex justify-between text-sm mt-1">
                          <span className="text-gray-600 dark:text-gray-400">EcoCash Fee:</span>
                          <span className="text-gray-900 dark:text-gray-100">${Number(completedOrder.ecocashFeeAmount).toFixed(2)}</span>
                        </div>
                      )}
                      {/* C2 — EcoCash total = ecoBase + fee; C3 — hide "Total Charged" for split orders */}
                      {completedOrder.ecocashFeeAmount > 0 && !completedOrder.creditPayment && (
                        <div className="flex justify-between text-sm font-bold">
                          <span className="text-gray-600 dark:text-gray-400">Total Charged:</span>
                          <span className="text-gray-900 dark:text-gray-100">${(Number(completedOrder.total) + Number(completedOrder.ecocashFeeAmount)).toFixed(2)}</span>
                        </div>
                      )}
                      {completedOrder.ecocashFeeAmount > 0 && completedOrder.creditPayment && (
                        <div className="flex justify-between text-sm font-bold">
                          <span className="text-gray-600 dark:text-gray-400">EcoCash Total:</span>
                          <span className="text-gray-900 dark:text-gray-100">${(Number(completedOrder.ecocashBase ?? 0) + Number(completedOrder.ecocashFeeAmount)).toFixed(2)}</span>
                        </div>
                      )}
                      {completedOrder.ecocashTransactionCode && (
                        <div className="flex justify-between text-sm mt-1">
                          <span className="text-gray-600 dark:text-gray-400">EcoCash Ref:</span>
                          <span className="text-gray-900 dark:text-gray-100 font-mono">{completedOrder.ecocashTransactionCode}</span>
                        </div>
                      )}
                    </>
                  )}
                  {(completedOrder.paymentMethod === 'CASH' || completedOrder.paymentMethod === 'EXPENSE_ACCOUNT') && completedOrder.amountReceived > 0 && (
                    <>
                      <div className="flex justify-between text-sm mt-1">
                        <span className="text-gray-600 dark:text-gray-400">Received:</span>
                        <span className="text-gray-900 dark:text-gray-100">${Number(completedOrder.amountReceived).toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-sm font-medium">
                        <span className="text-gray-600 dark:text-gray-400">Change:</span>
                        <span className="text-green-600 dark:text-green-400">${Number(completedOrder.change).toFixed(2)}</span>
                      </div>
                    </>
                  )}
                  {completedOrder.paymentMethod === 'ON_DELIVERY' && (
                    <div className="mt-2 p-3 bg-sky-50 dark:bg-sky-900/30 border border-sky-300 dark:border-sky-600 rounded-lg">
                      <div className="flex justify-between font-bold text-sky-800 dark:text-sky-200">
                        <span>🛵 Collect on Delivery:</span>
                        <span>${Number(completedOrder.total).toFixed(2)}</span>
                      </div>
                    </div>
                  )}
                  {completedOrder.paymentMethod === 'ON_PICKUP' && (
                    <div className="mt-2 p-3 bg-sky-50 dark:bg-sky-900/30 border border-sky-300 dark:border-sky-600 rounded-lg">
                      <div className="flex justify-between font-bold text-sky-800 dark:text-sky-200">
                        <span>🛍️ Collect on Pickup:</span>
                        <span>${Number(completedOrder.total).toFixed(2)}</span>
                      </div>
                    </div>
                  )}

                  {/* Credit payment section */}
                  {completedOrder.creditPayment && (
                    <div className="mt-3 p-3 bg-sky-50 dark:bg-sky-900/20 border border-sky-200 dark:border-sky-700 rounded-lg text-sm space-y-1">
                      <div className="font-semibold text-sky-700 dark:text-sky-300 text-xs uppercase tracking-wide mb-1">💳 Credit Payment</div>
                      <div className="flex justify-between text-gray-600 dark:text-gray-400">
                        <span>Opening balance:</span>
                        <span>${Number(completedOrder.creditPayment.openingBalance).toFixed(2)}</span>
                      </div>
                      {Number(completedOrder.creditPayment.creditUsed) > 0 && (
                        <div className="flex justify-between text-sky-700 dark:text-sky-300">
                          <span>Credit applied:</span>
                          <span className="font-semibold">−${Number(completedOrder.creditPayment.creditUsed).toFixed(2)}</span>
                        </div>
                      )}
                      {completedOrder.creditPayment.changeToCredit && (
                        <div className="flex justify-between text-green-600 dark:text-green-400">
                          <span>Change saved to credit:</span>
                          <span className="font-semibold">+${Number(completedOrder.creditPayment.changeToCredit).toFixed(2)}</span>
                        </div>
                      )}
                      <div className="flex justify-between font-semibold border-t border-sky-200 dark:border-sky-700 pt-1">
                        <span>Remaining balance:</span>
                        <span>${Number(completedOrder.creditPayment.closingBalance).toFixed(2)}</span>
                      </div>
                      {Number(completedOrder.creditPayment.creditUsed) >= Number(completedOrder.total) && (
                        <div className="text-center font-bold text-green-600 dark:text-green-400 text-base tracking-widest pt-1">
                          ✅ PAID
                        </div>
                      )}
                    </div>
                  )}
                </div>

              </div>
            </div>
            <div className="px-6 pb-6 pt-3 space-y-2 flex-shrink-0 border-t border-gray-200 dark:border-gray-700">
                {/* Print Button */}
                <button
                  onClick={() => {
                    if (currentBusiness || businessDetails) {
                      printInFlightRef.current = false // reset guard so manual click always works
                      const receiptData = buildReceiptDataFromCompletedOrder(completedOrder, businessDetails || currentBusiness)
                      handlePrintReceipt(receiptData)
                    }
                  }}
                  className="w-full py-3 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 transition-colors flex items-center justify-center gap-2"
                >
                  🖨️ Print Receipt
                </button>

                {/* Copy Full Receipt — same content as what prints, as plain
                    text, for pasting into an email to the customer. */}
                <button
                  onClick={copyFullReceiptToClipboard}
                  className="w-full py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 font-medium rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors flex items-center justify-center gap-2"
                >
                  {copiedKind === 'receipt' && copiedVisible ? '✅ Copied — paste into an email' : '📋 Copy Full Receipt'}
                </button>

                {/* Cancel Order Button — hidden for orders with WiFi tokens */}
                {(completedOrder?.wifiTokens?.length > 0 || completedOrder?.r710Tokens?.length > 0) ? (
                  <p className="w-full py-2 text-center text-xs text-gray-400 border border-gray-200 rounded-lg">
                    📶 Orders with WiFi tokens cannot be cancelled
                  </p>
                ) : (
                  <button
                    onClick={() => {
                      if (!completedOrder?.orderId) return
                      const _isEco = (completedOrder.paymentMethod || '').toUpperCase() === 'ECOCASH'
                      const _fee = completedOrder.ecocashFeeAmount ?? 0
                      setCancelTarget({
                        orderId: completedOrder.orderId,
                        orderNumber: completedOrder.orderNumber,
                        totalAmount: completedOrder.total,
                        paymentMethod: completedOrder.paymentMethod,
                        createdAt: new Date().toISOString(),
                        isEcocash: _isEco,
                        grossAmount: _isEco ? completedOrder.total : undefined,
                        feeDeducted: _isEco ? _fee : undefined,
                        refundAmount: _isEco ? completedOrder.total - _fee : completedOrder.total,
                      })
                      setShowCancelModal(true)
                    }}
                    className="w-full py-2 text-red-600 border border-red-300 font-medium rounded-lg hover:bg-red-50 transition-colors"
                  >
                    Cancel Order
                  </button>
                )}

                {/* Close Button */}
                <button
                  onClick={() => {
                    setShowReceiptModal(false)
                    setCompletedOrder(null)
                    // Reset auto-print tracker for next order
                    autoPrintedOrderRef.current = null
                  }}
                  className="w-full py-3 bg-gray-500 text-white font-medium rounded-lg hover:bg-gray-600 transition-colors"
                >
                  Close
                </button>
            </div>
          </div>
        </div>
      )}

      {/* Manager Override Modal — order cancellation */}
      {showCancelModal && cancelTarget && (
        <ManagerOverrideModal
          order={cancelTarget}
          businessId={currentBusinessId || ''}
          onApproved={async (managerId, _managerName, finalRefundAmount, staffReason) => {
            try {
              const res = await fetch(`/api/orders/${cancelTarget.orderId}/cancel`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ managerId, staffReason, finalRefundAmount, businessId: currentBusinessId }),
              })
              const data = await res.json()
              if (!res.ok) {
                toast.error(data.error || 'Could not cancel order')
                return
              }
              setShowCancelModal(false)
              setShowReceiptModal(false)
              setCompletedOrder(null)
              setCancelTarget(null)
              autoPrintedOrderRef.current = null
              sendToDisplay('ORDER_CANCELLED', {
                orderNumber: data.orderNumber,
                grossAmount: data.grossAmount,
                feeDeducted: data.feeDeducted,
                refundAmount: data.refundAmount,
                isEcocash: data.isEcocash,
                subtotal: 0, tax: 0, total: 0,
              })
            } catch {
              toast.error('Connection error — please try again')
            }
          }}
          onAborted={() => setShowCancelModal(false)}
        />
      )}

      {/* POS Quick-Edit Mode (MBM-290) dialogs — menuItems mixes real BusinessProducts
          (id === product id) with barcode-scanned inventory items merged in from Add
          Stock (id === `inv_${rawId}`, see the inventoryItems map above) — the same
          `inv_` prefix convention used everywhere else in this app is the only
          reliable signal for which endpoint a given item's id actually belongs to. */}
      {quickEditItem && quickEditMode === 'image' && (() => {
        const isBarcodeItem = quickEditItem.id.startsWith('inv_')
        const rawId = isBarcodeItem ? quickEditItem.id.slice(4) : quickEditItem.id
        return (
          <ImageUploadDialog
            businessId={currentBusinessId || ''}
            itemId={rawId}
            itemName={quickEditItem.name}
            sourceTable={isBarcodeItem ? 'BARCODE_ITEM' : 'BUSINESS_PRODUCT'}
            currentImageUrl={quickEditItem.imageUrl ?? null}
            onClose={() => setQuickEditItem(null)}
            onSaved={newImageUrl => {
              setMenuItems(prev => prev.map(m => m.id === quickEditItem.id ? { ...m, imageUrl: newImageUrl } : m))
              setQuickEditItem(null)
            }}
          />
        )
      })()}
      {quickEditItem && quickEditMode === 'price' && (() => {
        const isBarcodeItem = quickEditItem.id.startsWith('inv_')
        const rawId = isBarcodeItem ? quickEditItem.id.slice(4) : quickEditItem.id
        return (
          <PriceEditDialog
            businessId={currentBusinessId || ''}
            itemId={rawId}
            itemName={quickEditItem.name}
            sourceTable={isBarcodeItem ? 'BARCODE_ITEM' : 'BUSINESS_PRODUCT'}
            currentPrice={quickEditItem.price}
            onClose={() => setQuickEditItem(null)}
            onSaved={newPrice => {
              setMenuItems(prev => prev.map(m => m.id === quickEditItem.id ? { ...m, price: newPrice } : m))
              setQuickEditItem(null)
            }}
          />
        )
      })()}

      {/* MBM-329 — free sample modals */}
      {showGiveSample && currentBusinessId && (
        <GiveSampleModal
          businessId={currentBusinessId}
          customer={selectedCustomer}
          onCustomerSelected={selectSampleCustomer}
          businessName={currentBusiness?.businessName || undefined}
          businessPhone={currentBusiness?.phone || undefined}
          products={sampleProducts}
          onClose={() => setShowGiveSample(false)}
          onConfirm={sample => { setPendingSample(sample); setShowGiveSample(false) }}
        />
      )}
      {redeemSampleCode !== null && currentBusinessId && (
        <RedeemSampleModal
          businessId={currentBusinessId}
          initialCode={redeemSampleCode}
          onClose={() => setRedeemSampleCode(null)}
          onValidated={handleSampleOfferValidated}
          onRegularSale={handleRedeemedOfferRegularSale}
        />
      )}
      {sampleSubTarget && (
        <SampleSubstituteModal
          lineRole={sampleSubTarget.lineRole}
          originalName={sampleSubTarget.originalName}
          products={(sampleSubTarget.lineRole === 'FREE' ? filterAllowedFreeItems(sampleProducts, sampleFreeConfig.ids, sampleFreeConfig.maxPrice) : sampleProducts)
            .filter(p => p.id !== sampleSubTarget.originalProductId && p.isAvailable !== false)}
          onClose={() => setSampleSubTarget(null)}
          onApply={product => applySampleSubstitution(sampleSubTarget, product)}
        />
      )}

      {/* Unified Receipt Preview Modal */}
      <UnifiedReceiptPreviewModal
        isOpen={showReceiptPreview}
        extraEscPosJobs={[...pendingDeliveryEscPos, ...pendingSampleEscPos]}
        printOnly={pendingSampleEscPos.length > 0 ? {
          label: 'Print sample receipt only',
          print: async (printerId) => {
            if (await printSampleSlips(printerId, false)) toast.push('Sample receipt sent to printer.')
          },
        } : undefined}
        onClose={() => {
          setShowReceiptPreview(false)
          setPendingReceiptData(null)
        }}
        receiptData={pendingReceiptData}
        businessType="restaurant"
        onPrintConfirm={async (options) => {
          if (!pendingReceiptData) return

          // Guard against duplicate calls
          if (printInFlightRef.current) {
            console.log('⚠️ [Restaurant POS] onPrintConfirm: Print already in progress, ignoring')
            return
          }

          printInFlightRef.current = true
          console.log('🖨️ [Restaurant POS] onPrintConfirm starting at:', new Date().toISOString())
          console.log('   Options:', JSON.stringify(options))

          try {
            await ReceiptPrintManager.printReceipt(pendingReceiptData, 'restaurant', {
              ...options,
              autoPrint: true,
              onSuccess: (jobId, receiptType) => {
                toast.push(`${receiptType} receipt sent to printer`)
              },
              onError: (error, receiptType) => {
                toast.error(`Error: ${error.message}`)
              }
            })

            console.log('✅ [Restaurant POS] onPrintConfirm completed successfully')

            // After standard receipts: print delivery kitchen + customer copies
            if (completedOrder?.orderType === 'delivery' && completedOrder?.orderId && options.printerId && currentBusinessId) {
              const biz = businessDetails || currentBusiness
              const _cp = completedOrder.creditPayment
              const deliveryPrintData: DeliveryReceiptData = {
                businessName: biz?.businessName || pendingReceiptData?.businessName || '',
                businessAddress: biz?.address || pendingReceiptData?.businessAddress || undefined,
                businessPhone: biz?.phone || pendingReceiptData?.businessPhone || undefined,
                orderNumber: completedOrder.orderNumber,
                orderId: completedOrder.orderId,
                customerName: completedOrder.customerName || '',
                customerPhone: completedOrder.customerPhone || undefined,
                items: completedOrder.items.map((i: any) => ({ name: i.name, quantity: i.quantity })),
                deliveryNote: completedOrder.deliveryNote,
                transactionDate: new Date(),
                orderTotal: completedOrder.total,
                openingCreditBalance: _cp ? Number(_cp.openingBalance) : undefined,
                creditUsed: _cp && Number(_cp.creditUsed) > 0 ? Number(_cp.creditUsed) : undefined,
                creditBalance: _cp ? Number(_cp.closingBalance) : undefined,
                paymentMode: _cp
                  ? (Number(_cp.creditUsed) >= Number(completedOrder.total) ? 'PREPAID'
                    : Number(_cp.creditUsed) > 0 ? 'PARTIAL' : 'ON_DELIVERY')
                  : undefined,
              }
              const toB64 = (s: string) => {
                const bytes = new Uint8Array(s.length)
                for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff
                let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b) }); return btoa(bin)
              }
              const kitchenEsc = generateDeliveryKitchenReceipt(deliveryPrintData)
              const customerEsc = generateDeliveryCustomerReceipt(deliveryPrintData)
              ;(async () => {
                const printDelivery = (rawEscPos: string) => fetch('/api/print/receipt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ printerId: options.printerId, businessId: currentBusinessId, businessType: 'restaurant', rawEscPos }) })
                try { await printDelivery(toB64(kitchenEsc)) } catch { /* non-critical */ }
                await new Promise(r => setTimeout(r, 2000))
                try { await printDelivery(toB64(customerEsc)) } catch { /* non-critical */ }
              })()
            }

            // MBM-329 — sample receipt (network printer path; USB/QZ print it via extraEscPosJobs)
            if (options.printerId) await printSampleSlips(options.printerId)

            // Close preview and completed order modal
            setShowReceiptPreview(false)
            setPendingReceiptData(null)
            setPendingDeliveryEscPos([])
            setShowReceiptModal(false)
            setCompletedOrder(null)
            // Reset auto-print tracker for next order
            autoPrintedOrderRef.current = null

          } catch (error: any) {
            toast.error(`Print error: ${error.message}`)
          } finally {
            printInFlightRef.current = false
          }
        }}
      />

      {/* Meal Program Details Modal */}
      {showMealProgramDetails && currentBusinessId && dailySales?.expenseAccountSales && (
        <MealProgramDetailsModal
          businessId={currentBusinessId}
          businessDayStart={dailySales.businessDay.start}
          businessDayEnd={dailySales.businessDay.end}
          date={dailySales.businessDay.date}
          summary={dailySales.expenseAccountSales}
          onClose={() => setShowMealProgramDetails(false)}
        />
      )}

      {/* Bulk Stock Panel */}
      {showBulkStockPanel && currentBusiness && (
        <BulkStockPanel
          businessId={currentBusiness.businessId}
          businessName={currentBusiness.businessName}
          businessType={currentBusiness.businessType}
          onClose={() => setShowBulkStockPanel(false)}
        />
      )}
    </BusinessTypeRoute>
  )
}