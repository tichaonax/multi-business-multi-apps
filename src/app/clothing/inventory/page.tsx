"use client"

import { useState, useEffect, useRef, Suspense } from 'react'
import { BusinessTypeRedirect } from '@/components/business-type-redirect'
import { useSearchParams } from 'next/navigation'
import { BusinessTypeRoute } from '@/components/auth/business-type-route'
import { ContentLayout } from '@/components/layout/content-layout'
import { BusinessProvider } from '@/components/universal'
import { useAlert, useConfirm } from '@/components/ui/confirm-modal'
import {
  UniversalInventoryGrid,
  UniversalInventoryForm,
  UniversalStockMovements,
  UniversalLowStockAlerts,
  UniversalInventoryStats
} from '@/components/universal/inventory'
import { useSession } from 'next-auth/react'
import { useUserPermissions } from '@/hooks/use-user-permissions'
import { useRouter } from 'next/navigation'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useGlobalCart } from '@/contexts/global-cart-context'
import { useToastContext } from '@/components/ui/toast'
import { BulkPrintModal } from '@/components/clothing/bulk-print-modal'
import { AddStockPanel } from '@/components/clothing/add-stock-panel'
import { BulkStockPanel } from '@/components/inventory/bulk-stock-panel'
import { StockTakeReportsList } from '@/components/inventory/stock-take-reports-list'
import { ZeroOutInventoryModal } from '@/components/inventory/zero-out-inventory-modal'
import { ItemInsightsPanel } from '@/components/inventory/item-insights-panel'
import { InventoryActivityReportModal } from '@/components/inventory/inventory-activity-report-modal'
import { MergeInventoryModal } from '@/components/inventory/merge-inventory-modal'
import { ModalPortal } from '@/components/ui/modal-portal'
import { CollapsibleSection } from '@/components/ui/collapsible-section'
import { Pagination } from '@/components/ui/pagination'
import { usePageSize, PAGE_SIZE_OPTIONS } from '@/hooks/use-page-size-preference'

// ── Transfer History Panel ──────────────────────────────────────────────────

function TransferHistoryPanel({ businessId, businessName }: { businessId: string; businessName: string }) {
  const [transfers, setTransfers] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  // MBM-367: pages, in the Items format
  const [page, setPage] = useState(1)
  const { pageSize, setPageSize, isOverridden: pageSizeOverridden, resetToDefault: resetPageSize } = usePageSize()
  const totalPages = Math.max(1, Math.ceil(transfers.length / pageSize))
  const currentPage = Math.min(page, totalPages)

  useEffect(() => {
    fetch(`/api/inventory/transfer?businessId=${businessId}`)
      .then(r => r.json())
      .then(data => setTransfers(data.data || []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [businessId])

  if (loading) return <div className="p-8 text-center text-gray-500">Loading transfer history...</div>
  if (transfers.length === 0) return <div className="p-8 text-center text-gray-500">No transfer history found for this business.</div>

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">Transfer History</h3>
      <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 dark:bg-gray-700/50">
            <tr>
              <th className="px-4 py-3 text-left">Date</th>
              <th className="px-4 py-3 text-left">Direction</th>
              <th className="px-4 py-3 text-left">Other Business</th>
              <th className="px-4 py-3 text-right">Bales</th>
              <th className="px-4 py-3 text-right">Items</th>
              <th className="px-4 py-3 text-right">Stock Value</th>
              <th className="px-4 py-3 text-left">Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
            {transfers.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((t: any) => {
              const isOut = t.sourceBusinessId === businessId
              const other = isOut ? t.targetBusiness?.businessName : t.sourceBusiness?.businessName
              const totalItems = (t.items || []).reduce((s: number, i: any) => s + i.quantity, 0)
              const stockValue = (t.items || []).reduce((s: number, i: any) => s + i.quantity * Number(isOut ? i.sourcePrice : i.targetPrice), 0)
              return (
                <tr key={t.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-3 text-gray-900 dark:text-gray-100 whitespace-nowrap">
                    {new Date(t.transferDate || t.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${isOut ? 'bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-200' : 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200'}`}>
                      {isOut ? '↑ OUT' : '↓ IN'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-gray-900 dark:text-gray-100">{other || '—'}</td>
                  <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">{(t.items || []).filter((i: any) => i.baleId).length}</td>
                  <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">{totalItems}</td>
                  <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">${stockValue.toFixed(2)}</td>
                  <td className="px-4 py-3 text-gray-500 dark:text-gray-400 max-w-xs truncate">{t.notes || '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Pagination
        currentPage={currentPage}
        totalPages={totalPages}
        totalItems={transfers.length}
        pageSize={pageSize}
        onPageChange={setPage}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        onPageSizeChange={(n: number) => { setPageSize(n); setPage(1) }}
        isPageSizeOverridden={pageSizeOverridden}
        onResetPageSize={resetPageSize}
      />
    </div>
  )
}

function ClothingInventoryContent() {
  const [activeTab, setActiveTab] = useState<'overview' | 'inventory' | 'bales' | 'movements' | 'alerts' | 'reports' | 'transfers'>('overview')
  const [showAddForm, setShowAddForm] = useState(false)
  const [selectedItem, setSelectedItem] = useState<any>(null)
  // Set when a report page's edit link included `?returnTo=` — see the
  // productId effect below and closeEditForm().
  const [editReturnTo, setEditReturnTo] = useState<string | null>(null)
  const [showViewModal, setShowViewModal] = useState(false)
  const [selectedDepartment, setSelectedDepartment] = useState('')
  const [selectedCondition, setSelectedCondition] = useState<'all' | 'NEW' | 'USED'>('all')
  const [stats, setStats] = useState<any>(null)
  const [isSeeding, setIsSeeding] = useState(false)
  const [hasSeededProducts, setHasSeededProducts] = useState(false)
  const [checkingSeedStatus, setCheckingSeedStatus] = useState(true)
  const [refreshKey, setRefreshKey] = useState(0)
  const [bogoPromotion, setBogoPromotion] = useState<any>(null)
  const [bogoLoading, setBogoLoading] = useState(false)
  // Bale state
  const [bales, setBales] = useState<any[]>([])
  const [baleCategories, setBaleCategories] = useState<any[]>([])
  const [balesLoading, setBalesLoading] = useState(false)
  const [showBaleForm, setShowBaleForm] = useState(false)
  const [showCategoryForm, setShowCategoryForm] = useState(false)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [categorySearch, setCategorySearch] = useState('')
  const [categoryDropdownOpen, setCategoryDropdownOpen] = useState(false)
  const categoryDropdownRef = useRef<HTMLDivElement>(null)
  const [baleForm, setBaleForm] = useState({
    categoryId: '',
    batchNumber: '',
    itemCount: '',
    unitPrice: '',
    costPrice: '',
    barcode: '',
    notes: ''
  })
  const [baleFormLoading, setBaleFormLoading] = useState(false)
  const [isLoadingProduct, setIsLoadingProduct] = useState(false)
  const [bogoHistoryBaleId, setBogoHistoryBaleId] = useState<string | null>(null)
  const [bogoHistory, setBogoHistory] = useState<any[]>([])
  const [bogoHistoryLoading, setBogoHistoryLoading] = useState(false)
  const [bulkPrintModal, setBulkPrintModal] = useState<{ baleId?: string; qty?: number; templateId?: string; compact?: boolean; productData?: any } | null>(null)
  const [labelCount, setLabelCount] = useState('5')
  const [showDepartments, setShowDepartments] = useState(false)
  const [hideZeroStock, setHideZeroStock] = useState(true)
  const [showAddStockPanel, setShowAddStockPanel] = useState<'bale' | 'product' | false>(false)
  const [showBulkStockPanel, setShowBulkStockPanel] = useState(false)
  const [bulkStockInitialMode, setBulkStockInitialMode] = useState<'bulkStock' | 'stockTake' | undefined>(undefined)
  const [selectedBaleIds, setSelectedBaleIds] = useState<Set<string>>(new Set())
  const [printHistoryBaleId, setPrintHistoryBaleId] = useState<string | null>(null)
  const [printHistoryBale, setPrintHistoryBale] = useState<any | null>(null)
  const [printHistory, setPrintHistory] = useState<any[]>([])
  const [printHistoryLoading, setPrintHistoryLoading] = useState(false)
  const [baleSearchTerm, setBaleSearchTerm] = useState('')
  const [balePage, setBalePage] = useState(1)
  const { pageSize: balePageSize, setPageSize: setBalePageSize, isOverridden: balePageSizeOverridden, resetToDefault: resetBalePageSize } = usePageSize()
  const [insightsTarget, setInsightsTarget] = useState<{ type: 'bale' | 'inventory'; id: string } | null>(null)
  const searchParams = useSearchParams()
  const customAlert = useAlert()
  const confirm = useConfirm()

  const { data: session, status } = useSession()
  const router = useRouter()
  const { permissions } = useUserPermissions()
  const { addToCart } = useGlobalCart()
  const { push: showToast } = useToastContext()

  const {
    currentBusiness,
    currentBusinessId,
    isAuthenticated,
    loading: businessLoading,
    businesses,
    isSystemAdmin,
    hasPermission,
  } = useBusinessPermissionsContext()
  const canAccessFinancialData = isSystemAdmin || hasPermission('canAccessFinancialData')
  const canZeroOut = isSystemAdmin || hasPermission('canZeroOutInventory') || (permissions?.canZeroOutInventory ?? false)
  const canManageInventory = isSystemAdmin || hasPermission('canManageInventory')
  const canViewInventoryReports = isSystemAdmin || hasPermission('canViewInventoryReports')
  const [zeroOutItem, setZeroOutItem] = useState<any>(null)
  const [showStockTakeReports, setShowStockTakeReports] = useState(false)
  const [showActivityReport, setShowActivityReport] = useState(false)
  const [reportItemId, setReportItemId] = useState<string | null>(null)
  const [reportItemName, setReportItemName] = useState('')
  const canMerge = isSystemAdmin || canManageInventory
  const [mergeMode, setMergeMode] = useState(false)
  const [selectedMergeItems, setSelectedMergeItems] = useState<Map<string, { id: string; name: string; sku: string | null; currentStock: number }>>(new Map())
  const [showMergeModal, setShowMergeModal] = useState(false)
  const [seedingCategories, setSeedingCategories] = useState(false)
  const [categoriesSeeded, setCategoriesSeeded] = useState(false)
  const [repairingDomains, setRepairingDomains] = useState(false)
  const [filterCount, setFilterCount] = useState<number | null>(null)
  // Domain/category edit for BarcodeInventoryItems (inv_ items)
  const [invEditItem, setInvEditItem] = useState<any>(null)
  const [invEditDomainId, setInvEditDomainId] = useState('')
  const [invEditCategoryId, setInvEditCategoryId] = useState('')
  const [invEditDomains, setInvEditDomains] = useState<any[]>([])
  const [invEditCategories, setInvEditCategories] = useState<any[]>([])
  const [invEditSaving, setInvEditSaving] = useState(false)

  useEffect(() => {
    fetch('/api/admin/seed-categories?businessType=clothing')
      .then(r => r.json())
      .then(d => { if (d.seeded) setCategoriesSeeded(true) })
      .catch(() => {})
  }, [])

  const handleSeedCategories = async () => {
    setSeedingCategories(true)
    try {
      const res = await fetch('/api/admin/seed-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessType: 'clothing' }),
      })
      const data = await res.json()
      if (data.success) {
        setCategoriesSeeded(true)
        await customAlert({ title: 'Seed Complete', description: `Created ${data.created} categories, skipped ${data.skipped} existing.` })
      } else {
        await customAlert({ title: 'Seed Failed', description: data.error || 'Unknown error' })
      }
    } catch {
      await customAlert({ title: 'Seed Failed', description: 'Network error' })
    } finally {
      setSeedingCategories(false)
    }
  }

  // MBM-345: a report's item row links here with ?viewItem=<id>&returnTo=<report>
  // — opens the same View Details as the item's menu; closing it goes back
  const [viewReturnTo, setViewReturnTo] = useState<string | null>(null)
  useEffect(() => {
    const viewItem = searchParams?.get('viewItem')
    if (!viewItem || !currentBusinessId) return
    setViewReturnTo(searchParams?.get('returnTo') || null)
    fetch(`/api/inventory/${currentBusinessId}/items/${encodeURIComponent(viewItem)}`)
      .then(res => res.json())
      .then(data => {
        if (data.success && data.data) {
          setSelectedItem(data.data)
          setShowViewModal(true)
        } else {
          showToast('Could not open that item — it may have been deleted.', { type: 'error' })
        }
      })
      .catch(() => showToast('Could not open that item — it may have been deleted.', { type: 'error' }))
    router.replace('/clothing/inventory', { scroll: false })
  }, [searchParams, currentBusinessId, router])
  // MBM-355: going on from View Details (Edit / Insights / Activity) still
  // ends back on the report that opened it
  const backToReport = () => {
    if (!viewReturnTo) return
    const to = viewReturnTo
    setViewReturnTo(null)
    router.push(to)
  }
  const closeViewModal = () => {
    setShowViewModal(false)
    setSelectedItem(null)
    backToReport()
  }

  // Handle productId from URL parameters
  useEffect(() => {
    const productId = searchParams?.get('productId')
    if (productId && currentBusinessId) {
      const returnTo = searchParams?.get('returnTo')
      if (returnTo) setEditReturnTo(returnTo)
      setIsLoadingProduct(true)
      fetch(`/api/inventory/${currentBusinessId}/items/${productId}`)
        .then(res => res.json())
        .then(data => {
          if (data.success && data.data) {
            setSelectedItem(data.data)
            setShowAddForm(true)
            setActiveTab('inventory')
            router.replace('/clothing/inventory', { scroll: false })
            setTimeout(() => setIsLoadingProduct(false), 800)
          } else {
            showToast('Could not open that item for editing — it may have been deleted.', { type: 'error' })
            setIsLoadingProduct(false)
            router.replace('/clothing/inventory', { scroll: false })
          }
        })
        .catch(err => {
          console.error('Failed to load product:', err)
          showToast('Could not open that item for editing — it may have been deleted.', { type: 'error' })
          setIsLoadingProduct(false)
          router.replace('/clothing/inventory', { scroll: false })
        })
    }
  }, [searchParams, currentBusinessId, router])

  // Handle tab param from URL (e.g. returning from barcode printing or nav menu)
  useEffect(() => {
    const tabParam = searchParams?.get('tab')
    if (tabParam && ['overview', 'inventory', 'bales', 'movements', 'alerts', 'reports', 'transfers'].includes(tabParam)) {
      setActiveTab(tabParam as typeof activeTab)
    }
    if (searchParams?.get('bulkStock') === '1') setShowBulkStockPanel(true)
  }, [searchParams])

  // Fetch BOGO promotion status
  const fetchBogo = async () => {
    if (!currentBusinessId) return
    try {
      const response = await fetch(`/api/promotions/bogo?businessId=${currentBusinessId}`)
      const data = await response.json()
      if (data.success) {
        setBogoPromotion(data.data)
      }
    } catch (error) {
      console.error('Error fetching BOGO:', error)
    }
  }

  const handleBogoToggle = async () => {
    if (!currentBusinessId) return
    setBogoLoading(true)
    try {
      if (bogoPromotion) {
        // Toggle existing
        await fetch('/api/promotions/bogo', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ businessId: currentBusinessId, isActive: !bogoPromotion.isActive })
        })
      } else {
        // Create new
        await fetch('/api/promotions/bogo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ businessId: currentBusinessId, bogoRatio: '1+1', isActive: true })
        })
      }
      await fetchBogo()
    } catch (error) {
      console.error('Error toggling BOGO:', error)
    } finally {
      setBogoLoading(false)
    }
  }

  const handleBogoRatioChange = async (ratio: '1+1' | '1+2') => {
    if (!currentBusinessId) return
    setBogoLoading(true)
    try {
      await fetch('/api/promotions/bogo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId: currentBusinessId, bogoRatio: ratio, isActive: bogoPromotion?.isActive ?? true })
      })
      await fetchBogo()
    } catch (error) {
      console.error('Error changing BOGO ratio:', error)
    } finally {
      setBogoLoading(false)
    }
  }

  // Fetch bales for this business
  const fetchBales = async () => {
    if (!currentBusinessId) return
    setBalesLoading(true)
    try {
      const response = await fetch(`/api/clothing/bales?businessId=${currentBusinessId}`)
      const data = await response.json()
      if (data.success) setBales(data.data)
    } catch (error) {
      console.error('Error fetching bales:', error)
    } finally {
      setBalesLoading(false)
    }
  }

  // Fetch bale categories
  const fetchBaleCategories = async () => {
    try {
      const response = await fetch('/api/clothing/bale-categories')
      const data = await response.json()
      if (data.success) setBaleCategories(data.data)
    } catch (error) {
      console.error('Error fetching bale categories:', error)
    }
  }

  // Register a new bale
  const handleBaleSubmit = async () => {
    if (!currentBusinessId) {
      showToast('No business selected', { type: 'error' })
      return
    }
    if (!baleForm.categoryId || !baleForm.itemCount || !baleForm.unitPrice || !baleForm.costPrice) {
      showToast('Category, item count, unit price, and bale cost are required', { type: 'error' })
      return
    }
    setBaleFormLoading(true)
    try {
      const response = await fetch('/api/clothing/bales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId: currentBusinessId,
          categoryId: baleForm.categoryId,
          ...(baleForm.batchNumber.trim() ? { batchNumber: baleForm.batchNumber.trim() } : {}),
          itemCount: Number(baleForm.itemCount),
          unitPrice: Number(baleForm.unitPrice),
          costPrice: Number(baleForm.costPrice),
          barcode: baleForm.barcode.trim() || undefined,
          notes: baleForm.notes.trim() || undefined
        })
      })
      const data = await response.json()
      if (data.success) {
        showToast(`Bale ${data.data.batchNumber} registered (${data.data.itemCount} items)`, { type: 'success' })
        setBaleForm({ categoryId: '', batchNumber: '', itemCount: '', unitPrice: '', costPrice: '', barcode: '', notes: '' })
        setCategorySearch('')
        setShowBaleForm(false)
        fetchBales()
      } else {
        showToast(data.error || 'Failed to register bale', { type: 'error' })
      }
    } catch (error: any) {
      console.error('Bale registration error:', error)
      showToast(error.message || 'Failed to register bale', { type: 'error' })
    } finally {
      setBaleFormLoading(false)
    }
  }

  // Register bale then open print modal
  const handleBaleSubmitAndPrint = async () => {
    if (!currentBusinessId) {
      showToast('No business selected', { type: 'error' })
      return
    }
    if (!baleForm.categoryId || !baleForm.itemCount || !baleForm.unitPrice || !baleForm.costPrice) {
      showToast('Category, item count, unit price, and bale cost are required', { type: 'error' })
      return
    }
    setBaleFormLoading(true)
    try {
      const response = await fetch('/api/clothing/bales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId: currentBusinessId,
          categoryId: baleForm.categoryId,
          ...(baleForm.batchNumber.trim() ? { batchNumber: baleForm.batchNumber.trim() } : {}),
          itemCount: Number(baleForm.itemCount),
          unitPrice: Number(baleForm.unitPrice),
          costPrice: Number(baleForm.costPrice),
          barcode: baleForm.barcode.trim() || undefined,
          notes: baleForm.notes.trim() || undefined
        })
      })
      const data = await response.json()
      if (data.success) {
        showToast(`Bale ${data.data.batchNumber} registered`, { type: 'success' })
        const qty = parseInt(labelCount) || 5
        setBaleForm({ categoryId: '', batchNumber: '', itemCount: '', unitPrice: '', costPrice: '', barcode: '', notes: '' })
        setLabelCount('5')
        setCategorySearch('')
        setShowBaleForm(false)
        fetchBales()
        setBulkPrintModal({ baleId: data.data.id, qty })
      } else {
        showToast(data.error || 'Failed to register bale', { type: 'error' })
      }
    } catch (error: any) {
      showToast(error.message || 'Failed to register bale', { type: 'error' })
    } finally {
      setBaleFormLoading(false)
    }
  }

  // Open compact print modal for an existing bale row
  const openPrintModal = (bale: any) => {
    setBulkPrintModal({ baleId: bale.id, compact: true })
  }

  // Open print history modal for a bale
  const openPrintHistory = async (bale: any) => {
    setPrintHistoryBaleId(bale.id)
    setPrintHistoryBale(bale)
    setPrintHistory([])
    setPrintHistoryLoading(true)
    try {
      const res = await fetch(`/api/clothing/label-print-history?baleId=${bale.id}`, { credentials: 'include' })
      const json = await res.json()
      if (json.success) setPrintHistory(json.data)
    } catch (e) {
      console.error('Error loading print history:', e)
    } finally {
      setPrintHistoryLoading(false)
    }
  }

  // Toggle BOGO on a specific bale
  const handleBaleBogoToggle = async (baleId: string, currentActive: boolean) => {
    try {
      const response = await fetch(`/api/clothing/bales/${baleId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bogoActive: !currentActive })
      })
      const data = await response.json()
      if (data.success) fetchBales()
    } catch (error) {
      console.error('Error toggling bale BOGO:', error)
    }
  }

  // Change BOGO ratio on a specific bale
  const handleBaleBogoRatio = async (baleId: string, ratio: number) => {
    try {
      const response = await fetch(`/api/clothing/bales/${baleId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bogoRatio: ratio })
      })
      const data = await response.json()
      if (data.success) fetchBales()
    } catch (error) {
      console.error('Error changing bale BOGO ratio:', error)
    }
  }

  // Open BOGO history modal for a bale
  const handleDeleteBale = async (bale: any) => {
    if (!confirm(`Delete bale ${bale.batchNumber}? This cannot be undone.`)) return
    try {
      const res = await fetch(`/api/clothing/bales/${bale.id}`, { method: 'DELETE', credentials: 'include' })
      const json = await res.json()
      if (json.success) {
        showToast(`Bale ${bale.batchNumber} deleted`, { type: 'success' })
        setBales((prev: any[]) => prev.filter((b: any) => b.id !== bale.id))
      } else {
        showToast(json.error || 'Failed to delete bale', { type: 'error' })
      }
    } catch {
      showToast('Failed to delete bale', { type: 'error' })
    }
  }

  const handleBulkDeleteBales = async () => {
    if (selectedBaleIds.size === 0) return
    if (!confirm(`Delete ${selectedBaleIds.size} bale(s)? This cannot be undone.`)) return
    const ids = [...selectedBaleIds]
    let deleted: string[] = []
    let failed: string[] = []
    await Promise.all(ids.map(async (id) => {
      try {
        const res = await fetch(`/api/clothing/bales/${id}`, { method: 'DELETE', credentials: 'include' })
        const json = await res.json()
        if (json.success) deleted.push(id)
        else failed.push(id)
      } catch {
        failed.push(id)
      }
    }))
    if (deleted.length > 0) {
      setBales((prev: any[]) => prev.filter((b: any) => !deleted.includes(b.id)))
      setSelectedBaleIds(new Set())
      showToast(`${deleted.length} bale(s) deleted`, { type: 'success' })
    }
    if (failed.length > 0) {
      showToast(`${failed.length} bale(s) could not be deleted`, { type: 'error' })
    }
  }

  const openBogoHistory = async (baleId: string) => {
    setBogoHistoryBaleId(baleId)
    setBogoHistory([])
    setBogoHistoryLoading(true)
    try {
      const res = await fetch(`/api/clothing/bales/${baleId}/bogo-history`, { credentials: 'include' })
      const json = await res.json()
      if (json.success) setBogoHistory(json.data)
    } catch (e) {
      console.error('Error loading BOGO history:', e)
    } finally {
      setBogoHistoryLoading(false)
    }
  }

  // Add a new bale category
  const handleAddCategory = async () => {
    if (!newCategoryName.trim()) return
    try {
      const response = await fetch('/api/clothing/bale-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newCategoryName.trim() })
      })
      const data = await response.json()
      if (data.success) {
        showToast(`Category "${data.data.name}" added`, { type: 'success' })
        setNewCategoryName('')
        setShowCategoryForm(false)
        fetchBaleCategories()
      } else {
        await customAlert({ title: 'Error', description: data.error || 'Failed to add category' })
      }
    } catch (error) {
      await customAlert({ title: 'Error', description: 'Failed to add category' })
    }
  }

  // Fetch department statistics
  const fetchStats = async () => {
    if (!currentBusinessId) return
    
    try {
      const response = await fetch(`/api/admin/clothing/stats?businessId=${currentBusinessId}`)
      const data = await response.json()

      if (data.success) {
        setStats(data.data)
      }
    } catch (error) {
      console.error('Error fetching stats:', error)
    }
  }

  // Check if business has already seeded products
  // Check if products exist for this business (seeding creates products, not inventory items)
  const checkSeedingStatus = async () => {
    if (!currentBusinessId) {
      setHasSeededProducts(false)
      setCheckingSeedStatus(false)
      return
    }

    try {
      setCheckingSeedStatus(true)
      const queryParams = new URLSearchParams({
        businessType: 'clothing',
        limit: '1'
      })
      queryParams.set('businessId', currentBusinessId)

      const response = await fetch(`/api/universal/products?${queryParams.toString()}`)
      const data = await response.json()

      if (data.success && data.data && data.data.length > 0) {
        setHasSeededProducts(true)
      } else {
        setHasSeededProducts(false)
      }
    } catch (error) {
      console.error('Error checking seeding status:', error)
      setHasSeededProducts(false)
    } finally {
      setCheckingSeedStatus(false)
    }
  }

  // Restore active tab from sessionStorage on mount (only if no URL tab param)
  useEffect(() => {
    const urlTab = searchParams?.get('tab')
    if (urlTab) return // URL tab param takes priority
    const savedTab = sessionStorage.getItem('clothing-inventory-active-tab')
    if (savedTab && ['overview', 'inventory', 'bales', 'movements', 'alerts', 'reports', 'transfers'].includes(savedTab)) {
      setActiveTab(savedTab as any)
    }
  }, [])

  // Fetch stats, BOGO, and bales when business changes
  useEffect(() => {
    fetchStats()
    fetchBogo()
    fetchBales()
    fetchBaleCategories()
  }, [currentBusinessId])

  // Check seeding status when business changes
  useEffect(() => {
    checkSeedingStatus()
  }, [currentBusinessId])

  // Refresh inventory when stock-take sign-off completes
  useEffect(() => {
    const handler = () => { fetchStats(); fetchBales() }
    window.addEventListener('inventory:refresh', handler)
    return () => window.removeEventListener('inventory:refresh', handler)
  }, [currentBusinessId])

  // Save active tab whenever it changes
  useEffect(() => {
    sessionStorage.setItem('clothing-inventory-active-tab', activeTab)
  }, [activeTab])

  useEffect(() => {
    if (status === 'loading') return
    if (!session) router.push('/auth/signin')
  }, [session, status, router])

  if (status === 'loading' || businessLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900"></div>
      </div>
    )
  }

  if (!session || !isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-gray-900 mb-2">Access Denied</h2>
          <p className="text-gray-600">You need to be logged in to access inventory.</p>
        </div>
      </div>
    )
  }

  const clothingBusinesses = businesses.filter((b: any) => b.businessType === 'clothing' && b.isActive)
  const hasClothingBusinesses = clothingBusinesses.length > 0

  if (!currentBusiness && hasClothingBusinesses) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center max-w-md">
          <h2 className="text-xl font-semibold text-gray-900 mb-2">Select a Clothing Business</h2>
          <p className="text-gray-600 mb-4">You have access to {clothingBusinesses.length} clothing business{clothingBusinesses.length > 1 ? 'es' : ''}. Please select one from the sidebar.</p>
        </div>
      </div>
    )
  }

  if (currentBusiness && !['clothing', 'grocery'].includes(currentBusiness.businessType)) {
    return <BusinessTypeRedirect />
  }

  const businessId = currentBusinessId!

  const isClothingBusiness = currentBusiness?.businessType === 'clothing'

  const tabs = [
    { id: 'overview', label: 'Overview', icon: '📊' },
    { id: 'inventory', label: 'Items', icon: '👕' },
    ...(isClothingBusiness ? [{ id: 'bales', label: 'Bales', icon: '📦' }] : []),
    ...(canViewInventoryReports ? [
      { id: 'movements', label: 'Stock Movements', icon: '🔄' },
      { id: 'alerts', label: 'Low Stock & Alerts', icon: '⚠️' },
      { id: 'reports', label: 'Analytics', icon: '📈' },
      { id: 'transfers', label: 'Transfer History', icon: '🔀' },
    ] : []),
  ]

  const handleItemEdit = (item: any) => {
    setSelectedItem(item)
    setShowAddForm(true)
  }

  const handleItemView = (item: any) => {
    setSelectedItem(item)
    setShowViewModal(true)
  }

  // Closes the add/edit form. If it was opened via a report page's edit
  // link (?returnTo=...), navigates back there instead of just closing —
  // otherwise behaves exactly as before (close modal, stay on inventory).
  function closeEditForm() {
    if (editReturnTo) {
      router.push(editReturnTo)
      return
    }
    setShowAddForm(false)
    setSelectedItem(null)
  }

  const handleItemAddToCart = async (item: any) => {
    try {
      // BarcodeInventoryItems (inv_ prefix) already have all cart data — no product lookup needed
      if (item.id?.startsWith('inv_')) {
        const price = item.sellPrice || 0
        if (price <= 0) {
          showToast('Product has no selling price set', { type: 'error' })
          return
        }
        if ((item.currentStock || 0) <= 0) {
          showToast('Product is out of stock', { type: 'error' })
          return
        }
        addToCart({
          productId: item.id,
          variantId: item.id,
          name: item.name,
          sku: item.sku || '',
          price,
          stock: item.currentStock,
          imageUrl: null,
          attributes: { isInventoryItem: true, inventoryItemId: item.id.replace(/^inv_/, ''), businessId: currentBusinessId },
        })
        showToast(`Added ${item.name} to cart`, { type: 'success' })
        return
      }

      // BusinessProducts — fetch with variants for selection
      const response = await fetch(`/api/universal/products?businessId=${currentBusinessId}&productId=${item.id}&includeVariants=true&includeImages=true`)

      if (!response.ok) {
        throw new Error('Failed to fetch product')
      }

      const result = await response.json()

      if (!result.success || !result.data || result.data.length === 0) {
        throw new Error('Product not found')
      }

      const product = result.data[0]

      // Filter variants with valid prices
      const validVariants = product.variants?.filter((v: any) => {
        const price = parseFloat(v.price)
        return !isNaN(price) && price > 0
      }) || []

      if (validVariants.length === 0) {
        showToast('Product has no valid variants with prices', { type: 'error' })
        return
      }

      // Get primary image
      const primaryImage = product.images?.find((img: any) => img.isPrimary) || product.images?.[0]
      const imageUrl = primaryImage?.imageUrl || primaryImage?.url

      // If only one variant, add directly to cart
      if (validVariants.length === 1) {
        const variant = validVariants[0]
        const stock = variant.stockQuantity || 0

        if (stock <= 0) {
          showToast('Product is out of stock', { type: 'error' })
          return
        }

        addToCart({
          productId: product.id,
          variantId: variant.id,
          name: product.name,
          sku: variant.sku,
          price: parseFloat(variant.price),
          stock: stock,
          imageUrl: imageUrl || null,
          attributes: variant.attributes || {}
        })
        showToast(`Added ${product.name} to cart`, { type: 'success' })
      } else {
        // Multiple variants - navigate to POS for selection
        router.push(`/clothing/pos?addProduct=${item.id}`)
      }
    } catch (error) {
      console.error('Error adding to cart:', error)
      showToast('Failed to add item to cart', { type: 'error' })
    }
  }

  const handleItemDelete = async (item: any) => {
    const confirmed = await confirm({
      title: 'Delete item',
      description: `Are you sure you want to delete ${item.name}?`,
      confirmText: 'Delete',
      cancelText: 'Cancel'
    })
    if (confirmed) {
      try {
  const response = await fetch(`/api/inventory/${businessId}/items/${item.id}`, {
          method: 'DELETE'
        })

            if (response.ok) {
              // Trigger grid refresh by updating the key
              setRefreshKey(prev => prev + 1)
            } else {
              await customAlert({ title: 'Failed to delete item' })
            }
      } catch (error) {
  await customAlert({ title: 'Error deleting item' })
      }
    }
  }

  const handleResetExternalFilters = () => {
    setSelectedDepartment('')
    setSelectedCondition('all')
    setFilterCount(null)
  }

  const handleInvEditSave = async () => {
    if (!invEditItem) return
    const rawId = invEditItem.id.replace(/^inv_/, '')
    setInvEditSaving(true)
    try {
      const res = await fetch(`/api/inventory/barcode-items/${rawId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domainId: invEditDomainId || null, categoryId: invEditCategoryId || null }),
      })
      const d = await res.json()
      if (!d.success) throw new Error(d.error || 'Save failed')
      setInvEditItem(null)
      setRefreshKey(k => k + 1)
      fetchStats()
    } catch (e: any) {
      await customAlert({ title: 'Save Failed', description: e.message })
    } finally {
      setInvEditSaving(false)
    }
  }

  const handleRepairDomains = async () => {
    if (!currentBusinessId) return
    const confirmed = await confirm({
      title: 'Repair Domain Assignments',
      description: (
        <div>
          <p className="mb-2">This will automatically fix all categories and inventory items that are missing domain/department assignments.</p>
          <p className="mb-2 text-sm text-secondary">It matches categories whose <code>parentId</code> points to a domain (the old hierarchy structure) and propagates that domain down to all items in those categories.</p>
          <p className="text-xs text-gray-500">Safe to run multiple times — only touches rows with null domain.</p>
        </div>
      ),
      confirmText: 'Repair Domains',
      cancelText: 'Cancel'
    })
    if (!confirmed) return
    try {
      setRepairingDomains(true)
      const res = await fetch(`/api/admin/clothing/repair-domains?businessId=${currentBusinessId}`, { method: 'POST' })
      const data = await res.json()
      if (data.success) {
        await customAlert({
          title: 'Domain Repair Complete',
          description: `Fixed ${data.categoriesFixed} categories and ${data.itemsFixed} inventory items.\n\nDomain breakdown:\n${(data.domains || []).map((d: any) => `• ${d.name}: ${d.categoriesFixed} categories`).join('\n') || 'None'}`
        })
        fetchStats()
      } else {
        await customAlert({ title: 'Repair Failed', description: data.error || 'Unknown error' })
      }
    } catch (e: any) {
      await customAlert({ title: 'Repair Failed', description: e.message })
    } finally {
      setRepairingDomains(false)
    }
  }

  const handleSeedProducts = async () => {
    // Get business name from businesses array
    const businessName = businesses.find((b: any) => b.businessId === currentBusinessId)?.businessName || 'this business'

    const confirmed = await confirm({
      title: 'Seed Common Clothing Products',
      description: (
        <div>
          <p className="mb-3">
            This will import <strong>1067 common clothing products</strong> with zero quantities for{' '}
            <span className="font-semibold text-purple-600 dark:text-purple-400">{businessName}</span>.
          </p>
          <p className="mb-3">Products with existing SKUs will be skipped.</p>
          <p className="text-xs text-gray-500 dark:text-gray-400">This is safe to run multiple times.</p>
        </div>
      ),
      confirmText: 'Seed Products',
      cancelText: 'Cancel'
    })

    if (!confirmed) return

    try {
      setIsSeeding(true)

      const response = await fetch('/api/admin/clothing/seed-products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessId })
      })

      const data = await response.json()

      setIsSeeding(false)

      if (data.success) {
        const { imported, skipped, errors } = data.data
        let message = `Successfully seeded products!\n\n`
        message += `• Imported/Updated: ${imported} products\n`
        if (errors > 0) {
          message += `• Errors: ${errors}\n`
        }

        await customAlert({
          title: '✅ Products Seeded Successfully',
          description: message
        })

        // Refresh the page to show new products
        router.refresh()
        fetchStats()
        checkSeedingStatus()
      } else {
        await customAlert({
          title: 'Seeding Failed',
          description: data.error || 'Failed to seed products. Please try again.'
        })
      }
    } catch (error: any) {
      setIsSeeding(false)
      await customAlert({
        title: 'Error',
        description: `Failed to seed products: ${error.message}`
      })
    }
  }

  const handleFormSubmit = async (formData: any) => {
    try {
      const url = selectedItem
        ? `/api/inventory/${businessId}/items/${selectedItem.id}`
        : `/api/inventory/${businessId}/items`

      const method = selectedItem ? 'PUT' : 'POST'

      // Attributes are already in formData.attributes from the form
      // Just ensure businessId and businessType are set
      const payload = {
        ...formData,
        businessId,
        businessType: 'clothing'
      }

      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      if (response.ok) {
        const data = await response.json()
        setRefreshKey(prev => prev + 1)
        if (!selectedItem) {
          // Just created (not edited) — switch the modal into edit mode for
          // the new item instead of closing immediately. The image-upload
          // option only appears once an item has a real id, so closing here
          // meant there was never a chance to attach a photo right after
          // creating it.
          setSelectedItem(data.item)
          showToast('Item created — add a photo now, or close when done', { type: 'success' })
        } else {
          setActiveTab('inventory')
          closeEditForm()
        }
      } else {
        // Extract error message from API response
        const errorData = await response.json()
        const errorMessage = errorData.message || errorData.error || 'Unable to save item. Please try again.'
  await customAlert({ title: 'Save failed', description: errorMessage })
      }
    } catch (error: any) {
      // Handle network errors or other exceptions
      let errorMessage = 'Unable to save item. Please check your connection and try again.'

      // Try to get a more specific error message if available
      if (error.message && !error.message.includes('fetch')) {
        errorMessage = error.message
      }

  await customAlert({ title: 'Save failed', description: errorMessage })
      console.error('Save error:', error)
    }
  }

  return (
    <>
      {/* Loading Spinner Modal */}
      {isSeeding && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-gray-800 rounded-lg p-8 shadow-xl max-w-md mx-4">
            <div className="flex flex-col items-center gap-4">
              <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-purple-600"></div>
              <div className="text-center">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
                  Seeding Products...
                </h3>
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  Importing 1067 clothing products
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-500 mt-2">
                  This may take 30-60 seconds. Please wait.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

  <BusinessProvider businessId={businessId}>
      <BusinessTypeRoute requiredBusinessType={["clothing", "grocery"]}>
        <ContentLayout
          title="👕 Inventory Management"
          breadcrumb={[
            { label: 'Dashboard', href: '/dashboard' },
            { label: 'Clothing', href: '/clothing' },
            { label: 'Inventory', isActive: true }
          ]}
          headerActions={isSystemAdmin ? (
            <button
              onClick={handleSeedCategories}
              disabled={seedingCategories || categoriesSeeded}
              title={categoriesSeeded ? 'Categories already seeded' : 'Seed standard categories'}
              className="px-3 py-1.5 bg-emerald-600 text-white rounded-md hover:bg-emerald-700 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {seedingCategories ? 'Seeding...' : categoriesSeeded ? '✅ Categories Seeded' : '🌱 Seed Categories'}
            </button>
          ) : undefined}
        >
          <div className="space-y-4 sm:space-y-6 min-w-0">
            {/* Tab Navigation */}
            <div className="card">
              <div className="border-b border-gray-200 dark:border-gray-700">
                <nav className="flex space-x-1 sm:space-x-8 px-2 sm:px-6 overflow-x-auto" aria-label="Tabs">
                  {tabs.map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id as any)}
                      className={`py-4 px-1 sm:px-2 border-b-2 font-medium text-xs sm:text-sm flex items-center gap-1 sm:gap-2 whitespace-nowrap flex-shrink-0 min-w-0 ${
                        activeTab === tab.id
                          ? 'border-purple-500 text-purple-600 dark:text-purple-400'
                          : 'border-transparent text-secondary hover:text-primary hover:border-gray-300 dark:hover:border-gray-600'
                      }`}
                    >
                      <span className="text-lg sm:text-base">{tab.icon}</span>
                      <span className="hidden sm:inline">{tab.label}</span>
                    </button>
                  ))}
                </nav>
              </div>

              <div className="p-3 sm:p-6">
                {/* Overview Tab */}
                {activeTab === 'overview' && (
                  <div className="space-y-6">
                    {/* Clothing-specific banner */}
                    <div className="bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-900/20 dark:to-pink-900/20 border border-purple-200 dark:border-purple-800 rounded-lg p-3 sm:p-6">
                      <h3 className="text-lg font-semibold text-purple-900 dark:text-purple-100 mb-3">
                        👕 Clothing Store Inventory Features
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                        <div className="card p-3 border border-purple-200 dark:border-purple-800">
                          <div className="text-purple-700 dark:text-purple-300 font-medium text-sm">📐 Size & Color Matrix</div>
                          <div className="text-xs text-purple-600 dark:text-purple-400">Track variants across sizes & colors</div>
                        </div>
                        <div className="card p-3 border border-purple-200 dark:border-purple-800">
                          <div className="text-purple-700 dark:text-purple-300 font-medium text-sm">🌟 Seasonal Management</div>
                          <div className="text-xs text-purple-600 dark:text-purple-400">Organize by seasons & trends</div>
                        </div>
                        <div className="card p-3 border border-purple-200 dark:border-purple-800">
                          <div className="text-purple-700 dark:text-purple-300 font-medium text-sm">🏷️ Brand & Material Tracking</div>
                          <div className="text-xs text-purple-600 dark:text-purple-400">Detailed product attributes</div>
                        </div>
                        <div className="card p-3 border border-purple-200 dark:border-purple-800">
                          <div className="text-purple-700 dark:text-purple-300 font-medium text-sm">♻️ Sustainability Tracking</div>
                          <div className="text-xs text-purple-600 dark:text-purple-400">Ethical & sustainable sourcing</div>
                        </div>
                      </div>
                    </div>

                    {/* BOGO Promotion Card */}
                    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-4 sm:p-6">
                      <div className="flex items-center justify-between mb-4">
                        <div>
                          <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                            BOGO Promotion (Used Clothing)
                          </h3>
                          <p className="text-sm text-gray-500 dark:text-gray-400">
                            Buy-one-get-one-free for used clothing items
                          </p>
                        </div>
                        <button
                          onClick={handleBogoToggle}
                          disabled={bogoLoading}
                          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                            bogoPromotion?.isActive
                              ? 'bg-green-500'
                              : 'bg-gray-300 dark:bg-gray-600'
                          } ${bogoLoading ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                              bogoPromotion?.isActive ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>

                      {bogoPromotion?.isActive && (
                        <div className="flex items-center gap-3">
                          <span className="text-sm text-gray-600 dark:text-gray-400">Ratio:</span>
                          <div className="inline-flex rounded-md border border-gray-200 dark:border-gray-700">
                            <button
                              onClick={() => handleBogoRatioChange('1+1')}
                              disabled={bogoLoading}
                              className={`px-3 py-1.5 text-sm font-medium rounded-l-md transition-colors ${
                                Number(bogoPromotion?.value) === 1
                                  ? 'bg-green-600 text-white'
                                  : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
                              }`}
                            >
                              Buy 1, Get 1 Free
                            </button>
                            <button
                              onClick={() => handleBogoRatioChange('1+2')}
                              disabled={bogoLoading}
                              className={`px-3 py-1.5 text-sm font-medium rounded-r-md transition-colors ${
                                Number(bogoPromotion?.value) === 2
                                  ? 'bg-green-600 text-white'
                                  : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
                              }`}
                            >
                              Buy 1, Get 2 Free
                            </button>
                          </div>
                        </div>
                      )}

                      {!bogoPromotion && (
                        <p className="text-sm text-gray-400 dark:text-gray-500 italic">
                          Toggle on to activate BOGO pricing for used clothing items.
                        </p>
                      )}
                    </div>

                    {/* Universal Inventory Stats */}
                    <UniversalInventoryStats
                      businessId={businessId}
                      businessType="clothing"
                      showTrends={true}
                      showBusinessSpecific={true}
                      showCharts={false}
                      layout="detailed"
                    />
                  </div>
                )}

                {/* Inventory Items Tab */}
                {activeTab === 'inventory' && (
                  <div className="space-y-4">
                    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                      <h3 className="text-lg font-semibold">Clothing Inventory</h3>
                      <CollapsibleSection title="Actions" icon="🛠️" className="w-full sm:w-auto">
                      <div className="flex gap-2 flex-wrap">
                        <button
                          onClick={handleSeedProducts}
                          disabled={isSeeding || hasSeededProducts || checkingSeedStatus}
                          className="btn-secondary border-green-600 text-green-600 hover:bg-green-50 dark:hover:bg-green-900/20 disabled:opacity-50 disabled:cursor-not-allowed"
                          title={checkingSeedStatus ? "Checking product status..." : hasSeededProducts ? "Products already seeded for this business" : "Import 1067 common clothing products with zero quantities"}
                        >
                          {checkingSeedStatus ? '⏳ Checking...' : isSeeding ? '⏳ Seeding...' : hasSeededProducts ? '✅ Products Seeded' : '🌱 Seed Products'}
                        </button>
                        {canMerge && (
                          <button
                            onClick={() => { setMergeMode(m => !m); setSelectedMergeItems(new Map()) }}
                            className={`px-3 py-1.5 rounded-md text-sm font-medium ${mergeMode ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'}`}
                          >
                            🔀 {mergeMode ? 'Exit Merge' : 'Merge Mode'}
                          </button>
                        )}
                        {canManageInventory && (
                          <>
                            <button
                              onClick={() => {
                                setSelectedItem(null)
                                setShowAddForm(true)
                              }}
                              className="btn-primary bg-purple-600 hover:bg-purple-700"
                            >
                              ➕ Add Item
                            </button>
                            <button
                              onClick={() => setShowAddStockPanel('product')}
                              className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-md text-sm font-medium transition-colors"
                            >
                              + Add Stock
                            </button>
                            <button
                              onClick={() => { setBulkStockInitialMode('bulkStock'); setShowBulkStockPanel(true) }}
                              className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-md text-sm font-medium transition-colors"
                            >
                              📦 Bulk Stock
                            </button>
                            <button
                              onClick={() => { setBulkStockInitialMode('stockTake'); setShowBulkStockPanel(true) }}
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-sm font-medium transition-colors"
                            >
                              📋 Stock Take
                            </button>
                          </>
                        )}
                        {canAccessFinancialData && (
                          <button
                            onClick={() => setShowStockTakeReports(true)}
                            className="px-3 py-1.5 bg-violet-600 hover:bg-violet-700 text-white rounded-md text-sm font-medium transition-colors"
                          >
                            📋 Stock Take Reports
                          </button>
                        )}
                        {isSystemAdmin && (
                          <button
                            onClick={handleRepairDomains}
                            disabled={repairingDomains}
                            className="px-3 py-1.5 bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white rounded-md text-sm font-medium transition-colors"
                            title="Fix categories and items missing domain assignments"
                          >
                            {repairingDomains ? '🔧 Repairing…' : '🔧 Repair Domains'}
                          </button>
                        )}
                        {canManageInventory && selectedCondition === 'USED' && (
                          <button
                            onClick={() => router.push('/clothing/inventory/transfer')}
                            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-sm font-medium transition-colors"
                          >
                            📦 Transfer Used
                          </button>
                        )}
                        {canManageInventory && (
                          <button
                            onClick={() => router.push('/clothing/inventory/transfer?endOfSale=true')}
                            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-sm font-medium transition-colors"
                            title="Transfer all remaining used inventory and deactivate BOGO"
                          >
                            🏁 End of Sale
                          </button>
                        )}
                      </div>
                      </CollapsibleSection>
                    </div>

                    {/* Active Department Filter Badge — stays visible regardless of
                        the Filters section below being collapsed, so an active
                        filter is never silently invisible. */}
                    {selectedDepartment && (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm text-secondary">Active filter:</span>
                        <span className="inline-flex items-center gap-2 rounded-md bg-green-100 dark:bg-green-900 px-3 py-1 text-sm font-medium text-green-800 dark:text-green-200">
                          Department: {stats?.byDepartment?.[selectedDepartment]?.emoji} {stats?.byDepartment?.[selectedDepartment]?.name}
                          {filterCount !== null && (
                            <span className="ml-1 px-1.5 py-0.5 rounded-full bg-green-200 dark:bg-green-800 text-xs font-semibold">{filterCount}</span>
                          )}
                          <button
                            type="button"
                            onClick={() => setSelectedDepartment('')}
                            className="hover:text-green-600 dark:hover:text-green-400"
                            title="Clear department filter"
                          >
                            ×
                          </button>
                        </span>
                      </div>
                    )}

                    {/* Filters (Condition + Browse by Department) — collapsed by
                        default, independently of the Actions section above, so
                        neither has to be opened to see the other. */}
                    <CollapsibleSection title="Condition & Department" icon="🏷️">
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-secondary">Condition:</span>
                      <div className="inline-flex rounded-md border border-gray-200 dark:border-gray-700">
                        {(['all', 'NEW', 'USED'] as const).map((cond) => (
                          <button
                            key={cond}
                            onClick={() => setSelectedCondition(cond)}
                            className={`px-3 py-1.5 text-sm font-medium transition-colors ${
                              selectedCondition === cond
                                ? 'bg-purple-600 text-white'
                                : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
                            } ${cond === 'all' ? 'rounded-l-md' : ''} ${cond === 'USED' ? 'rounded-r-md' : ''}`}
                          >
                            {cond === 'all' ? 'All' : cond === 'NEW' ? 'New' : 'Used'}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Department Quick Navigation */}
                    {stats?.byDepartment && Object.keys(stats.byDepartment).length > 0 && !selectedDepartment && (
                      <div className="card p-4 sm:p-6 mt-3">
                        <button
                          type="button"
                          onClick={() => setShowDepartments(v => !v)}
                          className="flex items-center justify-between w-full text-left"
                        >
                          <h3 className="text-lg font-semibold">Browse by Department</h3>
                          <span className="flex items-center gap-2 text-sm text-secondary">
                            {Object.keys(stats.byDepartment).length} departments • Click to filter
                            <span className="text-xs">{showDepartments ? '▲' : '▼'}</span>
                          </span>
                        </button>
                        {showDepartments && <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-5 mt-4">
                          {Object.entries(stats.byDepartment)
                            .sort(([, a]: [string, any], [, b]: [string, any]) => b.count - a.count)
                            .map(([id, dept]: [string, any]) => (
                            <button
                              key={id}
                              onClick={() => { setSelectedDepartment(id); setFilterCount(null) }}
                              className="flex flex-col items-center justify-center p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-750 hover:border-purple-500 dark:hover:border-purple-400 transition-all text-center group"
                            >
                              <span className="text-3xl mb-2 group-hover:scale-110 transition-transform">{dept.emoji}</span>
                              <span className="text-sm font-medium mb-1">{dept.name}</span>
                              <span className="text-xs text-secondary">
                                {dept.count} product{dept.count !== 1 ? 's' : ''}
                              </span>
                            </button>
                          ))}
                        </div>}
                      </div>
                    )}
                    </CollapsibleSection>

                    <UniversalInventoryGrid
                      businessId={businessId}
                      businessType="clothing"
                      departmentFilter={selectedDepartment}
                      conditionFilter={selectedCondition}
                      onItemEdit={canManageInventory ? handleItemEdit : undefined}
                      onItemView={handleItemView}
                      onItemDelete={canManageInventory ? handleItemDelete : undefined}
                      onItemAddToCart={handleItemAddToCart}
                      onItemReport={(item) => { setReportItemId(item.id.startsWith('inv_') ? item.id.replace(/^inv_/, '') : item.id); setReportItemName(item.name); setShowActivityReport(true) }}
                      onResetExternalFilters={handleResetExternalFilters}
                      onTotalChange={selectedDepartment ? setFilterCount : undefined}
                      onItemZeroOut={canZeroOut ? (item) => setZeroOutItem(item) : undefined}
                      mergeMode={mergeMode}
                      selectedMergeIds={new Set(selectedMergeItems.keys())}
                      onToggleMergeSelect={(item) => setSelectedMergeItems(prev => {
                        const next = new Map(prev)
                        if (next.has(item.id)) next.delete(item.id)
                        else next.set(item.id, { id: item.id, name: item.name, sku: item.sku ?? null, currentStock: item.currentStock })
                        return next
                      })}
                      refreshTrigger={refreshKey}
                      showActions={true}
                      layout="table"
                      allowSearch={true}
                      allowFiltering={true}
                      allowSorting={true}
                      showBusinessSpecificFields={true}
                      hideZeroStock={hideZeroStock}
                      onHideZeroStockChange={setHideZeroStock}
                      tableMaxHeight="calc(100vh - 460px)"
                    />
                  </div>
                )}

                {/* Bales Tab */}
                {activeTab === 'bales' && (
                  <div className="space-y-4">
                    <div className="space-y-3">
                      <h3 className="text-lg font-semibold">Used Clothing Bales</h3>
                      <CollapsibleSection title="Actions" icon="🛠️" className="w-full sm:w-auto">
                      <div className="flex gap-2 flex-wrap">
                        <button
                          onClick={() => setShowCategoryForm(true)}
                          className="btn-secondary text-xs sm:text-sm"
                        >
                          + Category
                        </button>
                        <button
                          onClick={() => { setShowBaleForm(true); fetchBaleCategories() }}
                          className="btn-primary bg-purple-600 hover:bg-purple-700 text-xs sm:text-sm"
                        >
                          + Register Bale
                        </button>
                        <button
                          onClick={() => setShowAddStockPanel('bale')}
                          className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-md text-xs sm:text-sm font-medium transition-colors"
                        >
                          + Add Stock
                        </button>
                        <button
                          onClick={() => router.push('/clothing/bales/bulk-print')}
                          className="px-3 py-1.5 bg-gray-600 hover:bg-gray-700 text-white rounded-md text-xs sm:text-sm font-medium transition-colors"
                        >
                          🖨️ Bulk Print
                        </button>
                        <button
                          onClick={() => router.push('/clothing/inventory/transfer')}
                          className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-xs sm:text-sm font-medium transition-colors"
                        >
                          Transfer Bales
                        </button>
                        {session?.user?.role === 'admin' && selectedBaleIds.size > 0 && (
                          <button
                            onClick={handleBulkDeleteBales}
                            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-md text-xs sm:text-sm font-medium transition-colors"
                          >
                            🗑️ Delete ({selectedBaleIds.size})
                          </button>
                        )}
                        <button
                          onClick={() => router.push('/clothing/inventory/transfer?endOfSale=true')}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-xs sm:text-sm font-medium transition-colors"
                        >
                          End of Sale
                        </button>
                      </div>
                      </CollapsibleSection>
                    </div>

                    {/* Add Category Inline Form */}
                    {showCategoryForm && (
                      <div className="card p-4 border-2 border-purple-200 dark:border-purple-800">
                        <h4 className="font-semibold mb-3">Add Bale Category</h4>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={newCategoryName}
                            onChange={(e) => setNewCategoryName(e.target.value)}
                            placeholder="Category name (e.g., Ladies Blouses)"
                            className="input-field flex-1"
                            onKeyDown={(e) => e.key === 'Enter' && handleAddCategory()}
                          />
                          <button onClick={handleAddCategory} className="btn-primary bg-purple-600 hover:bg-purple-700 text-sm">Add</button>
                          <button onClick={() => { setShowCategoryForm(false); setNewCategoryName('') }} className="btn-secondary text-sm">Cancel</button>
                        </div>
                        {baleCategories.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <span className="text-xs text-secondary">Existing:</span>
                            {baleCategories.map((cat: any) => (
                              <span key={cat.id} className="text-xs bg-gray-100 dark:bg-gray-700 px-2 py-1 rounded">{cat.name}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Register Bale Form */}
                    {showBaleForm && (
                      <div className="card p-4 border-2 border-purple-200 dark:border-purple-800">
                        <h4 className="font-semibold mb-3">Register New Bale</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Category *</label>
                            <div className="relative" ref={categoryDropdownRef}>
                              <input
                                type="text"
                                placeholder="Search category..."
                                value={categorySearch}
                                onChange={(e) => { setCategorySearch(e.target.value); setCategoryDropdownOpen(true) }}
                                onFocus={() => setCategoryDropdownOpen(true)}
                                onBlur={() => setTimeout(() => setCategoryDropdownOpen(false), 150)}
                                className="input-field w-full"
                              />
                              {baleForm.categoryId && (
                                <div className="text-xs text-purple-600 dark:text-purple-400 mt-0.5">
                                  ✓ {baleCategories.find((c: any) => c.id === baleForm.categoryId)?.name}
                                </div>
                              )}
                              {categoryDropdownOpen && (
                                <div className="absolute z-50 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                                  {baleCategories
                                    .filter((cat: any) => cat.name.toLowerCase().includes(categorySearch.toLowerCase()))
                                    .map((cat: any) => (
                                      <div
                                        key={cat.id}
                                        onMouseDown={() => {
                                          setBaleForm({ ...baleForm, categoryId: cat.id })
                                          setCategorySearch(cat.name)
                                          setCategoryDropdownOpen(false)
                                        }}
                                        className={`px-3 py-2 cursor-pointer text-sm hover:bg-purple-50 dark:hover:bg-purple-900/30 ${baleForm.categoryId === cat.id ? 'bg-purple-50 dark:bg-purple-900/30 font-medium' : ''}`}
                                      >
                                        {cat.name}
                                      </div>
                                    ))}
                                  {baleCategories.filter((cat: any) => cat.name.toLowerCase().includes(categorySearch.toLowerCase())).length === 0 && (
                                    <div className="px-3 py-2 text-sm text-gray-400">No categories found</div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Batch Number</label>
                            <input
                              type="text"
                              value={baleForm.batchNumber}
                              onChange={(e) => setBaleForm({ ...baleForm, batchNumber: e.target.value })}
                              placeholder="Auto-generated (or type to override)"
                              className="input-field w-full"
                            />
                            <p className="text-xs text-secondary mt-1">Leave blank for auto-generated (e.g., B-260215-001)</p>
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Item Count *</label>
                            <input
                              type="number"
                              min="1"
                              value={baleForm.itemCount}
                              onChange={(e) => setBaleForm({ ...baleForm, itemCount: e.target.value })}
                              placeholder="e.g., 150"
                              className="input-field w-full"
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Unit Price ($) *</label>
                            <input
                              type="number"
                              min="0.01"
                              step="0.01"
                              value={baleForm.unitPrice}
                              onChange={(e) => setBaleForm({ ...baleForm, unitPrice: e.target.value })}
                              placeholder="e.g., 3.00"
                              className="input-field w-full"
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Bale Cost ($) <span className="text-red-500">*</span></label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              required
                              value={baleForm.costPrice}
                              onChange={(e) => setBaleForm({ ...baleForm, costPrice: e.target.value })}
                              placeholder="Total paid to acquire this bale"
                              className="input-field w-full"
                            />
                            <p className="text-xs text-secondary mt-1">Used to track cost recovery in reports</p>
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Barcode (optional)</label>
                            <input
                              type="text"
                              value={baleForm.barcode}
                              onChange={(e) => setBaleForm({ ...baleForm, barcode: e.target.value })}
                              placeholder="Scan or enter barcode"
                              className="input-field w-full"
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Notes (optional)</label>
                            <input
                              type="text"
                              value={baleForm.notes}
                              onChange={(e) => setBaleForm({ ...baleForm, notes: e.target.value })}
                              placeholder="Any notes about this bale"
                              className="input-field w-full"
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-1">Labels to print</label>
                            <input
                              type="number"
                              min="1"
                              value={labelCount}
                              onChange={(e) => setLabelCount(e.target.value)}
                              placeholder="Default 5 — one scan tag per cashier"
                              className="input-field w-full"
                            />
                            <p className="text-xs text-secondary mt-1">Default 5 — one scan tag per cashier</p>
                          </div>
                        </div>
                        <div className="flex gap-2 mt-4">
                          <button
                            onClick={handleBaleSubmitAndPrint}
                            disabled={baleFormLoading}
                            className="btn-primary bg-purple-600 hover:bg-purple-700"
                          >
                            {baleFormLoading ? 'Registering...' : 'Register and Print'}
                          </button>
                          <button
                            onClick={handleBaleSubmit}
                            disabled={baleFormLoading}
                            className="btn-secondary"
                          >
                            {baleFormLoading ? 'Registering...' : 'Register Bale'}
                          </button>
                          <button
                            onClick={() => {
                              setShowBaleForm(false)
                              setBaleForm({ categoryId: '', batchNumber: '', itemCount: '', unitPrice: '', costPrice: '', barcode: '', notes: '' })
                              setCategorySearch('')
                            }}
                            className="btn-secondary"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Bale Search */}
                    <div className="sticky top-14 sm:top-16 z-10 bg-background pt-2 pb-2 flex items-center gap-2">
                      <input
                        type="text"
                        value={baleSearchTerm}
                        onChange={(e) => { setBaleSearchTerm(e.target.value); setBalePage(1) }}
                        placeholder="Search batch, category, SKU or barcode…"
                        className="input-field max-w-sm"
                      />
                      {baleSearchTerm && (
                        <button onClick={() => { setBaleSearchTerm(''); setBalePage(1) }} className="text-sm text-secondary hover:text-primary">Clear</button>
                      )}
                    </div>

                    {/* Bales List */}
                    {(() => {
                      const filteredBales = bales.filter((bale: any) => {
                        if (!baleSearchTerm) return true
                        const q = baleSearchTerm.toLowerCase()
                        return (
                          bale.batchNumber?.toLowerCase().includes(q) ||
                          bale.category?.name?.toLowerCase().includes(q) ||
                          bale.sku?.toLowerCase().includes(q) ||
                          bale.barcode?.toLowerCase().includes(q)
                        )
                      })
                      const baleTotalPages = Math.max(1, Math.ceil(filteredBales.length / balePageSize))
                      const clampedBalePage = Math.min(balePage, baleTotalPages)
                      const paginatedBales = filteredBales.slice((clampedBalePage - 1) * balePageSize, clampedBalePage * balePageSize)
                      return balesLoading ? (
                      <div className="text-center py-8">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-600 mx-auto"></div>
                      </div>
                    ) : bales.length === 0 ? (
                      <div className="text-center py-12 text-secondary">
                        <p className="text-lg mb-2">No bales registered yet</p>
                        <p className="text-sm">Click "Register Bale" to stock used clothing bales.</p>
                      </div>
                    ) : filteredBales.length === 0 ? (
                      <div className="text-center py-12 text-secondary">
                        <p className="text-sm">No bales match "{baleSearchTerm}"</p>
                      </div>
                    ) : (
                      <>
                      <div className="overflow-x-auto w-full max-w-full">
                        <table className="w-full divide-y divide-gray-200 dark:divide-gray-700 text-sm">
                          <thead className="bg-gray-50 dark:bg-gray-800">
                            <tr>
                              {session?.user?.role === 'admin' && (() => {
                                const deletable = bales.filter((b: any) => b.remainingCount === b.itemCount)
                                const allChecked = deletable.length > 0 && deletable.every((b: any) => selectedBaleIds.has(b.id))
                                return (
                                  <th className="px-2 py-2 sm:py-3 w-8">
                                    <input type="checkbox" checked={allChecked} onChange={() => {
                                      if (allChecked) setSelectedBaleIds(new Set())
                                      else setSelectedBaleIds(new Set(deletable.map((b: any) => b.id)))
                                    }} className="rounded" />
                                  </th>
                                )
                              })()}
                              <th className="px-1 sm:px-4 py-2 sm:py-3 text-left text-[10px] sm:text-xs font-medium text-secondary uppercase">Batch</th>
                              <th className="px-1 sm:px-4 py-2 sm:py-3 text-left text-[10px] sm:text-xs font-medium text-secondary uppercase">Category</th>
                              <th className="px-1 sm:px-4 py-2 sm:py-3 text-right text-[10px] sm:text-xs font-medium text-secondary uppercase">Price</th>
                              <th className="px-1 sm:px-4 py-2 sm:py-3 text-right text-[10px] sm:text-xs font-medium text-secondary uppercase">Stock</th>
                              <th className="hidden md:table-cell px-4 py-3 text-left text-xs font-medium text-secondary uppercase">SKU</th>
                              <th className="hidden lg:table-cell px-4 py-3 text-left text-xs font-medium text-secondary uppercase">Barcode</th>
                              <th className="hidden sm:table-cell px-2 sm:px-4 py-3 text-center text-xs font-medium text-secondary uppercase">BOGO</th>
                              <th className="hidden sm:table-cell px-2 sm:px-4 py-3 text-center text-xs font-medium text-secondary uppercase">Ratio</th>
                              <th className="px-1 sm:px-4 py-2 sm:py-3 text-center text-[10px] sm:text-xs font-medium text-secondary uppercase"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                            {paginatedBales.map((bale: any) => (
                              <tr key={bale.id} className={`${bale.remainingCount === 0 ? 'opacity-50' : ''}`}>
                                {session?.user?.role === 'admin' && (
                                  <td className="px-2 py-2 sm:py-3 w-8">
                                    {bale.remainingCount === bale.itemCount && (
                                      <input type="checkbox"
                                        checked={selectedBaleIds.has(bale.id)}
                                        onChange={() => setSelectedBaleIds(prev => {
                                          const next = new Set(prev)
                                          next.has(bale.id) ? next.delete(bale.id) : next.add(bale.id)
                                          return next
                                        })}
                                        className="rounded"
                                      />
                                    )}
                                  </td>
                                )}
                                <td className="px-1 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium">{bale.batchNumber}</td>
                                <td className="px-1 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm">{bale.category?.name}</td>
                                <td className="px-1 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm text-right">${Number(bale.unitPrice).toFixed(2)}</td>
                                <td className="px-1 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm text-right">
                                  <span className={bale.remainingCount === 0 ? 'text-red-500' : bale.remainingCount < 10 ? 'text-amber-500' : ''}>
                                    {bale.remainingCount}
                                  </span>
                                  <span className="text-secondary">/{bale.itemCount}</span>
                                </td>
                                <td className="hidden md:table-cell px-4 py-3 text-sm font-mono text-xs">{bale.sku}</td>
                                <td className="hidden lg:table-cell px-4 py-3 text-sm font-mono text-xs">{bale.scanCode || bale.barcode || '—'}</td>
                                <td className="hidden sm:table-cell px-2 sm:px-4 py-3 text-center">
                                  {bale.bogoActive ? (
                                    /* Locked — cannot deactivate once enabled */
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20 px-2 py-0.5 rounded-full">
                                      🔒 On
                                    </span>
                                  ) : (
                                    <button
                                      onClick={() => handleBaleBogoToggle(bale.id, bale.bogoActive)}
                                      disabled={bale.remainingCount === 0}
                                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors bg-gray-300 dark:bg-gray-600 ${bale.remainingCount === 0 ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                                    >
                                      <span className="inline-block h-3 w-3 transform rounded-full bg-white transition-transform translate-x-1" />
                                    </button>
                                  )}
                                </td>
                                <td className="hidden sm:table-cell px-2 sm:px-4 py-3 text-center">
                                  {bale.bogoActive && (
                                    <div className="inline-flex items-center gap-1">
                                      <div className="inline-flex rounded border border-gray-200 dark:border-gray-700 text-xs">
                                        {/* 1+1 disabled if already at 1+2 (cannot go backwards) */}
                                        <button
                                          onClick={() => bale.bogoRatio !== 1 ? undefined : undefined}
                                          disabled={bale.bogoRatio === 2}
                                          title={bale.bogoRatio === 2 ? 'Cannot reduce ratio' : ''}
                                          className={`px-2 py-1 rounded-l ${bale.bogoRatio === 1 ? 'bg-green-600 text-white' : 'opacity-40 cursor-not-allowed bg-gray-100 dark:bg-gray-700 text-gray-400'}`}
                                        >
                                          1+1
                                        </button>
                                        <button
                                          onClick={() => handleBaleBogoRatio(bale.id, 2)}
                                          disabled={bale.bogoRatio === 2}
                                          className={`px-2 py-1 rounded-r ${bale.bogoRatio === 2 ? 'bg-green-600 text-white cursor-default' : 'hover:bg-gray-50 dark:hover:bg-gray-700'}`}
                                        >
                                          1+2
                                        </button>
                                      </div>
                                      <button
                                        onClick={() => openBogoHistory(bale.id)}
                                        title="View BOGO change history"
                                        className="text-gray-400 hover:text-indigo-500 text-xs px-1"
                                      >
                                        📋
                                      </button>
                                    </div>
                                  )}
                                </td>
                                <td className="px-1 sm:px-4 py-3 text-center">
                                  <div className="flex flex-col gap-1 items-center">
                                    <button
                                      onClick={() => {
                                        if (bale.remainingCount <= 0) {
                                          showToast('Bale is out of stock', { type: 'error' })
                                          return
                                        }
                                        addToCart({
                                          productId: `bale_${bale.id}`,
                                          variantId: `bale_${bale.id}`,
                                          name: `${bale.category?.name || 'Bale'} - ${bale.batchNumber}`,
                                          sku: bale.sku,
                                          price: parseFloat(bale.unitPrice),
                                          stock: bale.remainingCount,
                                          attributes: {
                                            baleId: bale.id,
                                            isBale: true,
                                            bogoActive: bale.bogoActive,
                                            bogoRatio: bale.bogoRatio,
                                          },
                                        })
                                        showToast(`Added ${bale.category?.name || 'Bale'} to cart`, { type: 'success' })
                                      }}
                                      disabled={bale.remainingCount === 0}
                                      className="text-xs text-green-600 dark:text-green-400 hover:underline disabled:opacity-50 disabled:cursor-not-allowed"
                                      title="Add to Cart"
                                    >
                                      <span className="sm:hidden">🛒</span>
                                      <span className="hidden sm:inline whitespace-nowrap">Add to Cart</span>
                                    </button>
                                    <button
                                      onClick={() => openPrintModal(bale)}
                                      className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                                      title="Print Labels"
                                    >
                                      <span className="sm:hidden">🏷️</span>
                                      <span className="hidden sm:inline whitespace-nowrap">Print Labels</span>
                                    </button>
                                    <button
                                      onClick={() => openPrintHistory(bale)}
                                      className="text-xs text-gray-500 dark:text-gray-400 hover:underline"
                                      title="Print History"
                                    >
                                      <span className="sm:hidden">📋</span>
                                      <span className="hidden sm:inline whitespace-nowrap">History</span>
                                    </button>
                                    <button
                                      onClick={() => setInsightsTarget({ type: 'bale', id: bale.id })}
                                      className="text-xs text-purple-600 dark:text-purple-400 hover:underline"
                                      title="View profitability insights"
                                    >
                                      <span className="sm:hidden">📈</span>
                                      <span className="hidden sm:inline whitespace-nowrap">Insights</span>
                                    </button>
                                    {session?.user?.role === 'admin' && bale.remainingCount === bale.itemCount && (
                                      <button
                                        onClick={() => handleDeleteBale(bale)}
                                        className="text-xs text-red-500 dark:text-red-400 hover:underline"
                                        title="Delete bale (no sales)"
                                      >
                                        <span className="sm:hidden">🗑️</span>
                                        <span className="hidden sm:inline whitespace-nowrap">Delete</span>
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <Pagination
                        currentPage={clampedBalePage}
                        totalPages={baleTotalPages}
                        totalItems={filteredBales.length}
                        pageSize={balePageSize}
                        onPageChange={setBalePage}
                        pageSizeOptions={PAGE_SIZE_OPTIONS}
                        onPageSizeChange={setBalePageSize}
                        isPageSizeOverridden={balePageSizeOverridden}
                        onResetPageSize={resetBalePageSize}
                      />
                      </>
                    )
                    })()}
                  </div>
                )}

                {/* Stock Movements Tab */}
                {activeTab === 'movements' && (
                  <div className="space-y-4">
                    <h3 className="text-lg font-semibold">Stock Movements</h3>

                    <UniversalStockMovements
                      businessId={businessId}
                      showFilters={true}
                      maxItems={100}
                      layout="full"
                    />
                  </div>
                )}

                {/* Alerts Tab */}
                {activeTab === 'alerts' && (
                  <div className="space-y-4">
                    <h3 className="text-lg font-semibold">Inventory Alerts & Low Stock</h3>

                    {/* Clothing-specific alert info */}
                    <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3 sm:p-4">
                      <h4 className="font-semibold text-blue-900 dark:text-blue-100 mb-2">👕 Clothing Store Alert Types</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                        <div>
                          <div className="font-medium text-blue-800 dark:text-blue-200">Size/Color Variants</div>
                          <div className="text-blue-700 dark:text-blue-300">Specific size/color combinations low</div>
                        </div>
                        <div>
                          <div className="font-medium text-blue-800 dark:text-blue-200">Seasonal Items</div>
                          <div className="text-blue-700 dark:text-blue-300">End-of-season clearance needed</div>
                        </div>
                        <div>
                          <div className="font-medium text-blue-800 dark:text-blue-200">Popular Styles</div>
                          <div className="text-blue-700 dark:text-blue-300">High-demand items running low</div>
                        </div>
                        <div>
                          <div className="font-medium text-blue-800 dark:text-blue-200">Slow-Moving Stock</div>
                          <div className="text-blue-700 dark:text-blue-300">Items needing markdown</div>
                        </div>
                      </div>
                    </div>

                    <UniversalLowStockAlerts
                      businessId={businessId}
                      businessType="clothing"
                      alertTypes={['low_stock', 'out_of_stock', 'overstock']}
                      showFilters={true}
                      showSummary={true}
                      layout="full"
                      autoRefresh={true}
                      refreshInterval={60000}
                    />
                  </div>
                )}

                {/* Reports Tab */}
                {activeTab === 'reports' && (
                  <div className="space-y-6">
                    <h3 className="text-lg font-semibold">Clothing Analytics & Reports</h3>

                    {/* Clothing-specific report types */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <button
                        onClick={() => setShowActivityReport(true)}
                        className="card p-4 hover:shadow-lg cursor-pointer transition-shadow text-left"
                      >
                        <div className="text-2xl mb-2">📋</div>
                        <h4 className="font-semibold mb-2 text-primary break-words">Activity Report</h4>
                        <p className="text-sm text-secondary break-words">Daily stock movements, sales & variance detection</p>
                      </button>
                      <div className="card p-4 hover:shadow-lg cursor-pointer">
                        <div className="text-2xl mb-2">📐</div>
                        <h4 className="font-semibold mb-2">Size Distribution Report</h4>
                        <p className="text-sm text-secondary">Analyze size demand patterns</p>
                      </div>

                      <div className="card p-4 hover:shadow-lg cursor-pointer">
                        <div className="text-2xl mb-2">🌈</div>
                        <h4 className="font-semibold mb-2">Color Performance</h4>
                        <p className="text-sm text-secondary">Best and worst selling colors</p>
                      </div>

                      <div className="card p-4 hover:shadow-lg cursor-pointer">
                        <div className="text-2xl mb-2">🌟</div>
                        <h4 className="font-semibold mb-2">Seasonal Analysis</h4>
                        <p className="text-sm text-secondary">Track seasonal performance</p>
                      </div>

                      <div className="card p-4 hover:shadow-lg cursor-pointer">
                        <div className="text-2xl mb-2">🏷️</div>
                        <h4 className="font-semibold mb-2">Brand Performance</h4>
                        <p className="text-sm text-secondary">Compare brand sales and margins</p>
                      </div>

                      <div className="card p-4 hover:shadow-lg cursor-pointer">
                        <div className="text-2xl mb-2">💰</div>
                        <h4 className="font-semibold mb-2">Markdown Analysis</h4>
                        <p className="text-sm text-secondary">Track clearance and discounts</p>
                      </div>

                      <div className="card p-4 hover:shadow-lg cursor-pointer">
                        <div className="text-2xl mb-2">♻️</div>
                        <h4 className="font-semibold mb-2">Sustainability Report</h4>
                        <p className="text-sm text-secondary">Ethical and sustainable inventory</p>
                      </div>
                    </div>

                    {/* Universal stats with clothing focus */}
                    <UniversalInventoryStats
                      businessId={businessId}
                      businessType="clothing"
                      showTrends={true}
                      showBusinessSpecific={true}
                      layout="dashboard"
                    />
                  </div>
                )}

                {/* Transfer History Tab */}
                {activeTab === 'transfers' && (
                  <TransferHistoryPanel businessId={businessId} businessName={currentBusiness?.businessName || ''} />
                )}
              </div>
            </div>
          </div>

          {/* Zero-Out / Edit Values Modal */}
          {zeroOutItem && (
            <ZeroOutInventoryModal
              item={{
                id: zeroOutItem.id,
                name: zeroOutItem.name,
                sku: zeroOutItem.sku,
                sellPrice: zeroOutItem.sellPrice ?? 0,
                currentStock: zeroOutItem.currentStock ?? 0,
                businessId: businessId,
                category: zeroOutItem.category,
              }}
              onClose={() => setZeroOutItem(null)}
              onSuccess={() => setRefreshKey(k => k + 1)}
            />
          )}

          {/* Domain/Category Edit Modal for BarcodeInventoryItems */}
          {invEditItem && (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
              <div className="bg-white dark:bg-gray-800 rounded-lg w-full max-w-md p-6 space-y-4">
                <div className="flex justify-between items-center">
                  <h3 className="text-lg font-semibold">Edit Item: {invEditItem.name}</h3>
                  <button onClick={() => setInvEditItem(null)} className="text-gray-400 hover:text-gray-600 text-xl">×</button>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-medium mb-1">Department</label>
                    <select
                      value={invEditDomainId}
                      onChange={e => { setInvEditDomainId(e.target.value); setInvEditCategoryId('') }}
                      className="w-full border rounded-md px-3 py-2 text-sm bg-white dark:bg-gray-700 dark:border-gray-600"
                    >
                      <option value="">— none —</option>
                      {invEditDomains.map((d: any) => (
                        <option key={d.id} value={d.id}>{d.emoji} {d.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium mb-1">Category</label>
                    <select
                      value={invEditCategoryId}
                      onChange={e => setInvEditCategoryId(e.target.value)}
                      className="w-full border rounded-md px-3 py-2 text-sm bg-white dark:bg-gray-700 dark:border-gray-600"
                    >
                      <option value="">— none —</option>
                      {invEditCategories
                        .filter((c: any) => !invEditDomainId || c.domainId === invEditDomainId || c.id === invEditItem.categoryId)
                        .map((c: any) => (
                          <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>
                        ))}
                    </select>
                    {invEditDomainId && invEditCategoryId && invEditCategories.find((c: any) => c.id === invEditCategoryId)?.domainId !== invEditDomainId && (
                      <p className="text-xs text-amber-600 mt-1">This category will also be linked to the selected department.</p>
                    )}
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button onClick={() => setInvEditItem(null)} className="px-4 py-2 text-sm border rounded-md hover:bg-gray-50 dark:hover:bg-gray-700">Cancel</button>
                  <button
                    onClick={handleInvEditSave}
                    disabled={invEditSaving}
                    className="px-4 py-2 text-sm bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white rounded-md font-medium"
                  >
                    {invEditSaving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Add/Edit Item Form Modal */}
          <UniversalInventoryForm
            businessId={businessId}
            businessType="clothing"
            item={selectedItem}
            onSubmit={handleFormSubmit}
            onCancel={closeEditForm}
            onSilentUpdate={() => setRefreshKey(prev => prev + 1)}
            isOpen={showAddForm}
            mode={selectedItem ? 'edit' : 'create'}
          />

          {/* View Item Details Modal */}
          {showViewModal && selectedItem && (
            <ModalPortal>
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
              <div className="bg-white dark:bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col">
                <div className="p-6 pb-0 shrink-0">
                  {/* Header */}
                  <div className="flex justify-between items-start mb-6">
                    <div>
                      <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100">{selectedItem.name}</h2>
                      <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                        {selectedItem.categoryEmoji && <span className="mr-1">{selectedItem.categoryEmoji}</span>}
                        {selectedItem.category}
                        {selectedItem.subcategory && (
                          <>
                            {' → '}
                            {selectedItem.subcategoryEmoji && <span className="mr-1">{selectedItem.subcategoryEmoji}</span>}
                            {selectedItem.subcategory}
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={closeViewModal}
                      className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                    >
                      ✕
                    </button>
                  </div>
                  {selectedItem.promo && (
                    <div className="mb-4 px-4 py-3 rounded-lg bg-pink-50 dark:bg-pink-900/20 border-2 border-pink-400 dark:border-pink-600">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <span className="font-bold text-sm text-pink-800 dark:text-pink-300">
                          🏷️ {selectedItem.promo.status === 'SCHEDULED' ? 'SALE SCHEDULED' : 'ON SALE NOW'}
                        </span>
                        <span className="text-xs text-pink-700 dark:text-pink-400">
                          {new Date(selectedItem.promo.startAt).toLocaleString()} to {new Date(selectedItem.promo.endAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-2 mt-1.5">
                        <span className="text-sm text-gray-500 dark:text-gray-400 line-through">${Number(selectedItem.promo.originalPrice).toFixed(2)}</span>
                        <span className="text-2xl font-extrabold text-pink-600 dark:text-pink-400">${Number(selectedItem.promo.promoPrice).toFixed(2)}</span>
                        <span className="text-xs font-semibold text-pink-700 dark:text-pink-300 bg-pink-100 dark:bg-pink-900/40 px-1.5 py-0.5 rounded">
                          {selectedItem.promo.discountType === 'FIXED_PRICE' ? 'Fixed Price' : `${selectedItem.promo.discountValue}% OFF`}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="p-6 overflow-y-auto flex-1 min-h-0">
                  {/* Content — details on the left, a large photo filling the
                      right column when one's available (falls back to a
                      placeholder rather than losing the space entirely). */}
                  <div className="flex flex-col-reverse lg:flex-row gap-6">
                  <div className="space-y-6 flex-1 min-w-0">
                    {/* Basic Info */}
                    <div>
                      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 uppercase mb-3">Basic Information</h3>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">SKU</div>
                          <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.sku}</div>
                        </div>
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">Status</div>
                          <div>
                            <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                              selectedItem.isActive ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'
                            }`}>
                              {selectedItem.isActive ? 'Active' : 'Inactive'}
                            </span>
                          </div>
                        </div>
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">Current Stock</div>
                          <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.currentStock} {selectedItem.unit}</div>
                        </div>
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">Supplier</div>
                          <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.supplier || 'Not specified'}</div>
                        </div>
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">Location</div>
                          <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.location || 'Not specified'}</div>
                        </div>
                        {selectedItem.lastChange && (
                          <div className="col-span-2">
                            <div className="text-sm text-gray-500 dark:text-gray-400">Last Modified</div>
                            <div className="font-medium text-gray-900 dark:text-gray-100">
                              {selectedItem.lastChange.type === 'PRICE' ? '💲 Price changed'
                                : selectedItem.lastChange.type === 'STOCK' ? '📦 Stock adjusted'
                                : '✏️ Price & stock changed'}
                              {' '}by {selectedItem.lastChange.byName || 'someone'}
                              <span className="text-sm text-gray-500 dark:text-gray-400 font-normal"> · {new Date(selectedItem.lastChange.at).toLocaleString()}</span>
                            </div>
                            {selectedItem.lastChange.reason && (
                              <div className="text-sm text-gray-500 dark:text-gray-400 italic mt-0.5">"{selectedItem.lastChange.reason}"</div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Pricing */}
                    <div>
                      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 uppercase mb-3">Pricing</h3>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">Cost Price</div>
                          <div className="font-medium text-gray-900 dark:text-gray-100">${selectedItem.costPrice.toFixed(2)}</div>
                        </div>
                        <div>
                          <div className="text-sm text-gray-500 dark:text-gray-400">Sell Price</div>
                          <div className="font-medium text-gray-900 dark:text-gray-100">${selectedItem.sellPrice.toFixed(2)}</div>
                        </div>
                      </div>
                    </div>

                    {/* Clothing-Specific Attributes */}
                    {selectedItem.attributes && Object.keys(selectedItem.attributes).length > 0 && (
                      <div>
                        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 uppercase mb-3">Clothing Details</h3>
                        <div className="grid grid-cols-2 gap-4">
                          {selectedItem.attributes.sizes && selectedItem.attributes.sizes.length > 0 && (
                            <div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Sizes</div>
                              <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.attributes.sizes.join(', ')}</div>
                            </div>
                          )}
                          {selectedItem.attributes.colors && selectedItem.attributes.colors.length > 0 && (
                            <div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Colors</div>
                              <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.attributes.colors.join(', ')}</div>
                            </div>
                          )}
                          {selectedItem.attributes.material && (
                            <div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Material</div>
                              <div className="font-medium text-gray-900 dark:text-gray-100">
                                {Array.isArray(selectedItem.attributes.material)
                                  ? selectedItem.attributes.material.join(', ')
                                  : selectedItem.attributes.material}
                              </div>
                            </div>
                          )}
                          {selectedItem.attributes.brand && (
                            <div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Brand</div>
                              <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.attributes.brand}</div>
                            </div>
                          )}
                          {selectedItem.attributes.season && (
                            <div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Season</div>
                              <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.attributes.season}</div>
                            </div>
                          )}
                          {selectedItem.attributes.gender && (
                            <div>
                              <div className="text-sm text-gray-500 dark:text-gray-400">Gender</div>
                              <div className="font-medium text-gray-900 dark:text-gray-100">{selectedItem.attributes.gender}</div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Description */}
                    {selectedItem.description && (
                      <div>
                        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 uppercase mb-3">Description</h3>
                        <div className="text-gray-900 dark:text-gray-100">{selectedItem.description}</div>
                      </div>
                    )}
                  </div>

                  {/* Photo — large on the right (or a placeholder), instead
                      of not showing an image at all in this modal. */}
                  <div className="lg:w-72 shrink-0">
                    <div className="w-full aspect-square rounded-lg bg-gray-100 dark:bg-gray-700 overflow-hidden flex items-center justify-center sticky top-0">
                      {(selectedItem.imageUrl ?? (selectedItem.imageId ? `/api/images/${selectedItem.imageId}` : null)) ? (
                        <img
                          src={selectedItem.imageUrl ?? `/api/images/${selectedItem.imageId}`}
                          alt={selectedItem.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-6xl">📦</span>
                      )}
                    </div>
                  </div>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex gap-3 p-6 pt-4 border-t border-gray-200 dark:border-gray-700 shrink-0 flex-wrap">
                  <button
                    onClick={() => {
                      handleItemAddToCart(selectedItem)
                      setShowViewModal(false)
                      setSelectedItem(null)
                    }}
                    className="flex-1 bg-green-600 hover:bg-green-700 text-white rounded-md px-3 py-2 text-sm font-medium"
                  >
                    🛒 Add to Cart
                  </button>
                  <button
                    onClick={() => {
                      setShowViewModal(false)
                      // MBM-355: saving / cancelling the edit goes back to the report
                      if (viewReturnTo) { setEditReturnTo(viewReturnTo); setViewReturnTo(null) }
                      handleItemEdit(selectedItem)
                    }}
                    className="flex-1 btn-primary"
                  >
                    ✏️ Edit Item
                  </button>
                  <button
                    onClick={() => {
                      setShowViewModal(false)
                      setInsightsTarget({ type: 'inventory', id: selectedItem.id })
                    }}
                    className="flex-1 btn-secondary"
                  >
                    📈 Insights
                  </button>
                  <button
                    onClick={() => {
                      setShowViewModal(false)
                      setReportItemId(selectedItem.id.startsWith('inv_') ? selectedItem.id.replace(/^inv_/, '') : selectedItem.id)
                      setReportItemName(selectedItem.name)
                      setShowActivityReport(true)
                    }}
                    className="flex-1 btn-secondary"
                  >
                    📊 Activity
                  </button>
                  {selectedItem.promo ? (
                    <button
                      onClick={() => {
                        setShowViewModal(false)
                        router.push('/clothing/promotions')
                      }}
                      className="flex-1 bg-pink-600 hover:bg-pink-700 text-white rounded-md px-3 py-2 text-sm font-medium"
                      title="This item already has an active or scheduled promotion — manage it here"
                    >
                      🏷️ See Promos
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        setShowViewModal(false)
                        const rawId = selectedItem.id.startsWith('inv_') ? selectedItem.id.replace(/^inv_/, '') : selectedItem.id
                        router.push(`/clothing/promotions?productId=${encodeURIComponent(rawId)}&productName=${encodeURIComponent(selectedItem.name)}`)
                      }}
                      className="flex-1 btn-secondary"
                      title="Start a promotional sale for this item"
                    >
                      🏷️ Put on Sale
                    </button>
                  )}
                  <button
                    onClick={closeViewModal}
                    className="flex-1 btn-secondary"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
            </ModalPortal>
          )}

          {/* Item Insights Panel */}
          {insightsTarget && (
            <ItemInsightsPanel
              type={insightsTarget.type}
              itemId={insightsTarget.id}
              businessId={businessId}
              onClose={() => { setInsightsTarget(null); backToReport() }}
            />
          )}

          {/* Loading Overlay for Product Fetch */}
          {isLoadingProduct && (
            <div className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-[70]">
              <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl p-8 max-w-sm w-full mx-4">
                <div className="flex flex-col items-center">
                  <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-purple-600 dark:border-purple-400 mb-4"></div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                    Loading Product...
                  </h3>
                  <p className="text-sm text-gray-600 dark:text-gray-400 text-center">
                    Please wait while we fetch the product details
                  </p>
                </div>
              </div>
            </div>
          )}
        </ContentLayout>
      </BusinessTypeRoute>
    </BusinessProvider>

    {/* BOGO History Modal */}
    {bogoHistoryBaleId && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md flex flex-col max-h-[80vh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-gray-700">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">📋 BOGO Change History</h3>
            <button
              onClick={() => setBogoHistoryBaleId(null)}
              className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-500"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-3">
            {bogoHistoryLoading ? (
              <p className="text-sm text-gray-400 py-6 text-center">Loading…</p>
            ) : bogoHistory.length === 0 ? (
              <p className="text-sm text-gray-400 py-6 text-center">No BOGO changes recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {bogoHistory.map((h) => (
                  <div key={h.id} className="text-xs border border-gray-100 dark:border-gray-700 rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <span className={`font-semibold ${h.action === 'ENABLED' ? 'text-green-600 dark:text-green-400' : 'text-indigo-600 dark:text-indigo-400'}`}>
                        {h.action === 'ENABLED' ? '✅ BOGO Enabled' : '🔄 Ratio Changed'}
                      </span>
                      <span className="text-gray-400">{new Date(h.changedAt).toLocaleString()}</span>
                    </div>
                    <div className="text-gray-600 dark:text-gray-400">
                      {h.action === 'ENABLED' && (
                        <span>Activated with ratio <strong>1+{h.newRatio}</strong></span>
                      )}
                      {h.action === 'RATIO_CHANGED' && (
                        <span>Ratio changed from <strong>1+{h.previousRatio}</strong> → <strong>1+{h.newRatio}</strong></span>
                      )}
                    </div>
                    <div className="text-gray-400 mt-1">By {h.changedBy?.name ?? '—'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="px-5 py-3 border-t border-gray-200 dark:border-gray-700">
            <button
              onClick={() => setBogoHistoryBaleId(null)}
              className="w-full py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Add Stock Panel */}
    {showAddStockPanel && (
      <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
        <div className="w-full max-w-2xl">
          <AddStockPanel
            businessId={businessId}
            initialTab={showAddStockPanel || 'bale'}
            hideTabs
            onClose={() => setShowAddStockPanel(false)}
            onBaleAdded={() => { fetchBales(); setShowAddStockPanel(false) }}
            onPrintReady={(params) => { setShowAddStockPanel(false); setBulkPrintModal({ ...params, compact: !!params.baleId || !!params.productData }) }}
          />
        </div>
      </div>
    )}

    {/* Bulk Stock Panel */}
    {showBulkStockPanel && currentBusiness && (
      <BulkStockPanel
        businessId={businessId}
        businessName={currentBusiness.businessName}
        businessType={currentBusiness.businessType}
        onClose={() => { setShowBulkStockPanel(false); setRefreshKey(k => k + 1); fetchStats() }}
        initialMode={bulkStockInitialMode}
      />
    )}

    {/* Stock Take Reports */}
    {showStockTakeReports && currentBusiness && (
      <StockTakeReportsList
        businessId={businessId}
        businessName={currentBusiness.businessName}
        canManage={canAccessFinancialData}
        onClose={() => { setShowStockTakeReports(false); setRefreshKey(k => k + 1); fetchStats() }}
      />
    )}

    <InventoryActivityReportModal
      isOpen={showActivityReport}
      onClose={() => { setShowActivityReport(false); setReportItemId(null); setReportItemName(''); backToReport() }}
      businessId={businessId}
      businessName={currentBusiness?.businessName}
      itemId={reportItemId ?? undefined}
      itemName={reportItemName || undefined}
    />

    {mergeMode && selectedMergeItems.size >= 2 && (
      <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 bg-indigo-600 text-white px-5 py-3 rounded-full shadow-xl">
        <span className="text-sm font-medium">{selectedMergeItems.size} items selected</span>
        <button onClick={() => setShowMergeModal(true)} className="px-4 py-1.5 bg-white text-indigo-700 rounded-full text-sm font-bold hover:bg-indigo-50">Merge</button>
        <button onClick={() => setSelectedMergeItems(new Map())} className="text-indigo-200 hover:text-white text-xs">Clear</button>
      </div>
    )}
    {showMergeModal && currentBusinessId && (
      <MergeInventoryModal
        businessId={currentBusinessId}
        products={Array.from(selectedMergeItems.values())}
        onClose={() => setShowMergeModal(false)}
        onMerged={() => { setShowMergeModal(false); setMergeMode(false); setSelectedMergeItems(new Map()); setRefreshKey(k => k + 1) }}
      />
    )}

    {/* Print History Modal */}
    {printHistoryBaleId && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-lg flex flex-col max-h-[80vh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-gray-700">
            <div>
              <h3 className="font-semibold text-base">Print History</h3>
              {printHistoryBale && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {printHistoryBale.category?.name} — Batch {printHistoryBale.batchNumber}
                </p>
              )}
            </div>
            <button onClick={() => { setPrintHistoryBaleId(null); setPrintHistoryBale(null) }} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-3">
            {printHistoryLoading ? (
              <p className="text-sm text-gray-400 py-6 text-center">Loading…</p>
            ) : printHistory.length === 0 ? (
              <p className="text-sm text-gray-400 py-6 text-center">No print history recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {printHistory.map((h: any) => (
                  <div key={h.id} className="text-xs border border-gray-100 dark:border-gray-700 rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-gray-700 dark:text-gray-300">
                        {h.quantity} label{h.quantity !== 1 ? 's' : ''} printed
                      </span>
                      <span className="text-gray-400">{new Date(h.printedAt).toLocaleString()}</span>
                    </div>
                    <div className="text-gray-500 dark:text-gray-400 space-y-0.5">
                      {h.templateName && <div>Template: {h.templateName}</div>}
                      {h.printerName && <div>By: {h.printerName}</div>}
                      {h.notes && <div>Note: {h.notes}</div>}
                    </div>
                    <button
                      onClick={() => {
                        setPrintHistoryBaleId(null)
                        setBulkPrintModal({ baleId: h.baleId, qty: h.quantity, templateId: h.templateId ?? undefined, compact: true })
                      }}
                      className="mt-2 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Reprint
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="px-5 py-3 border-t border-gray-200 dark:border-gray-700 flex gap-2">
            <button
              onClick={() => {
                const id = printHistoryBaleId!
                setPrintHistoryBaleId(null)
                setPrintHistoryBale(null)
                setBulkPrintModal({ baleId: id, compact: true })
              }}
              className="flex-1 py-2 text-sm rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium"
            >
              Print Labels
            </button>
            <button
              onClick={() => { setPrintHistoryBaleId(null); setPrintHistoryBale(null) }}
              className="flex-1 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Bulk Print Modal */}
    {bulkPrintModal && (
      <BulkPrintModal
        isOpen={!!bulkPrintModal}
        onClose={() => setBulkPrintModal(null)}
        baleId={bulkPrintModal.baleId}
        qty={bulkPrintModal.qty}
        templateId={bulkPrintModal.templateId}
        businessId={businessId}
        productData={bulkPrintModal.productData}
        lockTemplate={!!bulkPrintModal.templateId}
        compact={bulkPrintModal.compact ?? (!!bulkPrintModal.baleId || !!bulkPrintModal.productData)}
      />
    )}
    </>
  )
}

export default function ClothingInventoryPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900"></div>
      </div>
    }>
      <ClothingInventoryContent />
    </Suspense>
  )
}