/**
 * MBM-384 (B1): once organizations exist, only the overall system
 * administrator registers, deactivates and reactivates businesses (from
 * /system). Every route inside an organization that would do it refuses.
 * Before that ('legacy' mode: no organizations yet) nothing changes, since
 * there is no system administrator to do it.
 */
import { NextResponse } from 'next/server'
import { organizationMode } from './organizations'

export const BUSINESS_REGISTRATION_CLOSED =
  'Businesses are registered, deactivated and reactivated by the system administrator'

export function businessRegistrationClosed(): boolean {
  return organizationMode() !== 'legacy'
}

/** A 403 to return from the route, or null when the route may go ahead */
export function businessRegistrationClosedResponse(): NextResponse | null {
  return businessRegistrationClosed()
    ? NextResponse.json({ error: BUSINESS_REGISTRATION_CLOSED, code: 'BUSINESS_REGISTRATION_CLOSED' }, { status: 403 })
    : null
}
