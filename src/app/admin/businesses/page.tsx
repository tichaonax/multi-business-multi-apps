'use client'


// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';
import { useState, useEffect } from 'react'
import { useSession } from 'next-auth/react'
import { useSearchParams } from 'next/navigation'
import { ContentLayout } from '@/components/layout/content-layout'
import { isSystemAdmin } from '@/lib/permission-utils'
import { formatDateByFormat } from '@/lib/country-codes'
import { useDateFormat } from '@/contexts/settings-context'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { useBusinessRegistrationClosed } from '@/hooks/use-business-registration-closed' // MBM-384
import { RentAccountSetupForm, defaultRentAccountFormData, validateRentAccountFormData, type RentAccountFormData } from '@/components/rent-account/rent-account-setup-form'
import { RentAccountSetupModal } from '@/components/rent-account/rent-account-setup-modal'
import { RentAccountManageModal } from '@/components/rent-account/rent-account-manage-modal'
import { ModalPortal } from '@/components/ui/modal-portal'
import { getBusinessColor } from '@/lib/cash-position/business-color'

interface Business {
  id: string
  name: string
  type: string
  description: string | null
  isActive: boolean
  displayColor: string | null
  wifiIntegrationEnabled: boolean
  couponsEnabled: boolean
  showTestData: boolean
  receiptReturnPolicy: string | null
  taxIncludedInPrice: boolean
  taxRate: number | null
  taxLabel: string | null
  createdAt: string
  createdBy: string
}

export default function AdminBusinessesPage() {
  const { data: session } = useSession()
  const searchParams = useSearchParams()
  const { format: globalDateFormat } = useDateFormat()
  const { refreshBusinesses } = useBusinessPermissionsContext()
  const registrationClosed = useBusinessRegistrationClosed() // MBM-384: the system administrator's job
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [loading, setLoading] = useState(true)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showDetailsModal, setShowDetailsModal] = useState(false)
  const [detailsModalMode, setDetailsModalMode] = useState<'view' | 'edit'>('view')
  const [selectedBusiness, setSelectedBusiness] = useState<Business | null>(null)
  const [formData, setFormData] = useState({
    name: '',
    type: 'retail',
    description: '',
    displayColor: '',
    wifiIntegrationEnabled: false,
    couponsEnabled: false,
    showTestData: false,
    receiptReturnPolicy: 'All sales are final, returns not accepted',
    taxIncludedInPrice: true,
    taxRate: '',
    taxLabel: ''
  })
  const [creating, setCreating] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [message, setMessage] = useState('')

  // Live WiFi integration status (fetched when edit modal opens)
  const [editWifiStatus, setEditWifiStatus] = useState<{ r710: boolean; esp32: boolean } | null>(null)

  // Rent account state
  const [createRentAccount, setCreateRentAccount] = useState(false)
  const [rentFormData, setRentFormData] = useState<RentAccountFormData>(defaultRentAccountFormData())
  const [showRentSetupModal, setShowRentSetupModal] = useState(false)
  const [showRentManageModal, setShowRentManageModal] = useState(false)
  const [rentModalBusiness, setRentModalBusiness] = useState<Business | null>(null)
  const [businessRentStatus, setBusinessRentStatus] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (session?.user && isSystemAdmin(session.user)) {
      fetchBusinesses()
    }
  }, [session])

  // Auto-open edit modal when ?edit=<businessId> is in the URL
  useEffect(() => {
    const editId = searchParams?.get('edit')
    if (!editId || businesses.length === 0) return
    const target = businesses.find(b => b.id === editId)
    if (target) handleEdit(target)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, businesses])

  const fetchBusinesses = async () => {
    try {
      const response = await fetch('/api/admin/businesses')
      if (response.ok) {
        const data = await response.json()
        setBusinesses(data)
        // Load rent account status for each business in parallel
        const rentChecks = await Promise.all(
          data.map((b: Business) =>
            fetch(`/api/rent-account/${b.id}/balance`)
              .then(r => r.ok ? r.json() : { hasRentAccount: false })
              .then((r: any) => [b.id, !!r.hasRentAccount] as [string, boolean])
              .catch(() => [b.id, false] as [string, boolean])
          )
        )
        setBusinessRentStatus(Object.fromEntries(rentChecks))
      }
    } catch (error) {
      console.error('Failed to fetch businesses:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreating(true)
    setMessage('')

    // Validate rent form if enabled
    if (createRentAccount) {
      const rentError = validateRentAccountFormData(rentFormData)
      if (rentError) {
        setMessage(`Error: ${rentError}`)
        setCreating(false)
        return
      }
    }

    try {
      const response = await fetch('/api/admin/businesses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      })

      const result = await response.json()

      if (response.ok) {
        // Create rent account if requested
        if (createRentAccount && result.business?.id) {
          try {
            await fetch(`/api/rent-account/${result.business.id}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                monthlyRentAmount: parseFloat(rentFormData.monthlyRentAmount),
                operatingDaysPerMonth: parseInt(rentFormData.operatingDaysPerMonth),
                rentDueDay: parseInt(rentFormData.rentDueDay),
                landlordSupplierId: rentFormData.landlordSupplierId,
                autoTransferOnEOD: rentFormData.autoTransferOnEOD,
              }),
            })
          } catch {
            // Non-fatal: business was created, rent account creation failed
            setMessage(`Business "${formData.name}" created but rent account setup failed. Use Edit to retry.`)
          }
        }
        if (!message.includes('rent account setup failed')) {
          setMessage(`Business "${formData.name}" created successfully!`)
        }
        setFormData({
          name: '',
          type: 'retail',
          description: '',
          displayColor: '',
          wifiIntegrationEnabled: false,
          receiptReturnPolicy: 'All sales are final, returns not accepted',
          taxIncludedInPrice: true,
          taxRate: '',
          taxLabel: ''
        })
        setCreateRentAccount(false)
        setRentFormData(defaultRentAccountFormData())
        setShowCreateModal(false)
        fetchBusinesses() // Refresh the list
        await refreshBusinesses() // Update header/sidebar
      } else {
        setMessage(`Error: ${result.error}`)
      }
    } catch (error) {
      setMessage('Failed to create business')
    } finally {
      setCreating(false)
    }
  }

  const handleEdit = (business: Business) => {
    setSelectedBusiness(business)
    setFormData({
      name: business.name,
      type: business.type,
      description: business.description || '',
      displayColor: business.displayColor || '',
      wifiIntegrationEnabled: business.wifiIntegrationEnabled || false,
      couponsEnabled: business.couponsEnabled || false,
      showTestData: business.showTestData || false,
      receiptReturnPolicy: business.receiptReturnPolicy || 'All sales are final, returns not accepted',
      taxIncludedInPrice: business.taxIncludedInPrice ?? true,
      taxRate: business.taxRate?.toString() || '',
      taxLabel: business.taxLabel || ''
    })
    setEditWifiStatus(null) // reset while fetching
    // Fetch real integration status from actual integration records
    Promise.all([
      fetch(`/api/r710/integration?businessId=${business.id}`).then(r => r.ok ? r.json() : { hasIntegration: false }).catch(() => ({ hasIntegration: false })),
      fetch(`/api/wifi-portal/integration?businessId=${business.id}`).then(r => ({ ok: r.ok })).catch(() => ({ ok: false }))
    ]).then(([r710Data, esp32Data]) => {
      setEditWifiStatus({
        r710: !!r710Data.hasIntegration,
        esp32: !!(esp32Data as any).ok
      })
    })
    setShowEditModal(true)
  }

  const handleUpdateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedBusiness) return

    setUpdating(true)
    setMessage('')

    try {
      const response = await fetch(`/api/admin/businesses/${selectedBusiness.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      })

      const result = await response.json()

      if (response.ok) {
        setMessage(`Business "${formData.name}" updated successfully!`)
        setShowEditModal(false)
        setSelectedBusiness(null)
        fetchBusinesses() // Refresh the list
        await refreshBusinesses() // Update header/sidebar
      } else {
        setMessage(`Error: ${result.error}`)
      }
    } catch (error) {
      setMessage('Failed to update business')
    } finally {
      setUpdating(false)
    }
  }

  const handleViewDetails = (business: Business) => {
    setSelectedBusiness(business)
    setDetailsModalMode('view')
    setShowDetailsModal(true)
  }

  const closeModals = () => {
    setShowCreateModal(false)
    setShowEditModal(false)
    setShowDetailsModal(false)
    setDetailsModalMode('view')
    setSelectedBusiness(null)
    setCreateRentAccount(false)
    setRentFormData(defaultRentAccountFormData())
    setFormData({
      name: '',
      type: 'retail',
      description: '',
      displayColor: '',
      wifiIntegrationEnabled: false,
      receiptReturnPolicy: 'All sales are final, returns not accepted',
      taxIncludedInPrice: true,
      taxRate: '',
      taxLabel: ''
    })
  }

  const handleEditFromDetails = () => {
    if (selectedBusiness) {
      setFormData({
        name: selectedBusiness.name,
        type: selectedBusiness.type,
        description: selectedBusiness.description || '',
        displayColor: selectedBusiness.displayColor || '',
        wifiIntegrationEnabled: selectedBusiness.wifiIntegrationEnabled || false,
        couponsEnabled: selectedBusiness.couponsEnabled || false,
        showTestData: selectedBusiness.showTestData || false,
        receiptReturnPolicy: selectedBusiness.receiptReturnPolicy || 'All sales are final, returns not accepted',
        taxIncludedInPrice: selectedBusiness.taxIncludedInPrice ?? true,
        taxRate: selectedBusiness.taxRate?.toString() || '',
        taxLabel: selectedBusiness.taxLabel || ''
      })
      setDetailsModalMode('edit')
    }
  }

  const handleUpdateFromDetails = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedBusiness) return

    setUpdating(true)
    setMessage('')

    try {
      const response = await fetch(`/api/admin/businesses/${selectedBusiness.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      })

      const result = await response.json()

      if (response.ok) {
        setMessage(`Business "${formData.name}" updated successfully!`)
        setDetailsModalMode('view')
        setSelectedBusiness({ ...selectedBusiness, ...formData })
        fetchBusinesses() // Refresh the list
        await refreshBusinesses() // Update header/sidebar
      } else {
        setMessage(`Error: ${result.error}`)
      }
    } catch (error) {
      setMessage('Failed to update business')
    } finally {
      setUpdating(false)
    }
  }

  if (!session) {
    return (
      <ContentLayout title="🏢 Business Management">
        <div className="text-center py-8">
          <p className="text-secondary">Please sign in to access business management.</p>
        </div>
      </ContentLayout>
    )
  }

  if (!isSystemAdmin(session.user)) {
    return (
      <ContentLayout title="🏢 Business Management">
        <div className="text-center py-8">
          <p className="text-secondary">You don't have permission to manage businesses.</p>
        </div>
      </ContentLayout>
    )
  }

  if (loading) {
    return (
      <ContentLayout title="🏢 Business Management">
        <div className="text-center py-8">
          <p className="text-secondary">Loading businesses...</p>
        </div>
      </ContentLayout>
    )
  }

  return (
    <ContentLayout
      title="🏢 Business Management"
      breadcrumb={[
        { label: 'Dashboard', href: '/dashboard' },
        { label: 'Admin', href: '/admin' },
        { label: 'Businesses', isActive: true }
      ]}
      headerActions={registrationClosed ? undefined : (
        <button
          onClick={() => setShowCreateModal(true)}
          className="btn-primary"
        >
          Create New Business
        </button>
      )}
      maxWidth="6xl"
    >
      {message && (
        <div className={`mb-6 p-4 rounded-md ${
          message.includes('Error') 
            ? 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-200' 
            : 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-200'
        }`}>
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {businesses.map((business) => (
          <div key={business.id} className="card p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-primary flex items-center gap-2">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: getBusinessColor({ id: business.id, displayColor: business.displayColor }) }}
                />
                {business.name}
              </h3>
              <span className={`px-2 py-1 text-xs font-medium rounded-full ${
                business.isActive 
                  ? 'bg-green-100 text-green-800 dark:bg-green-800 dark:text-green-200'
                  : 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200'
              }`}>
                {business.isActive ? 'Active' : 'Inactive'}
              </span>
            </div>
            
            <div className="space-y-2 text-sm">
              <p><span className="font-medium text-secondary">Type:</span> <span className="text-primary">{business.type}</span></p>
              <p><span className="font-medium text-secondary">ID:</span> <span className="text-primary font-mono text-xs">{business.id}</span></p>
              {business.description && (
                <p><span className="font-medium text-secondary">Description:</span> <span className="text-primary">{business.description}</span></p>
              )}
              <p><span className="font-medium text-secondary">Created:</span> <span className="text-primary">{formatDateByFormat(business.createdAt, globalDateFormat)}</span></p>
            </div>

            <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
              <button 
                onClick={() => handleEdit(business)}
                className="btn-secondary text-sm mr-2"
              >
                Edit
              </button>
              <button 
                onClick={() => handleViewDetails(business)}
                className="btn-secondary text-sm"
              >
                View Details
              </button>
            </div>
          </div>
        ))}

        {businesses.length === 0 && (
          <div className="col-span-full text-center py-12">
            <p className="text-secondary mb-4">No businesses found.</p>
            {!registrationClosed && <button
              onClick={() => setShowCreateModal(true)}
              className="btn-primary"
            >
              Create Your First Business
            </button>}
          </div>
        )}
      </div>

      {/* Create Business Modal */}
      {showCreateModal && (
        <ModalPortal>
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-md w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-gray-200 dark:border-gray-700 shrink-0">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-semibold text-primary">Create New Business</h2>
                <button
                  onClick={closeModals}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                >
                  ✕
                </button>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div>
                  <label className="block text-sm font-medium text-secondary mb-2">
                    Business Name *
                  </label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) => setFormData({...formData, name: e.target.value})}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                    required
                    placeholder="Enter business name"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary mb-2">
                    Business Type *
                  </label>
                  <select
                    value={formData.type}
                    onChange={(e) => setFormData({...formData, type: e.target.value})}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  >
                    <option value="retail">Retail</option>
                    <option value="restaurant">Restaurant</option>
                    <option value="construction">Construction</option>
                    <option value="clothing">Clothing</option>
                    <option value="grocery">Grocery</option>
                    <option value="hardware">Hardware</option>
                    <option value="consulting">Consulting</option>
                    <option value="services">Services</option>
                    <option value="technology">Technology</option>
                    <option value="manufacturing">Manufacturing</option>
                    <option value="healthcare">Healthcare</option>
                    <option value="education">Education</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-secondary mb-2">
                    Description
                  </label>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData({...formData, description: e.target.value})}
                    rows={3}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                    placeholder="Optional description"
                  />
                </div>

                {/* MBM-287: consistent business colour across the dashboard,
                    Cash Bucket, and reports — optional, falls back to a
                    deterministic auto-assigned colour when left blank. */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Display Colour
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      value={formData.displayColor || '#2563eb'}
                      onChange={(e) => setFormData({...formData, displayColor: e.target.value})}
                      className="h-9 w-14 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 cursor-pointer"
                    />
                    <span className="text-xs text-secondary">
                      {formData.displayColor || 'Not set — an automatic colour will be used'}
                    </span>
                    {formData.displayColor && (
                      <button
                        type="button"
                        onClick={() => setFormData({...formData, displayColor: ''})}
                        className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Reset to automatic
                      </button>
                    )}
                  </div>
                </div>

                {/* WiFi Integration Toggle - Only for restaurant and grocery */}
                {(formData.type === 'restaurant' || formData.type === 'grocery') && (
                  <div className="flex items-center justify-between p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-md">
                    <div className="flex-1">
                      <label htmlFor="wifiIntegration" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                        Enable WiFi Integration
                      </label>
                      <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                        Allow this {formData.type} to sell WiFi access tokens and manage WiFi portal integration
                      </span>
                    </div>
                    <input
                      id="wifiIntegration"
                      type="checkbox"
                      checked={formData.wifiIntegrationEnabled}
                      onChange={(e) => setFormData({...formData, wifiIntegrationEnabled: e.target.checked})}
                      className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                    />
                  </div>
                )}

                {/* Coupons Toggle */}
                <div className="flex items-center justify-between">
                  <div>
                    <label htmlFor="couponsEnabled" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                      Enable Coupons
                    </label>
                    <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                      Allow coupon discounts at POS for this business
                    </span>
                  </div>
                  <input
                    id="couponsEnabled"
                    type="checkbox"
                    checked={formData.couponsEnabled}
                    onChange={(e) => setFormData({...formData, couponsEnabled: e.target.checked})}
                    className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                  />
                </div>

                {/* Show Test Data Toggle */}
                <div className="flex items-center justify-between">
                  <div>
                    <label htmlFor="showTestData" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                      Show Test Data
                    </label>
                    <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                      Show products/menu items with "[test]" in the name at POS (for testing only)
                    </span>
                  </div>
                  <input
                    id="showTestData"
                    type="checkbox"
                    checked={formData.showTestData}
                    onChange={(e) => setFormData({...formData, showTestData: e.target.checked})}
                    className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                  />
                </div>

                {/* Receipt Configuration Section */}
                <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
                  <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Receipt Configuration</h3>

                  <div>
                    <label className="block text-sm font-medium text-secondary mb-2">
                      Return Policy Message
                    </label>
                    <textarea
                      value={formData.receiptReturnPolicy}
                      onChange={(e) => setFormData({...formData, receiptReturnPolicy: e.target.value})}
                      rows={2}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder="All sales are final, returns not accepted"
                    />
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      This message will be printed on all receipts
                    </p>
                  </div>

                  <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                    <div className="flex-1">
                      <label htmlFor="taxIncluded" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                        Tax Included in Price
                      </label>
                      <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                        When enabled, tax is included in product prices. When disabled, tax will be calculated separately at checkout.
                      </span>
                    </div>
                    <input
                      id="taxIncluded"
                      type="checkbox"
                      checked={formData.taxIncludedInPrice}
                      onChange={(e) => setFormData({...formData, taxIncludedInPrice: e.target.checked})}
                      className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 ml-3"
                    />
                  </div>

                  {!formData.taxIncludedInPrice && (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-secondary mb-2">
                          Tax Rate (%)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max="100"
                          value={formData.taxRate}
                          onChange={(e) => setFormData({...formData, taxRate: e.target.value})}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                          placeholder="e.g., 13.50"
                        />
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          Enter the tax percentage (e.g., 13.50 for 13.5%)
                        </p>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-secondary mb-2">
                          Tax Label
                        </label>
                        <input
                          type="text"
                          value={formData.taxLabel}
                          onChange={(e) => setFormData({...formData, taxLabel: e.target.value})}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                          placeholder="e.g., VAT, Sales Tax, GST"
                        />
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          How the tax will be labeled on receipts (optional)
                        </p>
                      </div>
                    </>
                  )}
                </div>

                {/* Rent Account Section */}
                <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                  <div className="flex items-center justify-between">
                    <div>
                      <label htmlFor="createRentAccount" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                        🏠 Create Rent Account
                      </label>
                      <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                        Automatically save a portion of daily sales towards monthly rent
                      </span>
                    </div>
                    <input
                      id="createRentAccount"
                      type="checkbox"
                      checked={createRentAccount}
                      onChange={e => setCreateRentAccount(e.target.checked)}
                      className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                    />
                  </div>
                  {createRentAccount && (
                    <RentAccountSetupForm
                      businessType={formData.type}
                      value={rentFormData}
                      onChange={setRentFormData}
                      disabled={creating}
                    />
                  )}
                </div>

              </div>
              <div className="flex gap-3 p-6 pt-4 shrink-0">
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-primary disabled:opacity-50"
                >
                  {creating ? 'Creating...' : 'Create Business'}
                </button>
                <button
                  type="button"
                  onClick={closeModals}
                  disabled={creating}
                  className="btn-secondary"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Edit Business Modal */}
      {showEditModal && selectedBusiness && (
        <ModalPortal>
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-gray-200 dark:border-gray-700 shrink-0">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-semibold text-primary">Edit Business</h2>
                <button
                  onClick={closeModals}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                >
                  ✕
                </button>
              </div>
            </div>

            <form onSubmit={handleUpdateSubmit} className="flex flex-col flex-1 min-h-0">
              <div className="p-6 space-y-6 overflow-y-auto flex-1 min-h-0">
                {/* Two-column layout on desktop */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">

                  {/* Left column: identity fields */}
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-2">
                        Business Name *
                      </label>
                      <input
                        type="text"
                        value={formData.name}
                        onChange={(e) => setFormData({...formData, name: e.target.value})}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-secondary mb-2">
                        Business Type *
                      </label>
                      <select
                        value={formData.type}
                        onChange={(e) => setFormData({...formData, type: e.target.value})}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                        required
                      >
                        <option value="retail">Retail</option>
                        <option value="restaurant">Restaurant</option>
                        <option value="construction">Construction</option>
                        <option value="clothing">Clothing</option>
                        <option value="grocery">Grocery</option>
                        <option value="hardware">Hardware</option>
                        <option value="consulting">Consulting</option>
                        <option value="services">Services</option>
                        <option value="technology">Technology</option>
                        <option value="manufacturing">Manufacturing</option>
                        <option value="healthcare">Healthcare</option>
                        <option value="education">Education</option>
                        <option value="other">Other</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-secondary mb-2">
                        Description
                      </label>
                      <textarea
                        value={formData.description}
                        onChange={(e) => setFormData({...formData, description: e.target.value})}
                        rows={5}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    {/* MBM-287: consistent business colour across the dashboard,
                        Cash Bucket, and reports — optional, falls back to a
                        deterministic auto-assigned colour when left blank. */}
                    <div>
                      <label className="block text-sm font-medium text-secondary mb-2">
                        Display Colour
                      </label>
                      <div className="flex items-center gap-3">
                        <input
                          type="color"
                          value={formData.displayColor || '#2563eb'}
                          onChange={(e) => setFormData({...formData, displayColor: e.target.value})}
                          className="h-9 w-14 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 cursor-pointer"
                        />
                        <span className="text-xs text-secondary">
                          {formData.displayColor || 'Not set — an automatic colour will be used'}
                        </span>
                        {formData.displayColor && (
                          <button
                            type="button"
                            onClick={() => setFormData({...formData, displayColor: ''})}
                            className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            Reset to automatic
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right column: toggles & receipt config */}
                  <div className="space-y-4">
                    {/* WiFi Integration Status — read-only, derived from actual integration records */}
                    {(formData.type === 'restaurant' || formData.type === 'grocery') && (
                      <div className="p-4 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium text-gray-900 dark:text-gray-100">📶 WiFi Integration Status</span>
                          {editWifiStatus === null && (
                            <span className="text-xs text-gray-400">Checking…</span>
                          )}
                        </div>
                        {editWifiStatus !== null && (
                          <div className="grid grid-cols-2 gap-2">
                            <div className={`flex items-center gap-2 px-3 py-2 rounded text-xs font-medium ${
                              editWifiStatus.r710
                                ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-700'
                                : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-gray-600'
                            }`}>
                              <span>{editWifiStatus.r710 ? '✓' : '○'}</span>
                              <span>R710 Portal {editWifiStatus.r710 ? 'Active' : 'Not set up'}</span>
                            </div>
                            <div className={`flex items-center gap-2 px-3 py-2 rounded text-xs font-medium ${
                              editWifiStatus.esp32
                                ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-700'
                                : 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-gray-600'
                            }`}>
                              <span>{editWifiStatus.esp32 ? '✓' : '○'}</span>
                              <span>ESP32 Portal {editWifiStatus.esp32 ? 'Active' : 'Not set up'}</span>
                            </div>
                          </div>
                        )}
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          Manage integrations from the WiFi Portal pages. Active integrations are configured independently of this setting.
                        </p>
                      </div>
                    )}

                    {/* Coupons Toggle */}
                    <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                      <div>
                        <label htmlFor="couponsEnabled" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                          Enable Coupons
                        </label>
                        <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                          Allow coupon discounts at POS for this business
                        </span>
                      </div>
                      <input
                        id="couponsEnabled"
                        type="checkbox"
                        checked={formData.couponsEnabled}
                        onChange={(e) => setFormData({...formData, couponsEnabled: e.target.checked})}
                        className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                      />
                    </div>

                    {/* Show Test Data Toggle */}
                    <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                      <div>
                        <label htmlFor="showTestDataDetails" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                          Show Test Data
                        </label>
                        <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                          Show products/menu items with "[test]" in the name at POS (for testing only)
                        </span>
                      </div>
                      <input
                        id="showTestDataDetails"
                        type="checkbox"
                        checked={formData.showTestData}
                        onChange={(e) => setFormData({...formData, showTestData: e.target.checked})}
                        className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 dark:focus:ring-blue-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                      />
                    </div>

                    {/* Receipt Configuration */}
                    <div className="pt-3 border-t border-gray-200 dark:border-gray-700 space-y-4">
                      <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Receipt Configuration</h3>

                      <div>
                        <label className="block text-sm font-medium text-secondary mb-2">
                          Return Policy Message
                        </label>
                        <textarea
                          value={formData.receiptReturnPolicy}
                          onChange={(e) => setFormData({...formData, receiptReturnPolicy: e.target.value})}
                          rows={2}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                          placeholder="All sales are final, returns not accepted"
                        />
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          This message will be printed on all receipts
                        </p>
                      </div>

                      <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                        <div className="flex-1">
                          <label htmlFor="taxIncludedEdit" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                            Tax Included in Price
                          </label>
                          <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                            When enabled, tax is included in product prices. When disabled, tax will be calculated separately at checkout.
                          </span>
                        </div>
                        <input
                          id="taxIncludedEdit"
                          type="checkbox"
                          checked={formData.taxIncludedInPrice}
                          onChange={(e) => setFormData({...formData, taxIncludedInPrice: e.target.checked})}
                          className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 ml-3"
                        />
                      </div>

                      {!formData.taxIncludedInPrice && (
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-2">
                              Tax Rate (%)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max="100"
                              value={formData.taxRate}
                              onChange={(e) => setFormData({...formData, taxRate: e.target.value})}
                              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                              placeholder="e.g., 13.50"
                            />
                            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                              e.g., 13.50 for 13.5%
                            </p>
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-secondary mb-2">
                              Tax Label
                            </label>
                            <input
                              type="text"
                              value={formData.taxLabel}
                              onChange={(e) => setFormData({...formData, taxLabel: e.target.value})}
                              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-primary focus:outline-none focus:ring-2 focus:ring-blue-500"
                              placeholder="e.g., VAT, GST"
                            />
                            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                              Label on receipts (optional)
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Rent Account Section — full width */}
                <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                  <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3">🏠 Rent Account</h3>
                  {selectedBusiness && businessRentStatus[selectedBusiness.id] ? (
                    <button
                      type="button"
                      onClick={() => {
                        setRentModalBusiness(selectedBusiness)
                        setShowRentManageModal(true)
                      }}
                      className="w-full px-4 py-2.5 text-sm font-medium text-orange-700 dark:text-orange-300 bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-700 rounded-md hover:bg-orange-100 dark:hover:bg-orange-900/30 text-left flex items-center gap-2"
                    >
                      <span>⚙️ Manage Rent Account</span>
                      <span className="ml-auto text-xs text-orange-500">Active ✓</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setRentModalBusiness(selectedBusiness)
                        setShowRentSetupModal(true)
                      }}
                      className="w-full px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-50 dark:bg-gray-800 border border-dashed border-gray-300 dark:border-gray-600 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 text-left flex items-center gap-2"
                    >
                      <span>+ Create Rent Account</span>
                      <span className="ml-auto text-xs text-gray-400">Not set up</span>
                    </button>
                  )}
                </div>

              </div>
              <div className="flex gap-3 p-6 pt-2 shrink-0">
                <button
                  type="submit"
                  disabled={updating}
                  className="btn-primary disabled:opacity-50"
                >
                  {updating ? 'Updating...' : 'Update Business'}
                </button>
                <button
                  type="button"
                  onClick={closeModals}
                  disabled={updating}
                  className="btn-secondary"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* View/Edit Details Modal */}
      {showDetailsModal && selectedBusiness && (
        <ModalPortal>
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="card max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-gray-200 dark:border-gray-700 shrink-0">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-semibold text-primary">
                  {detailsModalMode === 'view' ? 'Business Details' : 'Edit Business Details'}
                </h2>
                <button
                  onClick={closeModals}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 min-h-0">
            {detailsModalMode === 'view' ? (
              <div className="p-6 space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">Business Name</h3>
                    <p className="text-primary font-semibold">{selectedBusiness.name}</p>
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">Business Type</h3>
                    <p className="text-primary">{selectedBusiness.type}</p>
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">Status</h3>
                    <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${
                      selectedBusiness.isActive
                        ? 'bg-green-100 text-green-800 dark:bg-green-800 dark:text-green-200'
                        : 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200'
                    }`}>
                      {selectedBusiness.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">Created Date</h3>
                    <p className="text-primary">{formatDateByFormat(selectedBusiness.createdAt, globalDateFormat)}</p>
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-medium text-secondary mb-2">Business ID</h3>
                  <p className="text-primary font-mono text-sm bg-gray-50 dark:bg-gray-800 p-2 rounded border">
                    {selectedBusiness.id}
                  </p>
                </div>

                {selectedBusiness.description && (
                  <div>
                    <h3 className="text-sm font-medium text-secondary mb-2">Description</h3>
                    <p className="text-primary">{selectedBusiness.description}</p>
                  </div>
                )}

                <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                  <button
                    onClick={handleEditFromDetails}
                    className="btn-primary mr-3"
                  >
                    Edit Business
                  </button>
                  <button
                    onClick={closeModals}
                    className="btn-secondary"
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-6">
                <form onSubmit={handleUpdateFromDetails} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-2">
                      Business Name *
                    </label>
                    <input
                      type="text"
                      value={formData.name}
                      onChange={(e) => setFormData({...formData, name: e.target.value})}
                      className="input-field"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-secondary mb-2">
                      Business Type *
                    </label>
                    <select
                      value={formData.type}
                      onChange={(e) => setFormData({...formData, type: e.target.value})}
                      className="input-field"
                      required
                    >
                      <option value="retail">Retail</option>
                      <option value="restaurant">Restaurant</option>
                      <option value="construction">Construction</option>
                      <option value="clothing">Clothing</option>
                      <option value="grocery">Grocery</option>
                      <option value="hardware">Hardware</option>
                      <option value="consulting">Consulting</option>
                      <option value="services">Services</option>
                      <option value="technology">Technology</option>
                      <option value="manufacturing">Manufacturing</option>
                      <option value="healthcare">Healthcare</option>
                      <option value="education">Education</option>
                      <option value="other">Other</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-secondary mb-2">
                      Description
                    </label>
                    <textarea
                      value={formData.description}
                      onChange={(e) => setFormData({...formData, description: e.target.value})}
                      rows={3}
                      className="input-field"
                      placeholder="Optional description"
                    />
                  </div>

                  {/* MBM-287: consistent business colour across the
                      dashboard, Cash Bucket, and reports. */}
                  <div>
                    <label className="block text-sm font-medium text-secondary mb-2">
                      Display Colour
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        type="color"
                        value={formData.displayColor || '#2563eb'}
                        onChange={(e) => setFormData({...formData, displayColor: e.target.value})}
                        className="h-9 w-14 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 cursor-pointer"
                      />
                      <span className="text-xs text-secondary">
                        {formData.displayColor || 'Not set — an automatic colour will be used'}
                      </span>
                      {formData.displayColor && (
                        <button
                          type="button"
                          onClick={() => setFormData({...formData, displayColor: ''})}
                          className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          Reset to automatic
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Rent Account Section */}
                  <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3">🏠 Rent Account</h3>
                    {selectedBusiness && businessRentStatus[selectedBusiness.id] ? (
                      <button
                        type="button"
                        onClick={() => {
                          setRentModalBusiness(selectedBusiness)
                          setShowRentManageModal(true)
                        }}
                        className="w-full px-4 py-2.5 text-sm font-medium text-orange-700 dark:text-orange-300 bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-700 rounded-md hover:bg-orange-100 dark:hover:bg-orange-900/30 text-left flex items-center gap-2"
                      >
                        <span>⚙️ Manage Rent Account</span>
                        <span className="ml-auto text-xs text-orange-500">Active ✓</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setRentModalBusiness(selectedBusiness)
                          setShowRentSetupModal(true)
                        }}
                        className="w-full px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-50 dark:bg-gray-800 border border-dashed border-gray-300 dark:border-gray-600 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 text-left flex items-center gap-2"
                      >
                        <span>+ Create Rent Account</span>
                        <span className="ml-auto text-xs text-gray-400">Not set up</span>
                      </button>
                    )}
                  </div>

                  {/* Receipt Configuration Section */}
                  <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
                    <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Receipt Configuration</h3>

                    <div>
                      <label className="block text-sm font-medium text-secondary mb-2">
                        Return Policy Message
                      </label>
                      <textarea
                        value={formData.receiptReturnPolicy}
                        onChange={(e) => setFormData({...formData, receiptReturnPolicy: e.target.value})}
                        rows={2}
                        className="input-field"
                        placeholder="All sales are final, returns not accepted"
                      />
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        This message will be printed on all receipts
                      </p>
                    </div>

                    <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                      <div className="flex-1">
                        <label htmlFor="taxIncludedDetails" className="block text-sm font-medium text-gray-900 dark:text-gray-100">
                          Tax Included in Price
                        </label>
                        <span className="block text-xs text-gray-600 dark:text-gray-400 mt-1">
                          When enabled, tax is included in product prices. When disabled, tax will be calculated separately at checkout.
                        </span>
                      </div>
                      <input
                        id="taxIncludedDetails"
                        type="checkbox"
                        checked={formData.taxIncludedInPrice}
                        onChange={(e) => setFormData({...formData, taxIncludedInPrice: e.target.checked})}
                        className="w-5 h-5 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 ml-3"
                      />
                    </div>

                    {!formData.taxIncludedInPrice && (
                      <>
                        <div>
                          <label className="block text-sm font-medium text-secondary mb-2">
                            Tax Rate (%)
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="100"
                            value={formData.taxRate}
                            onChange={(e) => setFormData({...formData, taxRate: e.target.value})}
                            className="input-field"
                            placeholder="e.g., 13.50"
                          />
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            Enter the tax percentage (e.g., 13.50 for 13.5%)
                          </p>
                        </div>

                        <div>
                          <label className="block text-sm font-medium text-secondary mb-2">
                            Tax Label
                          </label>
                          <input
                            type="text"
                            value={formData.taxLabel}
                            onChange={(e) => setFormData({...formData, taxLabel: e.target.value})}
                            className="input-field"
                            placeholder="e.g., VAT, Sales Tax, GST"
                          />
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            How the tax will be labeled on receipts (optional)
                          </p>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="flex gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
                    <button
                      type="submit"
                      disabled={updating}
                      className="btn-primary disabled:opacity-50"
                    >
                      {updating ? 'Updating...' : 'Update Business'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailsModalMode('view')}
                      disabled={updating}
                      className="btn-secondary"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={closeModals}
                      disabled={updating}
                      className="btn-secondary"
                    >
                      Close
                    </button>
                  </div>
                </form>
              </div>
            )}
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
      {/* Rent Account Setup Modal (for existing business) */}
      {showRentSetupModal && rentModalBusiness && (
        <RentAccountSetupModal
          businessId={rentModalBusiness.id}
          businessType={rentModalBusiness.type}
          businessName={rentModalBusiness.name}
          onSuccess={() => {
            setShowRentSetupModal(false)
            setRentModalBusiness(null)
            fetchBusinesses()
          }}
          onClose={() => {
            setShowRentSetupModal(false)
            setRentModalBusiness(null)
          }}
        />
      )}

      {/* Rent Account Manage Modal */}
      {showRentManageModal && rentModalBusiness && (
        <RentAccountManageModal
          businessId={rentModalBusiness.id}
          businessType={rentModalBusiness.type}
          businessName={rentModalBusiness.name}
          onSuccess={() => {
            setShowRentManageModal(false)
            setRentModalBusiness(null)
            fetchBusinesses()
          }}
          onClose={() => {
            setShowRentManageModal(false)
            setRentModalBusiness(null)
          }}
        />
      )}
    </ContentLayout>
  )
}