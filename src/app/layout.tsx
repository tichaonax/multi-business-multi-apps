import { SessionEndWatcher } from '@/components/auth/session-end-watcher'
import { LicenceGraceBanner } from '@/components/licensing/licence-grace-banner'
import { BackEntryMode } from '@/components/pos/back-entry-mode'
import { UpdateRequiredGate } from '@/components/electron/update-required-gate'
import type { Metadata, Viewport } from 'next'
import { cookies } from 'next/headers'
import { decode } from 'next-auth/jwt'
import { SESSION_COOKIE } from '@/lib/request-organization'
import './globals.css'

// Force dynamic rendering for all pages (app uses sessions throughout)
export const dynamic = 'force-dynamic'
import { CustomSessionProvider } from '@/components/providers/session-provider'
import { ThemeProvider } from '@/contexts/theme-context'
import { SettingsProvider } from '@/contexts/settings-context'
import { BusinessPermissionsProvider } from '@/contexts/business-permissions-context'
import ToastProvider from '@/components/ui/toast'
import PromptProvider from '@/components/ui/input-modal'
import { NavigationProvider } from '@/contexts/navigation-context'
import { ConditionalGlobalHeader } from '@/components/layout/conditional-global-header'
import { ConditionalHealthIndicator } from '@/components/layout/conditional-health-indicator'
import { ConditionalServerIndicator } from '@/components/layout/conditional-server-indicator'
import { GlobalBarcodeModalManager } from '@/components/global/global-barcode-modal-manager'
import { GlobalBarcodeProvider } from '@/contexts/global-barcode-context'
import ConfirmProvider from '@/components/ui/confirm-modal'
import { GlobalLoadingSpinner } from '@/components/ui/global-loading-spinner'
import { CartProvider } from '@/contexts/global-cart-context'
import { R710QuickSellProvider } from '@/contexts/r710-quick-sell-context'
import { R710QuickSellModal } from '@/components/global/r710-quick-sell-modal'
import { NotificationProvider } from '@/components/providers/notification-provider'
import { FloatingChat } from '@/components/chat/floating-chat'
import { PolicyGuard } from '@/components/policies/PolicyGuard'
import { ScaleProvider } from '@/contexts/ScaleContext'
import { FarmControlProvider } from '@/components/farm-cameras/farm-control-provider'
import { FarmCameraViewsProvider } from '@/components/farm-cameras/farm-camera-views'
import { FarmAlertsProvider } from '@/components/farm-cameras/farm-alerts-provider'

export const metadata: Metadata = {
  title: 'Multi-Business Management Platform',
  description: 'Unified platform for managing multiple business operations',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
}

// MBM-384: is a system administrator signed in? (their pages have no business
// context, so none of the business providers, menus or chat are loaded)
async function isSystemAdministratorSession(): Promise<boolean> {
  try {
    const token = (await cookies()).get(SESSION_COOKIE)?.value
    if (!token) return false
    const t: any = await decode({ token, secret: process.env.NEXTAUTH_SECRET! })
    return t?.kind === 'SYSTEM_ADMIN'
  } catch {
    return false
  }
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const systemAdministrator = await isSystemAdministratorSession()
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        {/* Apply theme immediately before React hydrates to prevent flash */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = localStorage.getItem('theme') || 'system';
                  var resolvedTheme = theme;

                  if (theme === 'system') {
                    resolvedTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  }

                  document.documentElement.classList.add(resolvedTheme);
                  document.documentElement.style.colorScheme = resolvedTheme;
                } catch (e) {}
              })();
            `,
          }}
        />
      </head>
      <body className="page-background">
        {systemAdministrator ? (
          <CustomSessionProvider>
            <main className="min-h-screen w-full">{children}</main>
          </CustomSessionProvider>
        ) : (
        <CustomSessionProvider>
          <SettingsProvider>
            <ThemeProvider>
              <ToastProvider>
                <PromptProvider>
                  <BusinessPermissionsProvider>
                    <CartProvider>
                      <R710QuickSellProvider>
                      <ScaleProvider>
                      <NotificationProvider>
                      <NavigationProvider>
                        <GlobalBarcodeProvider>
                        {/* MBM-331: Farm Control camera session + frame messages (renders nothing itself),
                            and the enlarged camera view the header strip and camera screen open */}
                        <FarmControlProvider>
                        <FarmCameraViewsProvider>
                        {/* MBM-340: the 📹 camera alerts panel, big viewer and corner card, on every page */}
                        <FarmAlertsProvider>
                          <div className="min-h-screen w-full [overflow-x:clip]">
                            {/* MBM-384: a module licence in its 14-day grace period */}
                            <LicenceGraceBanner />
                            {/* MBM-396: back-entry banner, navigation lock and the POS's Back entry button */}
                            <BackEntryMode />
                            <ConditionalGlobalHeader />
                            <ConfirmProvider>
                              <PolicyGuard>
                              <main className="min-w-0 w-full">
                                {children}
                              </main>
                              </PolicyGuard>
                              {/* FloatingChat (and the ChatWindow satellites it opens) calls
                                  useConfirm() for its admin delete/clear-chat confirmations, so
                                  it must render inside ConfirmProvider, not as a sibling below it. */}
                              <FloatingChat />
                            </ConfirmProvider>
                            <GlobalLoadingSpinner />
                            {/* MBM-351: a manager's sign-out notice + countdown */}
                            <SessionEndWatcher />
                            {/* MBM-352: the till must match the server (POS app + R710 agent) */}
                            <UpdateRequiredGate />
                          </div>
                          <GlobalBarcodeModalManager />
                          <R710QuickSellModal />
                          {/* MBM-281 follow-up: needs BusinessPermissionsProvider (for the
                              admin/owner gate on the agent check) and CustomSessionProvider,
                              so it must render inside them, not after </CustomSessionProvider>
                              like the old (permanently-disabled) placement below the tree. */}
                          <ConditionalHealthIndicator />
                          <ConditionalServerIndicator />
                        </FarmAlertsProvider>
                        </FarmCameraViewsProvider>
                        </FarmControlProvider>
                        </GlobalBarcodeProvider>
                      </NavigationProvider>
                      </NotificationProvider>
                      </ScaleProvider>
                      </R710QuickSellProvider>
                    </CartProvider>
                  </BusinessPermissionsProvider>
                </PromptProvider>
              </ToastProvider>
            </ThemeProvider>
          </SettingsProvider>
        </CustomSessionProvider>
        )}
      </body>
    </html>
  )
}