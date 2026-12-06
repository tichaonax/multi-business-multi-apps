'use client'


// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';
import { ProtectedRoute } from '@/components/auth/protected-route'
import { ContentLayout } from '@/components/layout/content-layout'
import { DataResetComponent } from '@/components/admin/data-reset'
import { useState } from 'react'
import {
  Users,
  Shield,
  Settings,
  Database,
  FileText,
  Trash2,
  TestTube,
  BarChart3,
  HardDrive,
  CheckCircle,
  AlertTriangle,
  Zap,
  Printer,
  Package,
  Wifi,
  RefreshCw,
  Clock,
  Wallet,
  Undo2,
  Radio,
  Building2,
  ClipboardList,
  Landmark,
  Plug,
  Network,
  Receipt,
  HandCoins,
  Building,
  Bell,
  Camera
} from 'lucide-react'
import { useEffect } from 'react'
import { useSession } from 'next-auth/react'
import Link from 'next/link'
import AdminSeedPromptModal from '@/components/admin/admin-seed-prompt-modal'
import { useToastContext } from '@/components/ui/toast'
import { isSystemAdmin, hasUserPermission } from '@/lib/permission-utils'
import { useOrganizationLicences } from '@/hooks/use-organization-licences'

export default function AdminPage() {
  const { data: session } = useSession()
  const { pathLicensed } = useOrganizationLicences() // MBM-392
  const [seedingData, setSeedingData] = useState(false)
  const [seedResult, setSeedResult] = useState<any>(null)
  const [seedError, setSeedError] = useState('')
  const [seedingReferenceData, setSeedingReferenceData] = useState(false)
  const [referenceDataResult, setReferenceDataResult] = useState<any>(null)
  const [referenceDataError, setReferenceDataError] = useState('')
  const [showSeedTestConfirm, setShowSeedTestConfirm] = useState(false)
  const [showReferenceDataConfirm, setShowReferenceDataConfirm] = useState(false)
  const [showAdminUserConfirm, setShowAdminUserConfirm] = useState(false)
  const [seedTestConfirmText, setSeedTestConfirmText] = useState('')
  const [referenceDataConfirmText, setReferenceDataConfirmText] = useState('')
  const [adminUserConfirmText, setAdminUserConfirmText] = useState('')
  const [creatingAdmin, setCreatingAdmin] = useState(false)
  const [adminCreationResult, setAdminCreationResult] = useState<any>(null)
  const [adminCreationError, setAdminCreationError] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [modalBusinessId, setModalBusinessId] = useState<string | null>(null)
  const [modalAction, setModalAction] = useState<null | { endpoint: string; label: string; method?: string; body?: any }>(null)
  const toast = useToastContext()

  // WiFi Token Sanitization
  const [sanitizingTokens, setSanitizingTokens] = useState(false)
  const [sanitizeResult, setSanitizeResult] = useState<any>(null)
  const [sanitizeError, setSanitizeError] = useState('')

  // Vehicle License Compliance Sweep (MBM-304) — manual trigger for testing,
  // same job the nightly cron and the throttled lazy GET /api/notifications
  // trigger both run, without waiting for either.
  const [sweepingLicenses, setSweepingLicenses] = useState(false)
  const [licenseSweepResult, setLicenseSweepResult] = useState<any>(null)
  const [licenseSweepError, setLicenseSweepError] = useState('')

  // Clock-In Data Reset
  const [resettingClockIn, setResettingClockIn] = useState(false)
  const [clockInResetResult, setClockInResetResult] = useState<any>(null)
  const [clockInResetError, setClockInResetError] = useState('')
  const [showClockInConfirm, setShowClockInConfirm] = useState<'today' | 'all' | null>(null)
  const [clockInResetAllText, setClockInResetAllText] = useState('')

  const isSysAdmin = isSystemAdmin(session?.user as any)

  const handleSeedTestData = async () => {
    if (seedTestConfirmText !== 'CREATE TEST DATA') {
      setSeedError('Please enter the exact confirmation text: CREATE TEST DATA')
      return
    }

    setSeedingData(true)
    setSeedError('')
    setSeedResult(null)

    try {
      const response = await fetch('/api/admin/seed-test-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })

      const data = await response.json()

      if (response.ok) {
        setSeedResult(data)
        setShowSeedTestConfirm(false)
        setSeedTestConfirmText('')
      } else {
        setSeedError(data.message || 'Failed to seed test data')
      }
    } catch (error) {
      setSeedError('Network error occurred')
    } finally {
      setSeedingData(false)
    }
  }

  const handleSeedReferenceData = async () => {
    if (referenceDataConfirmText !== 'SEED REFERENCE DATA') {
      setReferenceDataError('Please enter the exact confirmation text: SEED REFERENCE DATA')
      return
    }

    setSeedingReferenceData(true)
    setReferenceDataError('')
    setReferenceDataResult(null)

    try {
      const response = await fetch('/api/admin/seed-reference-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })

      const data = await response.json()

      if (response.ok) {
        setReferenceDataResult(data)
        setShowReferenceDataConfirm(false)
        setReferenceDataConfirmText('')
      } else {
        setReferenceDataError(data.message || 'Failed to seed reference data')
      }
    } catch (error) {
      setReferenceDataError('Network error occurred')
    } finally {
      setSeedingReferenceData(false)
    }
  }

  const handleCreateAdminUser = async () => {
    if (adminUserConfirmText !== 'CREATE ADMIN USER') {
      return
    }

    setCreatingAdmin(true)
    setAdminCreationError('')
    setAdminCreationResult(null)

    try {
      const res = await fetch('/api/admin/create-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })

      const data = await res.json()

      if (res.ok) {
        setAdminCreationResult(data)
        setShowAdminUserConfirm(false)
        setAdminUserConfirmText('')
      } else {
        setAdminCreationError(data.error || 'Failed to create admin user')
      }
    } catch (err: any) {
      setAdminCreationError(err?.message || 'Failed to create admin user')
    } finally {
      setCreatingAdmin(false)
    }
  }

  const handleTriggerLicenseSweep = async () => {
    setSweepingLicenses(true)
    setLicenseSweepError('')
    setLicenseSweepResult(null)

    try {
      const response = await fetch('/api/admin/trigger-vehicle-license-sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })

      const data = await response.json()

      if (response.ok) {
        setLicenseSweepResult(data.result)
        toast.push('Vehicle license compliance sweep completed')
      } else {
        setLicenseSweepError(data.error || 'Failed to run sweep')
        toast.error(`Sweep failed: ${data.error || 'Unknown error'}`)
      }
    } catch (error) {
      setLicenseSweepError('Network error occurred')
      toast.error('Network error during license sweep')
    } finally {
      setSweepingLicenses(false)
    }
  }

  const handleSanitizeTokens = async () => {
    setSanitizingTokens(true)
    setSanitizeError('')
    setSanitizeResult(null)

    try {
      const response = await fetch('/api/wifi-portal/admin/sanitize-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      })

      const data = await response.json()

      if (response.ok) {
        setSanitizeResult(data.result)
        toast.push('Token sanitization completed')
      } else {
        setSanitizeError(data.error || 'Failed to sanitize tokens')
        toast.error(`Sanitization failed: ${data.error || 'Unknown error'}`)
      }
    } catch (error) {
      setSanitizeError('Network error occurred')
      toast.error('Network error during token sanitization')
    } finally {
      setSanitizingTokens(false)
    }
  }


  const handleResetClockIn = async (scope: 'today' | 'all') => {
    if (scope === 'all' && clockInResetAllText !== 'RESET ALL ATTENDANCE') return

    setResettingClockIn(true)
    setClockInResetError('')
    setClockInResetResult(null)

    try {
      const response = await fetch('/api/admin/reset-clock-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope })
      })

      const data = await response.json()

      if (response.ok) {
        setClockInResetResult(data)
        setShowClockInConfirm(null)
        setClockInResetAllText('')
        toast.push(data.message)
      } else {
        setClockInResetError(data.message || 'Failed to reset clock-in data')
      }
    } catch (error) {
      setClockInResetError('Network error occurred')
    } finally {
      setResettingClockIn(false)
    }
  }

  return (
    <ProtectedRoute>
      <ContentLayout
        title="⚙️ System Administration"
        subtitle="Manage users, system settings, and monitor application security"
        breadcrumb={[
          { label: 'Dashboard', href: '/dashboard' },
          { label: 'Admin', isActive: true }
        ]}
        maxWidth="7xl"
      >

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <div className="card p-6">
            <h3 className="text-lg font-semibold mb-4 text-primary">Category Management</h3>
            <p className="text-secondary mb-4">Browse, edit, and seed inventory categories across all business types</p>
            <a
              href="/admin/categories"
              className="btn-primary inline-block"
            >
              Manage Categories
            </a>
          </div>

          <div className="card p-6">
            <h3 className="text-lg font-semibold mb-4 text-primary">Data Management</h3>
            <p className="text-secondary mb-4">Export data, import CSV files, and manage database backups</p>
            <a
              href="/admin/data-management"
              className="btn-primary inline-block"
            >
              Manage Data
            </a>
          </div>

          <div className="card p-6">
            <h3 className="text-lg font-semibold mb-4 text-primary">Business Management</h3>
            <p className="text-secondary mb-4">Create and manage all businesses in the system</p>
            <a
              href="/admin/businesses"
              className="btn-primary inline-block"
            >
              Manage Businesses
            </a>
          </div>

          <div className="card p-6">
            <h3 className="text-lg font-semibold mb-4 text-primary">User Management</h3>
            <p className="text-secondary mb-4">Manage system users and business access</p>
            <a
              href="/admin/users"
              className="btn-primary inline-block"
            >
              Manage Users
            </a>
          </div>

          <div className="card p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <Package className="h-6 w-6 mr-2 text-blue-500" />
                <h3 className="text-lg font-semibold text-primary">Seed Templates</h3>
              </div>
              <span className="px-2 py-1 bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 text-xs font-semibold rounded">
                NEW
              </span>
            </div>
            <p className="text-secondary mb-4">Export, import, and manage business seed data templates</p>
            <div className="text-sm text-secondary mb-4">
              • Export templates from existing businesses
              <br />
              • Bulk export multiple businesses at once
              <br />
              • Preview changes before importing
              <br />
              • Compare templates with existing data
              <br />
              • Apply templates to initialize new businesses
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href="/admin/seed-templates"
                className="px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-lg font-medium transition-colors"
              >
                Manage Templates
              </a>
              <a
                href="/admin/seed-templates/export"
                className="px-3 py-2 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg font-medium transition-colors"
              >
                Export
              </a>
              <a
                href="/admin/seed-templates/import"
                className="px-3 py-2 bg-purple-600 hover:bg-purple-700 text-white text-sm rounded-lg font-medium transition-colors"
              >
                Import
              </a>
              <a
                href="/admin/seed-templates/bulk-export"
                className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm rounded-lg font-medium transition-colors"
              >
                Bulk Export
              </a>
            </div>
          </div>

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center">
                  <Printer className="h-6 w-6 mr-2 text-cyan-500" />
                  <h3 className="text-lg font-semibold text-primary">Printer Management</h3>
                </div>
              </div>
              <p className="text-secondary mb-4">Configure network printers and print jobs</p>
              <div className="text-sm text-secondary mb-4">
                • Register receipt and label printers
                <br />
                • Network printer discovery
                <br />
                • Configure printer capabilities
                <br />
                • Monitor print queue and jobs
              </div>
              <a
                href="/admin/printers"
                className="btn-primary inline-block"
              >
                Manage Printers
              </a>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <AlertTriangle className="h-6 w-6 mr-2 text-amber-500" />
                <h3 className="text-lg font-semibold text-primary">Stock Take Drafts</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">View and delete blocking stock take drafts that prevent businesses from processing sales.</p>
              <Link href="/admin/stock-take-drafts" className="btn-primary inline-block text-sm">
                Manage Blocking Drafts
              </Link>
            </div>
          )}

          {/* The cards below mirror admin-only links that already exist in the
              sidebar's "Administration" section (and a couple of system-admin-
              only hardware links elsewhere) but were missing from this
              dashboard, so this page wasn't actually a complete index of
              admin functionality. */}

          {hasUserPermission(session?.user as any, 'canManageFarmControl') && pathLicensed('/admin/farm-control') && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Camera className="h-6 w-6 mr-2 text-green-600" />
                <h3 className="text-lg font-semibold text-primary">Farm Cameras</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Connect this server to Farm Control, assign cameras to businesses and link users.</p>
              <Link href="/admin/farm-control" className="btn-primary inline-block text-sm">
                Manage Farm Cameras
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Plug className="h-6 w-6 mr-2 text-cyan-600" />
                <h3 className="text-lg font-semibold text-primary">Workstation Agents</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Pair and configure local workstation agents (scale + printer relay) for POS terminals.</p>
              <Link href="/admin/workstation-agents" className="btn-primary inline-block text-sm">
                Manage Workstation Agents
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Network className="h-6 w-6 mr-2 text-cyan-600" />
                <h3 className="text-lg font-semibold text-primary">Printer Connection Mode</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Configure network vs. local printer connection routing.</p>
              <Link href="/admin/network-printers" className="btn-primary inline-block text-sm">
                Manage Connection Mode
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Radio className="h-6 w-6 mr-2 text-purple-500" />
                <h3 className="text-lg font-semibold text-primary">Connected Clients</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Monitor WiFi guest devices connected across ESP32 and R710 hotspots.</p>
              <Link href="/admin/connected-clients" className="btn-primary inline-block text-sm">
                View Connected Clients
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Receipt className="h-6 w-6 mr-2 text-blue-500" />
                <h3 className="text-lg font-semibold text-primary">Invoices &amp; Quotes</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Manage company branding, numbering, and generated invoices/quotations.</p>
              <Link href="/admin/invoices" className="btn-primary inline-block text-sm">
                Manage Invoices
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Wallet className="h-6 w-6 mr-2 text-green-600" />
                <h3 className="text-lg font-semibold text-primary">Petty Cash Permissions</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Control which roles can request, approve, and reverse petty cash transactions.</p>
              <Link href="/admin/petty-cash-permissions" className="btn-primary inline-block text-sm">
                Manage Permissions
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Undo2 className="h-6 w-6 mr-2 text-orange-500" />
                <h3 className="text-lg font-semibold text-primary">Reverse Payments</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Reverse payments back to petty cash when a payment was made in error.</p>
              <Link href="/admin/reverse-payments" className="btn-primary inline-block text-sm">
                Reverse a Payment
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Landmark className="h-6 w-6 mr-2 text-emerald-600" />
                <h3 className="text-lg font-semibold text-primary">Global Finance</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">System-wide personal/global finance records not tied to a single business.</p>
              <Link href="/admin/personal-finance" className="btn-primary inline-block text-sm">
                Manage Global Finance
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Building2 className="h-6 w-6 mr-2 text-slate-600" />
                <h3 className="text-lg font-semibold text-primary">Global Contractors</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Manage the shared contractor directory available across all businesses.</p>
              <Link href="/admin/contractors" className="btn-primary inline-block text-sm">
                Manage Contractors
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <ClipboardList className="h-6 w-6 mr-2 text-indigo-500" />
                <h3 className="text-lg font-semibold text-primary">Policy Templates</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Create and manage reusable company policy templates for assignment to employees.</p>
              <Link href="/admin/policy-templates" className="btn-primary inline-block text-sm">
                Manage Policy Templates
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <HandCoins className="h-6 w-6 mr-2 text-yellow-600" />
                <h3 className="text-lg font-semibold text-primary">Loan Repayments</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Review and process business loan repayments awaiting lock/approval.</p>
              <Link href="/admin/loans" className="btn-primary inline-block text-sm">
                Manage Loan Repayments
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center mb-3">
                <Building className="h-6 w-6 mr-2 text-slate-600" />
                <h3 className="text-lg font-semibold text-primary">Umbrella Business</h3>
              </div>
              <p className="text-secondary mb-4 text-sm">Configure the umbrella business used to aggregate data across sub-businesses.</p>
              <Link href="/admin/umbrella-business" className="btn-primary inline-block text-sm">
                Manage Umbrella Business
              </Link>
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center">
                  <Wifi className="h-6 w-6 mr-2 text-purple-500" />
                  <h3 className="text-lg font-semibold text-primary">WiFi Token Maintenance</h3>
                </div>
                <span className="px-2 py-1 bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-300 text-xs font-semibold rounded">
                  CRITICAL
                </span>
              </div>
              <p className="text-secondary mb-4">Verify and sanitize WiFi tokens across all businesses</p>
              <div className="text-sm text-secondary mb-4">
                • Verify tokens exist on ESP32 devices
                <br />
                • Disable tokens not found on ESP32
                <br />
                • Prevent selling unredeemable tokens
                <br />
                • Process all businesses sequentially
              </div>
              <button
                onClick={handleSanitizeTokens}
                disabled={sanitizingTokens}
                className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center"
              >
                {sanitizingTokens ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Sanitizing Tokens...
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Sanitize WiFi Tokens
                  </>
                )}
              </button>

              {sanitizeResult && (
                <div className="mt-4 bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg p-4">
                  <div className="flex items-center mb-2">
                    <CheckCircle className="h-5 w-5 text-purple-500 mr-2" />
                    <div className="font-medium text-purple-800 dark:text-purple-200">
                      Sanitization Completed Successfully
                    </div>
                  </div>
                  <div className="text-sm text-purple-700 dark:text-purple-300 space-y-1">
                    <div>• Processed: <strong>{sanitizeResult.processed}</strong> tokens</div>
                    <div>• Disabled: <strong>{sanitizeResult.disabled}</strong> invalid tokens</div>
                    <div>• Businesses: <strong>{sanitizeResult.businessesProcessed}</strong> processed</div>
                    {sanitizeResult.errors && sanitizeResult.errors.length > 0 && (
                      <div className="mt-2 text-xs">
                        <div className="font-medium">Errors:</div>
                        {sanitizeResult.errors.map((err: string, idx: number) => (
                          <div key={idx} className="text-red-600 dark:text-red-400">• {err}</div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {sanitizeError && (
                <div className="mt-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
                  <div className="flex items-center">
                    <AlertTriangle className="h-5 w-5 text-red-500 mr-2" />
                    <div className="text-sm text-red-700 dark:text-red-300">{sanitizeError}</div>
                  </div>
                </div>
              )}
            </div>
          )}

          {isSysAdmin && (
            <div className="card p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center">
                  <Bell className="h-6 w-6 mr-2 text-amber-500" />
                  <h3 className="text-lg font-semibold text-primary">Vehicle License Compliance Sweep</h3>
                </div>
              </div>
              <p className="text-secondary mb-4">Manually run the vehicle/driver license compliance check (MBM-304) instead of waiting for the nightly job or the next notification load</p>
              <div className="text-sm text-secondary mb-4">
                • Sends/refreshes push notifications to cashiers &amp; admins
                <br />
                • Posts a digest to the "System Alerts" chat room (throttled to once per ~20h)
                <br />
                • Same job the nightly cron runs — safe to re-run any time
              </div>
              <button
                onClick={handleTriggerLicenseSweep}
                disabled={sweepingLicenses}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center"
              >
                {sweepingLicenses ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Running Sweep...
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Run License Compliance Sweep
                  </>
                )}
              </button>

              {licenseSweepResult && (
                <div className="mt-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
                  <div className="flex items-center mb-2">
                    <CheckCircle className="h-5 w-5 text-amber-500 mr-2" />
                    <div className="font-medium text-amber-800 dark:text-amber-200">
                      Sweep Completed Successfully
                    </div>
                  </div>
                  <div className="text-sm text-amber-700 dark:text-amber-300 space-y-1">
                    <div>• Vehicle licenses flagged: <strong>{licenseSweepResult.vehicleLicenses}</strong></div>
                    <div>• Driver licenses flagged: <strong>{licenseSweepResult.driverLicenses}</strong></div>
                    <div>• Notifications sent: <strong>{licenseSweepResult.notificationsSent}</strong></div>
                  </div>
                </div>
              )}

              {licenseSweepError && (
                <div className="mt-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
                  <div className="flex items-center">
                    <AlertTriangle className="h-5 w-5 text-red-500 mr-2" />
                    <div className="text-sm text-red-700 dark:text-red-300">{licenseSweepError}</div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="card p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <Settings className="h-6 w-6 mr-2 text-purple-500" />
                <h3 className="text-lg font-semibold text-primary">System Settings</h3>
              </div>
            </div>
            <p className="text-secondary mb-4">Configure business registration, user defaults, and global settings</p>
            <div className="text-sm text-secondary mb-4">
              • Registration and approval settings
              <br />
              • Default user permissions and roles
              <br />
              • Date formats and country preferences
              <br />
              • System-wide configuration options
            </div>
            <a
              href="/admin/settings"
              className="btn-primary inline-block"
            >
              Configure Settings
            </a>
          </div>

          <div className="card p-6">
            <h3 className="text-lg font-semibold mb-4 text-primary">Audit Logs</h3>
            <p className="text-secondary mb-4">View system audit trail and security monitoring</p>
            <a
              href="/admin/audit-logs"
              className="btn-primary inline-block"
            >
              View Audit Logs
            </a>
          </div>

          {/* Employee Management Card */}
          <div className="card p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <Users className="h-6 w-6 mr-2 text-indigo-500" />
                <h3 className="text-lg font-semibold text-primary">Employee Management</h3>
              </div>
            </div>
            <p className="text-secondary mb-4">Global employee oversight and management</p>
            <div className="text-sm text-secondary mb-4">
              • Cross-business employee view
              <br />
              • Contract management
              <br />
              • Performance tracking
              <br />
              • Bulk operations
            </div>
            <Link
              href="/employees"
              className="btn-primary inline-block"
            >
              Manage Employees
            </Link>
          </div>

          {/* System Reports Card */}
          <div className="card p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <BarChart3 className="h-6 w-6 mr-2 text-orange-500" />
                <h3 className="text-lg font-semibold text-primary">System Reports</h3>
              </div>
            </div>
            <p className="text-secondary mb-4">Comprehensive system analytics and reports</p>
            <div className="text-sm text-secondary mb-4">
              • Business performance metrics
              <br />
              • User activity reports
              <br />
              • System usage statistics
              <br />
              • Data integrity reports
            </div>
            <a
              href="/reports"
              className="btn-primary inline-block"
            >
              View Reports
            </a>
          </div>

          {/* Data Reset Card - Dangerous operations */}
          <div className="card p-6 border-red-200 dark:border-red-800">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <Trash2 className="h-6 w-6 mr-2 text-red-500" />
                <h3 className="text-lg font-semibold text-red-700 dark:text-red-400">Data Reset</h3>
              </div>
            </div>
            <p className="text-secondary mb-4">Reset all business and employee data for testing</p>
            <div className="text-sm text-secondary mb-4">
              <strong className="text-red-600 dark:text-red-400">What will be deleted:</strong>
              <br />
              • All businesses and their details
              <br />
              • All employees and contracts
              <br />
              • All business memberships
              <br />
              • All business-related data
              <br />
              • All reference data (ID formats, job titles, compensation types, benefit types)
              <br />
              <br />
              <strong className="text-green-600 dark:text-green-400">What will be preserved:</strong>
              <br />
              • User accounts and login credentials
              <br />
              • System audit logs and activity history
              <br />
              <br />
              <strong className="text-blue-600 dark:text-blue-400">What will be automatically recreated:</strong>
              <br />
              • 89 essential reference data records (ID formats, job titles, compensation types, etc.)
              <br />
              • System ready for immediate employee management
            </div>
            <DataResetComponent />
          </div>

          {/* Demo Data Seeding - business-type-specific demo seed/unseed controls.
              Renamed from "Developer Seeds" (both this and the card below shared
              that title, which made two genuinely different feature sets look
              like accidental duplicates - see the other card's comment). */}
          <div className="card p-6 col-span-1 md:col-span-2 lg:col-span-1">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <TestTube className="h-6 w-6 mr-2 text-green-600" />
                <h3 className="text-lg font-semibold text-primary">Demo Data Seeding</h3>
              </div>
            </div>
            <p className="text-secondary mb-4">Quick seed/unseed operations for per-business-type demo data (admin only)</p>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => {
                  setModalBusinessId(null)
                  setModalAction({ endpoint: '/api/admin/seed-complete-demo', label: 'Seed Complete Demo (All Businesses + Features)', method: 'POST', body: { confirm: true } })
                  setModalOpen(true)
                }}
                className="px-3 py-2 bg-purple-600 hover:bg-purple-700 text-white text-sm rounded font-bold"
              >
                🎯 Seed Complete Demo
              </button>

              <button
                onClick={() => {
                  setModalBusinessId(null)
                  setModalAction({ endpoint: '/api/admin/seed-dev-data', label: 'Create Dev Seed', method: 'POST', body: { confirm: true } })
                  setModalOpen(true)
                }}
                className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded"
              >
                Create Dev Seed
              </button>

                <button
                onClick={() => {
                  setModalBusinessId(null)
                  setModalAction({ endpoint: '/api/admin/cleanup-dev-data', label: 'Remove Dev Seed', method: 'POST', body: { confirm: true } })
                  // mark as unseed so modal shows unseed messaging
                  setModalOpen(true)
                }}
                className="px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-white text-xs rounded"
              >
                Remove Dev Seed
              </button>

              {/* Individual seeds */}
              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-restaurant', label: 'Seed Restaurant Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Restaurant Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-hardware', label: 'Seed Hardware Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Hardware Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-contractors', label: 'Seed Contractors Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Contractors Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-grocery', label: 'Seed Grocery Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Grocery Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/regenerate-contract-pdfs', label: 'Regenerate Contract PDFs', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs rounded">Regenerate Contract PDFs</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-clothing', label: 'Seed Clothing Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Clothing Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-clothing-bales', label: 'Seed Clothing Bales', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Clothing Bales</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-attendance', label: 'Seed Attendance (90 days)', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Attendance (90 days)</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-customers', label: 'Seed Customers Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Customers Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-meal-program', label: 'Seed Meal Program', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Meal Program</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-promo-campaigns', label: 'Seed Promo Campaigns', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Promo Campaigns</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-expense-payments', label: 'Seed Expense Payments', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded">Seed Expense Payments</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/seed-realistic-employees', label: 'Seed Realistic Employees', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs rounded">Seed Realistic Employees</button>

              {/* Unseed buttons */}
              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/unseed-contractors', label: 'Unseed Contractors Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-white text-xs rounded">Unseed Contractors Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/unseed-grocery', label: 'Unseed Grocery Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-white text-xs rounded">Unseed Grocery Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/unseed-clothing', label: 'Unseed Clothing Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-white text-xs rounded">Unseed Clothing Demo</button>
              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/unseed-hardware', label: 'Unseed Hardware Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-white text-xs rounded">Unseed Hardware Demo</button>

              <button onClick={() => { setModalBusinessId(null); setModalAction({ endpoint: '/api/admin/unseed-restaurant', label: 'Unseed Restaurant Demo', method: 'POST', body: { confirm: true } }); setModalOpen(true) }} className="px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-white text-xs rounded">Unseed Restaurant Demo</button>
            </div>
            {modalAction && (
              <AdminSeedPromptModal
                isOpen={modalOpen}
                onClose={() => { setModalOpen(false); setModalAction(null) }}
                businessId={modalBusinessId}
                actionLabel={modalAction.label}
                isUnseed={modalAction.endpoint?.includes('unseed') || modalAction.endpoint?.includes('cleanup')}
                onConfirm={async (_useTargeted: boolean) => {
                  // execute the pending action
                  setModalOpen(false)
                  if (!modalAction) return
                  try {
                    const endpoint = modalAction.endpoint
                    // generate a confirm text based on endpoint to satisfy server checks
                    const nowSuffix = Date.now().toString().slice(-6)
                    let confirmText = `ADMIN-CONFIRM-${nowSuffix}`
                    if (endpoint.includes('seed-hardware')) confirmText = `SEED-HARDWARE-${nowSuffix}`
                    if (endpoint.includes('unseed-hardware')) confirmText = `UNSEED-HARDWARE-${nowSuffix}`
                    if (endpoint.includes('seed-grocery')) confirmText = `SEED-GROCERY-${nowSuffix}`
                    if (endpoint.includes('unseed-grocery')) confirmText = `UNSEED-GROCERY-${nowSuffix}`
                    if (endpoint.includes('seed-contractors')) confirmText = `SEED-CONTRACTORS-${nowSuffix}`
                    if (endpoint.includes('unseed-contractors')) confirmText = `UNSEED-CONTRACTORS-${nowSuffix}`
                    if (endpoint.includes('seed-clothing-bales')) confirmText = `SEED-CLOTHING-BALES-${nowSuffix}`
                    else if (endpoint.includes('seed-clothing')) confirmText = `SEED-CLOTHING-${nowSuffix}`
                    if (endpoint.includes('unseed-clothing')) confirmText = `UNSEED-CLOTHING-${nowSuffix}`
                    if (endpoint.includes('seed-attendance')) confirmText = `SEED-ATTENDANCE-${nowSuffix}`
                    if (endpoint.includes('seed-restaurant')) confirmText = `SEED-RESTAURANT-${nowSuffix}`
                    if (endpoint.includes('unseed-restaurant') || endpoint.includes('cleanup-dev-data')) confirmText = `UNSEED-RESTAURANT-${nowSuffix}`
                    if (endpoint.includes('seed-dev-data')) confirmText = `CREATE-DEV-SEED-${nowSuffix}`
                    if (endpoint.includes('seed-realistic-employees')) confirmText = `SEED-REALISTIC-EMPLOYEES-${nowSuffix}`
                    if (endpoint.includes('seed-customers')) confirmText = `SEED-CUSTOMERS-${nowSuffix}`
                    if (endpoint.includes('seed-meal-program')) confirmText = `SEED-MEAL-PROGRAM-${nowSuffix}`
                    if (endpoint.includes('seed-promo-campaigns')) confirmText = `SEED-PROMO-CAMPAIGNS-${nowSuffix}`
                    if (endpoint.includes('seed-expense-payments')) confirmText = `SEED-EXPENSE-PAYMENTS-${nowSuffix}`

                    const body = { ...(modalAction.body || {}), confirm: true, confirmText }

                    toast.push(`${modalAction.label} started`)
                    const res = await fetch(endpoint, { method: modalAction.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
                    const json = await res.json().catch(() => ({}))
                    if (!res.ok) {
                      toast.error(`${modalAction.label} failed: ${json?.message || res.statusText}`)
                    } else {
                      toast.push(`${modalAction.label} completed`)
                      // update small results where appropriate
                      if (modalAction.endpoint.includes('seed-dev-data')) setSeedResult(json)
                      if (modalAction.endpoint.includes('cleanup-dev-data')) setReferenceDataResult(json)
                    }
                  } catch (err: any) {
                    toast.error(`${modalAction.label} error: ${err?.message || String(err)}`)
                  } finally {
                    setModalAction(null)
                    setSeedingData(false)
                  }
                }}
              />
            )}
          </div>

          {/* System Seed & Admin Utilities - generic test data, system-wide
              reference data (ID formats/job titles/etc, not tied to one
              business type), and default admin account recreation. Renamed
              from "Developer Seeds" - identical title to the demo-seeding
              card above made these look like duplicates of each other, but
              they cover entirely different, non-overlapping operations. */}
          <div className="card p-6 bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <TestTube className="h-6 w-6 mr-2 text-blue-500" />
                <h3 className="text-lg font-semibold text-blue-700 dark:text-blue-400">System Seed &amp; Admin Utilities</h3>
              </div>
            </div>
            <div className="space-y-3">
              <div className="bg-white dark:bg-gray-800 p-3 rounded-md border border-blue-200 dark:border-blue-700">
                {!showSeedTestConfirm ? (
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-medium text-blue-900 dark:text-blue-200 text-sm">
                        Seed Test Data
                      </div>
                      <div className="text-blue-700 dark:text-blue-300 text-xs">
                        Generate sample businesses and employees for testing
                      </div>
                    </div>
                    <button
                      onClick={() => setShowSeedTestConfirm(true)}
                      disabled={seedingData}
                      className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                    >
                      <TestTube className="h-3 w-3 mr-1" />
                      Seed Data
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="text-sm">
                      <div className="font-medium text-blue-900 dark:text-blue-200 mb-1">Confirm Test Data Creation</div>
                      <div className="text-blue-700 dark:text-blue-300 text-xs mb-2">
                        This will create sample businesses, employees, and contracts for testing purposes.
                      </div>
                      <div className="text-xs font-mono bg-gray-100 dark:bg-gray-700 p-2 rounded mb-2">
                        CREATE TEST DATA
                      </div>
                      <input
                        type="text"
                        value={seedTestConfirmText}
                        onChange={(e) => setSeedTestConfirmText(e.target.value)}
                        placeholder="Type confirmation text..."
                        className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-xs bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                        disabled={seedingData}
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => {
                          setShowSeedTestConfirm(false)
                          setSeedTestConfirmText('')
                          setSeedError('')
                        }}
                        disabled={seedingData}
                        className="px-2 py-1 bg-gray-300 hover:bg-gray-400 text-gray-800 text-xs rounded disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleSeedTestData}
                        disabled={seedingData || seedTestConfirmText !== 'CREATE TEST DATA'}
                        className="px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                      >
                        {seedingData ? (
                          <>
                            <div className="animate-spin rounded-full h-3 w-3 border-b border-white mr-1"></div>
                            Seeding...
                          </>
                        ) : (
                          <>
                            <TestTube className="h-3 w-3 mr-1" />
                            Confirm
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {seedResult && (
                <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md p-3">
                  <div className="flex items-center">
                    <CheckCircle className="h-4 w-4 text-green-500 mr-2" />
                    <div className="text-sm">
                      <div className="font-medium text-green-800 dark:text-green-200">Test data created successfully!</div>
                      {seedResult.summary ? (
                        <div className="text-green-700 dark:text-green-300 text-xs mt-1">
                          {seedResult.summary.businesses} businesses, {seedResult.summary.employees} employees, {seedResult.summary.contracts} contracts
                        </div>
                      ) : (
                        <div className="text-green-700 dark:text-green-300 text-xs mt-1">
                          Dev data seeded with vehicles, drivers, maintenance records, and demo businesses
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {seedError && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-3">
                  <div className="flex items-center">
                    <AlertTriangle className="h-4 w-4 text-red-500 mr-2" />
                    <div className="text-sm text-red-700 dark:text-red-300">{seedError}</div>
                  </div>
                </div>
              )}

              <div className="bg-white dark:bg-gray-800 p-3 rounded-md border border-blue-200 dark:border-blue-700">
                {!showReferenceDataConfirm ? (
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-medium text-blue-900 dark:text-blue-200 text-sm">
                        Seed Reference Data
                      </div>
                      <div className="text-blue-700 dark:text-blue-300 text-xs">
                        Create ID formats, job titles, compensation types, benefits
                      </div>
                    </div>
                    <button
                      onClick={() => setShowReferenceDataConfirm(true)}
                      disabled={seedingReferenceData}
                      className="px-3 py-1 bg-purple-600 hover:bg-purple-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                    >
                      <Database className="h-3 w-3 mr-1" />
                      Seed Reference
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="text-sm">
                      <div className="font-medium text-blue-900 dark:text-blue-200 mb-1">Confirm Reference Data Creation</div>
                      <div className="text-blue-700 dark:text-blue-300 text-xs mb-2">
                        This will create 89 essential reference records: ID formats, job titles, compensation types, benefits.
                      </div>
                      <div className="text-xs font-mono bg-gray-100 dark:bg-gray-700 p-2 rounded mb-2">
                        SEED REFERENCE DATA
                      </div>
                      <input
                        type="text"
                        value={referenceDataConfirmText}
                        onChange={(e) => setReferenceDataConfirmText(e.target.value)}
                        placeholder="Type confirmation text..."
                        className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-xs bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                        disabled={seedingReferenceData}
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => {
                          setShowReferenceDataConfirm(false)
                          setReferenceDataConfirmText('')
                          setReferenceDataError('')
                        }}
                        disabled={seedingReferenceData}
                        className="px-2 py-1 bg-gray-300 hover:bg-gray-400 text-gray-800 text-xs rounded disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleSeedReferenceData}
                        disabled={seedingReferenceData || referenceDataConfirmText !== 'SEED REFERENCE DATA'}
                        className="px-2 py-1 bg-purple-600 hover:bg-purple-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                      >
                        {seedingReferenceData ? (
                          <>
                            <div className="animate-spin rounded-full h-3 w-3 border-b border-white mr-1"></div>
                            Seeding...
                          </>
                        ) : (
                          <>
                            <Database className="h-3 w-3 mr-1" />
                            Confirm
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {referenceDataResult && (
                <div className="bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-md p-3">
                  <div className="flex items-center">
                    <CheckCircle className="h-4 w-4 text-purple-500 mr-2" />
                    <div className="text-sm">
                      <div className="font-medium text-purple-800 dark:text-purple-200">Reference data created successfully!</div>
                      <div className="text-purple-700 dark:text-purple-300 text-xs mt-1">
                        89 reference records: ID formats, job titles, compensation types, benefits
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {referenceDataError && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-3">
                  <div className="flex items-center">
                    <AlertTriangle className="h-4 w-4 text-red-500 mr-2" />
                    <div className="text-sm text-red-700 dark:text-red-300">{referenceDataError}</div>
                  </div>
                </div>
              )}

              <div className="bg-white dark:bg-gray-800 p-3 rounded-md border border-blue-200 dark:border-blue-700">
                {!showAdminUserConfirm ? (
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-medium text-blue-900 dark:text-blue-200 text-sm">
                        Create Admin User
                      </div>
                      <div className="text-blue-700 dark:text-blue-300 text-xs">
                        Generate default admin user (admin@business.local)
                      </div>
                    </div>
                    <button
                      onClick={() => setShowAdminUserConfirm(true)}
                      className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded flex items-center"
                    >
                      <Users className="h-3 w-3 mr-1" />
                      Create Admin
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="text-sm">
                      <div className="font-medium text-blue-900 dark:text-blue-200 mb-1">Confirm Admin User Creation</div>
                      <div className="text-blue-700 dark:text-blue-300 text-xs mb-2">
                        This will create/reset the admin user: admin@business.local / admin123
                      </div>
                      <div className="text-xs font-mono bg-gray-100 dark:bg-gray-700 p-2 rounded mb-2">
                        CREATE ADMIN USER
                      </div>
                      <input
                        type="text"
                        value={adminUserConfirmText}
                        onChange={(e) => setAdminUserConfirmText(e.target.value)}
                        placeholder="Type confirmation text..."
                        disabled={creatingAdmin}
                        className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-xs bg-white dark:bg-gray-700 text-gray-900 dark:text-white disabled:opacity-50"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => {
                          setShowAdminUserConfirm(false)
                          setAdminUserConfirmText('')
                        }}
                        disabled={creatingAdmin}
                        className="px-2 py-1 bg-gray-300 hover:bg-gray-400 text-gray-800 text-xs rounded disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleCreateAdminUser}
                        disabled={creatingAdmin || adminUserConfirmText !== 'CREATE ADMIN USER'}
                        className="px-2 py-1 bg-green-600 hover:bg-green-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                      >
                        {creatingAdmin ? (
                          <>
                            <div className="animate-spin rounded-full h-3 w-3 border-b border-white mr-1"></div>
                            Creating...
                          </>
                        ) : (
                          <>
                            <Users className="h-3 w-3 mr-1" />
                            Confirm
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {adminCreationResult && (
                  <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md p-3 mt-3">
                    <div className="flex items-center mb-2">
                      <CheckCircle className="h-4 w-4 text-green-500 mr-2" />
                      <div className="text-sm font-medium text-green-800 dark:text-green-200">Admin user created successfully!</div>
                    </div>
                    <div className="text-xs text-green-700 dark:text-green-300 space-y-1">
                      <div><strong>Email:</strong> {adminCreationResult.credentials?.email || 'admin@business.local'}</div>
                      <div><strong>Password:</strong> {adminCreationResult.credentials?.password || 'admin123'}</div>
                    </div>
                  </div>
                )}

                {adminCreationError && (
                  <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-3 mt-3">
                    <div className="flex items-center">
                      <AlertTriangle className="h-4 w-4 text-red-500 mr-2" />
                      <div className="text-sm text-red-700 dark:text-red-300">{adminCreationError}</div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Clock-In Data Reset */}
          <div className="card p-6 border-orange-200 dark:border-orange-800">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center">
                <Clock className="h-6 w-6 mr-2 text-orange-500" />
                <h3 className="text-lg font-semibold text-orange-700 dark:text-orange-400">Clock-In Data Reset</h3>
              </div>
              <span className="px-2 py-1 bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-300 text-xs font-semibold rounded">
                TEST
              </span>
            </div>
            <p className="text-secondary mb-4">Reset attendance records for testing purposes</p>

            <div className="space-y-3">
              {/* Reset Today */}
              {showClockInConfirm === 'today' ? (
                <div className="bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-700 rounded-md p-3 space-y-2">
                  <div className="text-sm font-medium text-orange-800 dark:text-orange-200">Reset today&apos;s clock-in records?</div>
                  <div className="text-xs text-orange-700 dark:text-orange-300">This will delete all attendance records for today.</div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setShowClockInConfirm(null)}
                      disabled={resettingClockIn}
                      className="px-3 py-1 bg-gray-300 hover:bg-gray-400 text-gray-800 text-xs rounded disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleResetClockIn('today')}
                      disabled={resettingClockIn}
                      className="px-3 py-1 bg-orange-600 hover:bg-orange-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                    >
                      {resettingClockIn ? <><div className="animate-spin rounded-full h-3 w-3 border-b border-white mr-1"></div>Resetting...</> : 'Confirm Reset Today'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => { setShowClockInConfirm('today'); setClockInResetResult(null); setClockInResetError('') }}
                  disabled={resettingClockIn}
                  className="w-full px-3 py-2 bg-orange-100 hover:bg-orange-200 dark:bg-orange-900/30 dark:hover:bg-orange-900/50 text-orange-800 dark:text-orange-200 text-sm rounded-md border border-orange-200 dark:border-orange-700 text-left disabled:opacity-50 flex items-center justify-between"
                >
                  <span>Reset Today&apos;s Clock-In Records</span>
                  <Clock className="h-4 w-4" />
                </button>
              )}

              {/* Reset All */}
              {showClockInConfirm === 'all' ? (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-md p-3 space-y-2">
                  <div className="text-sm font-medium text-red-800 dark:text-red-200">Reset ALL attendance records?</div>
                  <div className="text-xs text-red-700 dark:text-red-300 mb-2">This deletes all attendance history and clock-in payroll adjustments.</div>
                  <div className="text-xs font-mono bg-gray-100 dark:bg-gray-700 p-2 rounded mb-2">RESET ALL ATTENDANCE</div>
                  <input
                    type="text"
                    value={clockInResetAllText}
                    onChange={(e) => setClockInResetAllText(e.target.value)}
                    placeholder="Type confirmation text..."
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded text-xs bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    disabled={resettingClockIn}
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={() => { setShowClockInConfirm(null); setClockInResetAllText('') }}
                      disabled={resettingClockIn}
                      className="px-3 py-1 bg-gray-300 hover:bg-gray-400 text-gray-800 text-xs rounded disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleResetClockIn('all')}
                      disabled={resettingClockIn || clockInResetAllText !== 'RESET ALL ATTENDANCE'}
                      className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-xs rounded disabled:opacity-50 flex items-center"
                    >
                      {resettingClockIn ? <><div className="animate-spin rounded-full h-3 w-3 border-b border-white mr-1"></div>Resetting...</> : 'Confirm Reset All'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => { setShowClockInConfirm('all'); setClockInResetResult(null); setClockInResetError('') }}
                  disabled={resettingClockIn}
                  className="w-full px-3 py-2 bg-red-50 hover:bg-red-100 dark:bg-red-900/20 dark:hover:bg-red-900/40 text-red-700 dark:text-red-300 text-sm rounded-md border border-red-200 dark:border-red-700 text-left disabled:opacity-50 flex items-center justify-between"
                >
                  <span>Reset All Attendance Records</span>
                  <Trash2 className="h-4 w-4" />
                </button>
              )}

              {clockInResetResult && (
                <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md p-3">
                  <div className="flex items-center">
                    <CheckCircle className="h-4 w-4 text-green-500 mr-2 flex-shrink-0" />
                    <div className="text-sm text-green-800 dark:text-green-200">{clockInResetResult.message}</div>
                  </div>
                </div>
              )}

              {clockInResetError && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-3">
                  <div className="flex items-center">
                    <AlertTriangle className="h-4 w-4 text-red-500 mr-2 flex-shrink-0" />
                    <div className="text-sm text-red-700 dark:text-red-300">{clockInResetError}</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* System Status */}
        <div className="mt-8">
          <div className="card p-6">
            <div className="flex items-center mb-4">
              <HardDrive className="h-6 w-6 mr-2 text-emerald-500" />
              <h3 className="text-lg font-semibold text-emerald-700 dark:text-emerald-400">System Status</h3>
            </div>
            <p className="text-secondary mb-4">Current system health and statistics</p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-center">
              <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-lg">
                <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">Active</div>
                <div className="text-sm text-blue-700 dark:text-blue-300">System Status</div>
              </div>

              <div className="bg-green-50 dark:bg-green-900/20 p-4 rounded-lg">
                <div className="text-2xl font-bold text-green-600 dark:text-green-400">Online</div>
                <div className="text-sm text-green-700 dark:text-green-300">Database</div>
              </div>

              <div className="bg-purple-50 dark:bg-purple-900/20 p-4 rounded-lg">
                <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">Secured</div>
                <div className="text-sm text-purple-700 dark:text-purple-300">Authentication</div>
              </div>

              <div className="bg-orange-50 dark:bg-orange-900/20 p-4 rounded-lg">
                <div className="text-2xl font-bold text-orange-600 dark:text-orange-400">Normal</div>
                <div className="text-sm text-orange-700 dark:text-orange-300">Performance</div>
              </div>
            </div>
          </div>
        </div>
      </ContentLayout>
    </ProtectedRoute>
  )
}