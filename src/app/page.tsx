'use client'

// Force dynamic rendering for session-based pages
export const dynamic = 'force-dynamic';

import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import { CardScanOverlay } from '@/components/clock-in/card-scan-overlay'
import { SwitchBusinessModal } from '@/components/electron/switch-business-modal'
import { getDefaultPagePath } from '@/lib/business-default-pages'
import { LandingVersion } from '@/components/layout/about-mbm-modal' // MBM-381
import { posAppLink } from '@/components/electron/update-required-gate'
import { isMobileDevice } from '@/lib/workstation-agents/local-agent-sync'

export default function HomePage() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const { currentBusinessId, currentBusiness, loading: businessLoading } = useBusinessPermissionsContext()
  const [isElectron, setIsElectron] = useState(false)
  const [isPcBrowser, setIsPcBrowser] = useState(false) // MBM-387
  const [showSwitchBusiness, setShowSwitchBusiness] = useState(false)

  useEffect(() => {
    if (window.electron?.isElectron) setIsElectron(true)
    else if (!isMobileDevice()) setIsPcBrowser(true)
  }, [])

  // Keep a reference to the opened customer display window so we don't re-open it
  const customerDisplayRef = useRef<Window | null>(null)

  // Terminal ID for customer display
  const [terminalId] = useState(() => {
    if (typeof window === 'undefined') return 'terminal-default'
    const stored = localStorage.getItem('pos-terminal-id')
    if (stored) return stored
    const newId = `terminal-${Date.now()}`
    localStorage.setItem('pos-terminal-id', newId)
    return newId
  })

  // No need to send SET_ACTIVE_BUSINESS here anymore
  // It's now handled globally in BusinessPermissionsContext

  // Auto-open customer display when logged in and business is selected
  useEffect(() => {
    if (status === 'loading' || !session || !currentBusinessId) return
    // MBM-397: the POS app opens its own customer display on the second
    // monitor — a popup here would be an extra window over the operator's screen.
    // MBM-399: also its customer window (no preload there, but every POS app
    // window sends MBM-POS/<version> in its user agent)
    if (window.electron?.isElectron || /MBM-POS\//.test(navigator.userAgent)) return
    // Don't re-open if the window is already open (guards against Strict Mode double-invoke)
    if (customerDisplayRef.current && !customerDisplayRef.current.closed) return

    async function openCustomerDisplay() {
      try {
        const displayUrl = `/customer-display?businessId=${currentBusinessId}&terminalId=${terminalId}`

        // Try Window Management API for multi-monitor support
        if ('getScreenDetails' in window) {
          try {
            const screenDetails = await (window as any).getScreenDetails()
            const screens = screenDetails.screens
            const currentScreen = screenDetails.currentScreen
            const secondaryScreen = screens.find((screen: any) => screen !== currentScreen)

            if (secondaryScreen) {
              const width = 1920
              const height = 1080
              const left = secondaryScreen.availLeft + (secondaryScreen.availWidth - width) / 2
              const top = secondaryScreen.availTop + (secondaryScreen.availHeight - height) / 2
              const features = `left=${left},top=${top},width=${width},height=${height},toolbar=no,menubar=no,location=no,status=no`
              customerDisplayRef.current = window.open(displayUrl, 'CustomerDisplay', features)
              console.log('[HomePage] Customer display opened on secondary monitor')
              return
            }
          } catch (err) {
            console.log('[HomePage] Window Management API not available:', err)
          }
        }

        // Fallback: standard window.open
        const features = 'width=1920,height=1080,toolbar=no,menubar=no,location=no,status=no'
        customerDisplayRef.current = window.open(displayUrl, 'CustomerDisplay', features)
        console.log('[HomePage] Customer display opened')
      } catch (error) {
        console.error('[HomePage] Failed to open customer display:', error)
      }
    }

    openCustomerDisplay()
  }, [session, status, currentBusinessId, terminalId])

  useEffect(() => {
    if (status === 'loading' || !session) return
    // Wait for the business memberships fetch so currentBusiness (and its
    // defaultPage) is resolved before deciding where to land — otherwise
    // this always fires first and sends every login to /dashboard,
    // ignoring the business's configured default landing page entirely.
    if (businessLoading) return

    const path = currentBusiness?.defaultPage
      ? getDefaultPagePath(currentBusiness.businessType, currentBusiness.defaultPage)
      : '/dashboard'
    router.push(path)
  }, [session, status, businessLoading, currentBusiness, router])

  if (status === 'loading') {
    return (
      <div className="min-h-screen page-background flex items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-blue-600"></div>
      </div>
    )
  }

  if (session) {
    return null
  }

  return (
    <div className="min-h-screen page-background">
      <CardScanOverlay />
      <div className="flex flex-col items-center justify-center min-h-screen px-4">
        <div className="max-w-md w-full space-y-8 text-center">
          <div>
            <h1 className="text-4xl font-bold text-primary mb-2">
              Multi-Business Management Platform
            </h1>
            <p className="text-lg text-secondary">
              Unified platform for managing multiple business operations
            </p>
          </div>
          
          <div className="card p-8">
            <div className="grid grid-cols-2 gap-4 mb-6">
              <div className="text-center">
                <div className="text-2xl mb-2">🏗️</div>
                <div className="text-sm font-medium text-primary">Construction</div>
              </div>
              <div className="text-center">
                <div className="text-2xl mb-2">🍽️</div>
                <div className="text-sm font-medium text-primary">Restaurant</div>
              </div>
              <div className="text-center">
                <div className="text-2xl mb-2">🛒</div>
                <div className="text-sm font-medium text-primary">Grocery</div>
              </div>
              <div className="text-center">
                <div className="text-2xl mb-2">👕</div>
                <div className="text-sm font-medium text-primary">Clothing</div>
              </div>
            </div>
            
            <Link
              href="/auth/signin"
              className="w-full bg-blue-600 text-white py-3 px-4 rounded-lg hover:bg-blue-700 transition-colors font-medium inline-block"
            >
              Sign In to Get Started
            </Link>
            <p className="text-xs text-gray-400 mt-3">Employees — scan your ID card to clock in</p>

            {/* MBM-387: a PC web browser: the way to a till, right on the first page */}
            {isPcBrowser && (
              <div className="mt-5 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950 dark:border-amber-700 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
                <p className="font-semibold">🖥️ Is this PC a till?</p>
                <p className="mt-1 text-xs">Tills run the POS app (it includes the R710 agent for printing). Install it once, then open this server in it.</p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
                  <a href="/api/public/electron/download" className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">Download the POS app</a>
                  <a href={posAppLink()} className="text-sm underline" title="After installing: opens the POS app with this server filled in">Open in the POS app</a>
                </div>
              </div>
            )}

            {isElectron && (
              <div className="flex items-center justify-center gap-4 mt-4 text-sm">
                <button
                  type="button"
                  onClick={() => window.electron?.switchServer?.()}
                  className="font-medium text-blue-600 hover:text-blue-500"
                >
                  Switch Server
                </button>
                <span className="text-gray-300">|</span>
                <button
                  type="button"
                  onClick={() => setShowSwitchBusiness(true)}
                  className="font-medium text-blue-600 hover:text-blue-500"
                >
                  Switch Business
                </button>
              </div>
            )}
          </div>

          <div className="text-sm text-secondary">
            Secure • Role-based Access • Multi-tenant
          </div>
          {/* MBM-381: the version, before anyone signs in */}
          <LandingVersion />
        </div>
      </div>
      {showSwitchBusiness && (
        <SwitchBusinessModal onClose={() => setShowSwitchBusiness(false)} />
      )}
    </div>
  )
}