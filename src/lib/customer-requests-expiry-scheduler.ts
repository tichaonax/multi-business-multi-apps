/**
 * MBM-405: nightly auto-expiry of customer item requests (3 months without a new customer asking and not
 * ordered). Same node-cron + forEachOrganization pattern as combo-request-expiry-scheduler.ts, started from
 * server.ts.
 */
import { schedule } from 'node-cron'
import { forEachOrganization, orgLabel } from '@/lib/organization-jobs'
import { expireStaleRequests } from '@/lib/customer-requests'

let started = false

export function startCustomerRequestExpiryScheduler(): void {
  if (started) return
  started = true

  // 03:10, after the other nightly jobs; once per organization licensed for the POS
  schedule('10 3 * * *', () => forEachOrganization('Customer Request Expiry', 'pos', async (org) => {
    try {
      const expired = await expireStaleRequests()
      console.log(`[Customer Request Expiry]${orgLabel(org)} Expired ${expired} request(s)`)
    } catch (error) {
      console.error(`[Customer Request Expiry]${orgLabel(org)} Scheduled run failed:`, error)
    }
  }))

  console.log('[Customer Request Expiry] Started — nightly at 03:10')
}
