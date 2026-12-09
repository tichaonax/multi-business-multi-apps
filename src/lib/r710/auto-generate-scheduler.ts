/**
 * Wires runAutoGenerationCheck() (auto-generate-service.ts) into a real
 * periodic job. That function has existed since MBM-272 with a doc comment
 * saying it "should be called periodically (e.g., every 10 minutes) by a
 * background job" — but had zero callers anywhere in the codebase, so no
 * business's WiFi token pool was ever actually auto-topped-up despite the
 * `autoGenerateThreshold`/`autoGenerateQuantity` config existing on every
 * R710TokenConfigs row. node-cron is already a package.json dependency but
 * was, likewise, never actually imported anywhere real (only inside a
 * commented-out example in src/lib/layby/scheduler.ts).
 */

import { schedule } from 'node-cron'
import { forEachOrganization, orgLabel } from '@/lib/organization-jobs'
import { runAutoGenerationCheck, trimR710SyncLogs, SYNC_LOG_KEEP_DAYS } from './auto-generate-service'

let started = false

export function startAutoGenerateScheduler(): void {
  if (started) return
  started = true

  // MBM-384: once per organization licensed for wifiR710
  schedule('*/10 * * * *', () => forEachOrganization('R710 Auto-Gen Scheduler', 'wifiR710', async (org) => {
    try {
      const result = await runAutoGenerationCheck()
      if (result.tokensGenerated > 0 || result.errors.length > 0) {
        console.log(`[R710 Auto-Gen Scheduler]${orgLabel(org)} ${result.tokensGenerated} token(s) generated across ${result.businessesProcessed} business(es), ${result.errors.length} error(s)`)
      }
    } catch (error) {
      console.error(`[R710 Auto-Gen Scheduler]${orgLabel(org)} Scheduled check failed:`, error)
    }
  }))

  // MBM-395: the sync logs are trimmed daily (the first run clears the backlog)
  schedule('15 3 * * *', () => forEachOrganization('R710 Sync Log Trim', 'wifiR710', async (org) => {
    try {
      const deleted = await trimR710SyncLogs()
      if (deleted > 0) console.log(`[R710 Sync Log Trim]${orgLabel(org)} ${deleted} log row(s) older than ${SYNC_LOG_KEEP_DAYS} days deleted`)
    } catch (error) {
      console.error(`[R710 Sync Log Trim]${orgLabel(org)} failed:`, error)
    }
  }))

  console.log('[R710 Auto-Gen Scheduler] Started — checking every 10 minutes; sync logs trimmed daily at 03:15')
}
