'use client'

/**
 * MBM-384 (B1): true once the signed-in user belongs to an organization —
 * businesses are then registered, deactivated and reactivated by the system
 * administrator only, so those buttons are hidden (the server refuses too).
 * Sessions only carry an organization once organizations exist.
 */
import { useSession } from 'next-auth/react'

export function useBusinessRegistrationClosed(): boolean {
  const { data } = useSession()
  return !!(data?.user as any)?.organizationId
}
