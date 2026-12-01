/**
 * Nightly sweep for overdue loan repayments. Same node-cron pattern as the
 * receipt reminder scheduler (receipt-reminder-scheduler.ts) — wired into
 * server.ts at startup the same way.
 */

import { schedule } from 'node-cron'
import { forEachOrganization, orgLabel } from '@/lib/organization-jobs'
import { sweepOverdueLoans } from './overdue-loan-sweep'

let started = false

export function startOverdueLoanScheduler(): void {
  if (started) return
  started = true

  // 07:15 — just after the receipt reminder sweep, same start-of-day slot.
  // MBM-384: once per organization licensed for loans
  schedule('15 7 * * *', () => forEachOrganization('Overdue Loan Scheduler', 'loans', async (org) => {
    try {
      const result = await sweepOverdueLoans()
      console.log(`[Overdue Loan Scheduler]${orgLabel(org)} Scanned ${result.scanned} active loan(s), flagged ${result.flagged} overdue`)
    } catch (error) {
      console.error(`[Overdue Loan Scheduler]${orgLabel(org)} Scheduled run failed:`, error)
    }
  }))

  console.log('[Overdue Loan Scheduler] Started — sweeping nightly at 07:15')
}
