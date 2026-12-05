'use client'

/**
 * MBM-384: the system administrator's area. server.ts keeps system
 * administrators inside /system and everyone else out; the root layout gives
 * them this plain shell (no business menus, chat or business providers).
 */
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSession, signOut } from 'next-auth/react'
// MBM-387: the app's own confirm/prompt dialogs (window.prompt does nothing in the POS app)
import ConfirmProvider from '@/components/ui/confirm-modal'

export default function SystemLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname() || ''
  const { data } = useSession()
  const user: any = data?.user
  const link = (href: string, label: string, active: boolean) => (
    <Link href={href} className={`px-3 py-2 rounded text-sm ${active ? 'bg-blue-600 text-white' : 'text-primary hover:bg-gray-100 dark:hover:bg-gray-800'}`}>{label}</Link>
  )
  return (
    <div className="min-h-screen">
      <header className="border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center gap-3">
          <span className="font-semibold text-primary mr-4">🛡️ MBM system administration</span>
          {link('/system', 'Organizations', path === '/system' || path.startsWith('/system/organizations'))}
          {link('/system/audit', 'Audit trail', path.startsWith('/system/audit'))}
          <span className="ml-auto text-sm text-secondary">{user?.name || user?.email}</span>
          <button onClick={() => signOut({ callbackUrl: '/auth/signin' })} className="px-3 py-2 rounded text-sm border border-gray-300 dark:border-gray-600 text-primary">
            Sign out
          </button>
        </div>
      </header>
      <div className="max-w-6xl mx-auto px-4 py-6"><ConfirmProvider>{children}</ConfirmProvider></div>
    </div>
  )
}
