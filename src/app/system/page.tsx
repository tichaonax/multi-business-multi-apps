'use client'

/**
 * MBM-384: where the overall system administrator lands after sign-in.
 * server.ts keeps system administrators inside /system and everyone else out.
 * The organizations, businesses, licences and audit screens arrive in phase 3.
 */
import { useSession, signOut } from 'next-auth/react'

export const dynamic = 'force-dynamic'

export default function SystemHome() {
  const { data } = useSession()
  const user: any = data?.user
  return (
    <main className="max-w-2xl mx-auto p-6">
      <h1 className="text-2xl font-semibold text-primary mb-2">System administration</h1>
      <p className="text-secondary mb-6">
        Signed in as {user?.name || user?.email || '…'}. Organizations, their businesses, local administrators,
        licences, device enrolment and the audit trail will be managed here.
      </p>
      <button
        onClick={() => signOut({ callbackUrl: '/auth/signin' })}
        className="px-4 py-2 rounded bg-gray-700 text-white hover:bg-gray-800"
      >
        Sign out
      </button>
    </main>
  )
}
