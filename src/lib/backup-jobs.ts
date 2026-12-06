/**
 * Backup and restore jobs (moved here from api/backup/route.ts by MBM-384 so
 * /system can run them too; what a backup or restore does is unchanged).
 *
 * MBM-384 adds, once organizations exist:
 *  - the job runs against the organization of the current request / job
 *    (the routed `prisma`), and its progress entry is tagged with it;
 *  - the backup file records the organization and is saved under backups/<slug>/;
 *  - a restore refuses a file from another organization (matched by slug, so a
 *    prod backup still restores on dev). A file made before organizations
 *    existed holds the default organization's (HXI's) data, so it only
 *    restores there;
 *  - every backup and restore (finished, failed, stopped or refused) is written
 *    to the system audit trail.
 * With no organizations yet, everything behaves as before and nothing is
 * written to the system audit trail.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { prisma } from '@/lib/prisma'
import { writeCleanBackupStream } from '@/lib/backup-clean'
import { restoreCleanBackup, RESTORE_ORDER } from '@/lib/restore-clean'
import { createProgressId, updateProgress, getProgress, isCancelRequested, throwIfCancelled, clearCancel, OperationCancelledError, type ProgressEntry } from '@/lib/backup-progress'
import { createAuditLog } from '@/lib/audit'
import { currentOrganizationId } from '@/lib/organization-context'
import { organizationMode, findOrganization, fallbackOrganization, listOrganizations, type OrganizationInfo } from '@/lib/organizations'
import { writeSystemAudit, type AuditActorType } from '@/lib/system-db'
import { restoreOrganizationFiles } from '@/lib/org-files'
import { UNSEALED_CONFIRMATION, organizationSealKey, type SealCheck } from '@/lib/backup-seal'

/** MBM-393: this server's name, safe for a file name */
export function serverNameForFiles(): string {
  return os.hostname().replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'server'
}

export const BACKUPS_DIR = path.join(process.cwd(), 'backups')
/** The progress tag of the system database backup */
export const SYSTEM_JOB = '__system__'

/** Who runs the job. Organization users also get an entry in the organization's own audit log. */
export interface BackupActor {
  type: AuditActorType
  id: string
  email?: string | null
  name: string
}

/** The organization the current request / job works on; null with no organizations */
export function currentOrganization(): OrganizationInfo | null {
  if (organizationMode() === 'legacy') return null
  const id = currentOrganizationId()
  return id ? findOrganization(id) : fallbackOrganization()
}

/** May the current organization see this job (progress, stop, download)? */
export function jobVisibleHere(entry: ProgressEntry | null): entry is ProgressEntry {
  if (!entry) return false
  if (entry.organizationId === SYSTEM_JOB) return false
  const org = currentOrganization()
  if (!org) return organizationMode() === 'legacy' && !entry.organizationId
  return entry.organizationId === org.id
}

/** System audit trail entry; never fails the job */
function audit(actor: BackupActor, org: OrganizationInfo | null, action: 'BACKUP' | 'RESTORE', outcome: 'SUCCESS' | 'FAILURE', targetId: string, details: Record<string, unknown>) {
  if (organizationMode() === 'legacy') return
  writeSystemAudit({
    actorType: actor.type, actorId: actor.id, actorEmail: actor.email ?? null,
    organizationId: org?.id ?? null, action, targetType: org ? 'Backup' : 'SystemBackup', targetId, outcome, details,
  }).catch(err => console.error(`[${action.toLowerCase()}] Failed to write the system audit trail:`, err))
}

const orgAudit = (actor: BackupActor, entry: Parameters<typeof createAuditLog>[0]) => {
  if (actor.type === 'SYSTEM_ADMIN') return // not a user of the organization
  createAuditLog(entry).catch(err => console.error('[backup] Failed to write audit log:', err))
}

export type BackupJobOptions = {
  backupType: 'full' | 'business-specific' | 'full-device'
  includeDemoData: boolean
  includeDeviceData: boolean
  businessId?: string
  includeAuditLogs: boolean
  auditLogLimit: number
  since?: string
  baseBackupTimestamp?: string
  baseSourceNodeId?: string
}

/**
 * Start a backup of the current organization in the background (or of the
 * single database when there are no organizations). Returns the progress id
 * at once and the finished job as `done`.
 */
export function startBackupJob(options: BackupJobOptions, actor: BackupActor, progressId?: string): { progressId: string; done: Promise<void> } {
  const org = currentOrganization()
  const { backupType, includeDemoData, includeDeviceData, businessId, includeAuditLogs, auditLogLimit, since, baseBackupTimestamp, baseSourceNodeId } = options
  const createdBy = actor.name

  const now = new Date()
  const timestamp = now.toISOString().replace(/:/g, '-').replace(/\.\d{3}Z$/, '')
  const type = businessId
    ? `business-${businessId.substring(0, 8)}`
    : since
      ? `${backupType}-incremental`
      : backupType
  // MBM-393: organization, type, server and time in the name (restore reads the
  // file's metadata and seal, never its name). No organizations: as before.
  const filename = org
    ? `MBM-backup_${org.slug}_${type}_${serverNameForFiles()}_${timestamp}.json.gz`
    : `MultiBusinessSyncService-backup_${type}_${timestamp}.json.gz`
  const dir = org ? path.join(BACKUPS_DIR, org.slug) : BACKUPS_DIR
  const outputPath = path.join(dir, filename)

  const id = progressId ?? createProgressId(org?.id ?? null)
  // Total record count isn't known until the backup actually finishes
  // querying every table, so the progress bar tracks tables completed
  // instead - RESTORE_ORDER's length is fixed and known upfront.
  updateProgress(id, { model: 'starting', processed: 0, total: 0, totalTables: RESTORE_ORDER.length })

  console.log('[backup] Starting streamed backup:', {
    progressId: id, organization: org?.slug, backupType, includeDemoData, includeDeviceData, businessId,
    includeAuditLogs, auditLogLimit, createdBy, since, filename
  })

  const done = (async () => {
    try {
      await fs.promises.mkdir(dir, { recursive: true })
      updateProgress(id, { model: 'creating' })
      // MBM-393: sealed with the organization's own key
      const sealKey = org ? await organizationSealKey(org.slug) : null
      if (org && !sealKey) console.warn(`[backup] ${org.slug} has no backup seal key: this backup is not sealed`)
      const result = await writeCleanBackupStream(
        prisma as any, // the routed client (the current organization's database)
        {
          backupType, includeDemoData, includeDeviceData, businessId,
          includeAuditLogs, auditLogLimit, createdBy, since,
          baseBackupTimestamp, baseSourceNodeId,
          ...(org ? { organization: { id: org.id, slug: org.slug, name: org.name, databaseName: org.databaseName } } : {}),
          ...(sealKey ? { sealKey } : {}),
        },
        outputPath,
        (p) => {
          throwIfCancelled(id) // MBM-334: Stop → abandon the backup
          updateProgress(id, {
            model: p.table,
            counts: { [p.table]: { processed: p.processed, total: p.total } }
          })
        }
      )

      updateProgress(id, {
        model: 'completed',
        processed: result.totalRecords,
        total: result.totalRecords,
        filePath: result.filePath,
        filename,
        sizeBytes: result.sizeBytes
      })

      console.log('[backup] Streamed backup completed:', {
        progressId: id, filename, sizeBytes: result.sizeBytes, totalRecords: result.totalRecords
      })

      orgAudit(actor, {
        userId: actor.id,
        action: 'BACKUP_CREATED',
        entityType: 'Backup',
        entityId: id,
        newValues: { filename, totalRecords: result.totalRecords, sizeBytes: result.sizeBytes },
        metadata: {
          backupType, includeDemoData, includeDeviceData, businessId,
          includeAuditLogs, since, createdBy,
        },
      })
      audit(actor, org, 'BACKUP', 'SUCCESS', id, { filename, totalRecords: result.totalRecords, sizeBytes: result.sizeBytes, backupType, businessId, incremental: !!since })
    } catch (error: any) {
      const stopped = error instanceof OperationCancelledError
      if (stopped) {
        // MBM-334: stopped by the user — not an error
        console.log(`[backup] Backup stopped by user: progressId=${id}`)
        updateProgress(id, { model: 'cancelled' })
      } else {
        console.error('[backup] Streamed backup failed:', error)
        updateProgress(id, { model: 'error', errors: [error.message || 'Unknown error'] })
      }
      audit(actor, org, 'BACKUP', 'FAILURE', id, { filename, backupType, businessId, error: stopped ? 'Stopped by the user' : (error?.message || 'Unknown error') })
      // Clean up a partial file rather than leaving a corrupt .json.gz behind.
      // (retried once: the just-closed stream can still hold the file on Windows)
      try { await fs.promises.unlink(outputPath) } catch {
        await new Promise(r => setTimeout(r, 500))
        try { await fs.promises.unlink(outputPath) } catch { /* ignore */ }
      }
    } finally {
      clearCancel(id)
    }
  })()

  return { progressId: id, done }
}

/**
 * MBM-384: may this backup file be restored into the current organization?
 * Returns null when it may, else the reason (the refusal is audited).
 *
 * MBM-388: decided by the backup's seal (backup-seal.ts), not by the label
 * in the file, which can be edited:
 *  - sealed by this server: only into the organization it names;
 *  - data changed after the backup was made: never;
 *  - unsealed (made before MBM-388, on another server, or its label edited):
 *    only into the default organization, and only once the administrator has
 *    typed UNSEALED_CONFIRMATION (asked for with requiresUnsealedConfirmation).
 */
export function restoreRefusal(
  backupData: any, actor: BackupActor, check: { seal: SealCheck; unsealedConfirmed: boolean },
): { error: string; code: string; requiresUnsealedConfirmation?: boolean } | null {
  const org = currentOrganization()
  if (!org) return null
  const from = backupData?.metadata?.organization as { slug?: string; name?: string } | undefined
  const def = listOrganizations().find(o => o.isDefault)
  const { seal } = check
  const otherOrganization = (slug: string, name?: string) => ({
    code: 'BACKUP_FROM_OTHER_ORGANIZATION',
    error: `This backup holds the data of ${name ?? slug} (${slug}). It can only be restored into that organization, not into ${org.name}.`,
  })
  let refusal: { error: string; code: string } | null = null
  if (seal.state === 'broken') {
    refusal = { code: 'BACKUP_CHANGED', error: `This backup was changed after it was made (${seal.reason}). It can't be restored.` }
  } else if (seal.state === 'sealed') {
    if (seal.slug !== org.slug) refusal = otherOrganization(seal.slug, from?.name)
  } else if (!org.isDefault) {
    refusal = {
      code: 'BACKUP_UNSEALED',
      error: `This backup has no valid seal for ${org.name} (made before backups were sealed, on another server, or the file was edited), so nothing shows whose data it holds. It can't be restored into ${org.name}${def ? ` (only into ${def.name}, after confirming)` : ''}.`,
    }
  } else if (from?.slug && from.slug !== org.slug) {
    refusal = otherOrganization(from.slug, from.name)
  } else if (!check.unsealedConfirmed) {
    // Default organization, unsealed: ask first (a question, not a refusal: not audited)
    return {
      code: 'BACKUP_UNSEALED',
      requiresUnsealedConfirmation: true,
      error: `This backup has no valid seal (made before backups were sealed, on another server, or the file was edited), so the server can't prove it holds ${org.name}'s data. Only restore it if you know it is ${org.name}'s backup.`,
    }
  } else {
    audit(actor, org, 'RESTORE', 'SUCCESS', 'unsealed-confirmed', {
      note: `An unsealed backup was restored after typing "${UNSEALED_CONFIRMATION}"`, backupOrganization: from?.slug ?? null, backupTimestamp: backupData?.metadata?.timestamp ?? null,
    })
  }
  if (refusal) {
    audit(actor, org, 'RESTORE', 'FAILURE', 'refused', {
      error: refusal.error, code: refusal.code, backupOrganization: from?.slug ?? null, backupTimestamp: backupData?.metadata?.timestamp ?? null,
    })
  }
  return refusal
}

/** Records per table in an uploaded backup, for the progress bar */
function countRecords(backupData: any) {
  // Handle both v2.0 (flat) and v3.0 (businessData/deviceData) formats
  const counts: Record<string, { processed: number; total: number }> = {}
  let totalRecords = 0
  const add = (obj: Record<string, unknown>, skipMetadata: boolean) => {
    for (const [key, value] of Object.entries(obj)) {
      if (skipMetadata && key === 'metadata') continue
      if (Array.isArray(value)) {
        counts[key] = { processed: 0, total: value.length }
        totalRecords += value.length
      }
    }
  }
  if (backupData.businessData || backupData.deviceData) {
    if (backupData.businessData) add(backupData.businessData, false)
    if (backupData.deviceData) add(backupData.deviceData, false)
  } else {
    add(backupData, true)
  }
  return { counts, totalRecords }
}

/**
 * Start restoring an (already validated, already allowed) backup into the
 * current organization. Returns the progress id at once and the result as
 * `done` (which rejects when the restore fails or is stopped).
 */
export function startRestoreJob(backupData: any, flags: { confirmBaseRestored: boolean }, actor: BackupActor) {
  const org = currentOrganization()
  const incremental = backupData.metadata?.incremental
  const { confirmBaseRestored } = flags

  console.log('[restore] Starting restore process...')
  console.log('[restore] Backup version:', backupData.metadata?.version)
  console.log('[restore] Backup timestamp:', backupData.metadata?.timestamp)

  const progressId = createProgressId(org?.id ?? null)
  console.log('[restore] Progress ID:', progressId)
  const { counts, totalRecords } = countRecords(backupData)
  updateProgress(progressId, { counts, model: 'starting', processed: 0, total: totalRecords })

  const fromDetails = {
    backupOrganization: backupData.metadata?.organization?.slug ?? null,
    backupTimestamp: backupData.metadata?.timestamp ?? null,
    incremental: !!incremental,
  }

  const done = (async () => {
    try {
      console.log(`[restore] Starting restore job: progressId=${progressId}`)
      updateProgress(progressId, { model: 'restoring' })

      const result = await restoreCleanBackup(prisma, backupData, {
        shouldStop: () => isCancelRequested(progressId), // MBM-334
        onProgress: (model, processed, total) => {
          console.log(`[restore] ${model}: ${processed}/${total}`)
          // Only update the counts for this specific model
          // Don't overwrite top-level processed/total
          updateProgress(progressId, {
            model,
            counts: { [model]: { processed, total } }
          })
        },
        onError: (model, recordId, error) => {
          const errorMsg = `${model}:${recordId} - ${error}`
          console.error(`[restore] ERROR: ${errorMsg}`)
          updateProgress(progressId, {
            errors: [errorMsg]
          })
        }
      })

      // MBM-384 5b: the organization's saved files, into its own folder
      const files = Array.isArray(backupData.orgFiles) ? await restoreOrganizationFiles(backupData.orgFiles) : null
      if (files) console.log('[restore] Files:', files)

      // Update progress with final status
      updateProgress(progressId, {
        model: result.success ? 'completed' : 'error',
        processed: result.processed,  // Actual records processed
        total: totalRecords,           // Total records from initial calculation
        skipped: result.skippedRecords,
        skippedReasons: result.skippedReasons,
        modelCounts: result.modelCounts,
        files,
      } as any)

      console.log('[restore] Restore completed:', {
        progressId,
        success: result.success,
        processed: result.processed,
        skipped: result.skippedRecords,
        total: totalRecords,
        errors: result.errors,
        skippedReasons: result.skippedReasons
      })

      orgAudit(actor, {
        userId: actor.id,
        action: 'BACKUP_RESTORED',
        entityType: 'Backup',
        entityId: progressId,
        newValues: {
          recordsProcessed: result.processed,
          recordsSkipped: result.skippedRecords,
          errorCount: result.errors,
          success: result.success,
        },
        metadata: {
          backupVersion: backupData.metadata?.version,
          backupTimestamp: backupData.metadata?.timestamp,
          incremental: !!incremental,
          confirmBaseRestored,
          modelCounts: result.modelCounts,
          skippedReasons: result.skippedReasons,
        },
      })
      audit(actor, org, 'RESTORE', result.success ? 'SUCCESS' : 'FAILURE', progressId, {
        ...fromDetails, recordsProcessed: result.processed, recordsSkipped: result.skippedRecords, errorCount: result.errors, files,
      })

      return result
    } catch (error: any) {
      const stopped = error?.message === 'RESTORE_STOPPED_BY_USER' // MBM-334
      if (stopped) {
        console.log(`[restore] Restore stopped by user: progressId=${progressId}`)
        updateProgress(progressId, { model: 'cancelled' })
      } else {
        console.error('[restore] Restore job failed:', error)
        updateProgress(progressId, {
          model: 'error',
          errors: [error.message || 'Unknown error']
        })
      }
      clearCancel(progressId)
      const message = stopped ? 'Stopped by the user — records restored before the stop were kept' : (error.message || 'Unknown error')
      orgAudit(actor, {
        userId: actor.id,
        action: 'BACKUP_RESTORED',
        entityType: 'Backup',
        entityId: progressId,
        newValues: { success: false, error: message },
        metadata: {
          backupVersion: backupData.metadata?.version,
          backupTimestamp: backupData.metadata?.timestamp,
          incremental: !!incremental,
          confirmBaseRestored,
        },
      })
      audit(actor, org, 'RESTORE', 'FAILURE', progressId, { ...fromDetails, error: message })
      throw error
    }
  })()

  return { progressId, done }
}

/** A finished backup file, if the job is done */
export function finishedBackupFile(id: string): { filePath: string; filename: string } | null {
  const p = getProgress(id)
  return p && p.model === 'completed' && p.filePath && p.filename ? { filePath: p.filePath, filename: p.filename } : null
}
