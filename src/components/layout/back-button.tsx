'use client'

/**
 * MBM-407: one Back button in the global header, on every page.
 *
 * Keeps a small list of the pages visited in this tab (sessionStorage) so it
 * knows whether "back" stays inside the app. If there is an earlier page it
 * goes back to it; otherwise (page opened directly, new tab, bookmark, first
 * page after sign-in) it goes to the dashboard. Hidden on the dashboard.
 */

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'

const KEY = 'mbm-page-trail'
const MAX = 50

function readTrail(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export function BackButton() {
  const pathname = usePathname()
  const router = useRouter()
  const [hasPrevious, setHasPrevious] = useState(false)

  // Record each page change: going to the page before the current one counts
  // as "back" (drop the current one), anything else is a new page.
  useEffect(() => {
    if (!pathname) return
    const trail = readTrail()
    const last = trail[trail.length - 1]
    if (last !== pathname) {
      if (trail.length >= 2 && trail[trail.length - 2] === pathname) trail.pop()
      else trail.push(pathname)
    }
    const trimmed = trail.slice(-MAX)
    try { sessionStorage.setItem(KEY, JSON.stringify(trimmed)) } catch { /* storage full/blocked */ }
    setHasPrevious(trimmed.length > 1)
  }, [pathname])

  if (!pathname || pathname === '/dashboard') return null

  return (
    <button
      type="button"
      onClick={() => (hasPrevious ? router.back() : router.push('/dashboard'))}
      title={hasPrevious ? 'Back to the previous page' : 'Back to the dashboard'}
      aria-label="Back"
      className="shrink-0 inline-flex items-center gap-1 px-2 py-1.5 ml-1 sm:ml-0 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
    >
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
      </svg>
      <span className="hidden sm:inline">Back</span>
    </button>
  )
}
