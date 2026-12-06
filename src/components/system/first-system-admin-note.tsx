'use client'

/**
 * MBM-389: after the upgrade to organizations, tells an admin of the default
 * organization that the system administrator still has to be created (in the app).
 * Renders nothing for anyone else, or once one exists.
 */
import { useEffect, useState } from 'react'
import Link from 'next/link'

export function FirstSystemAdminNote({ isAdmin }: { isAdmin: boolean }) {
  const [needed, setNeeded] = useState(false)
  useEffect(() => {
    if (!isAdmin) return
    fetch('/api/admin/system-administrator').then(r => (r.ok ? r.json() : null)).then(d => setNeeded(!!d?.needed)).catch(() => {})
  }, [isAdmin])
  if (!needed) return null
  return (
    <div className="mb-4 rounded-lg border border-yellow-300 dark:border-yellow-700 bg-yellow-50 dark:bg-yellow-900/30 px-4 py-3 flex flex-wrap items-center gap-3">
      <span className="text-sm text-yellow-900 dark:text-yellow-100">
        🛡️ <strong>Set up the system administrator.</strong> This server now supports several organizations; a system
        administrator registers them and manages licences and backups.
      </span>
      <Link href="/admin/system-administrator" className="btn-primary text-sm">Set up</Link>
    </div>
  )
}
