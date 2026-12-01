/**
 * MBM-384 phase 5: the system administrator's backups.
 *  - one organization: the normal backup, run inside that organization;
 *  - "back up everything": every organization in turn (one file each), then
 *    the system database;
 *  - the system database: organizations, system administrators, the sign-in
 *    directory, devices, enrolment codes, licences and the audit trail, as
 *    one gzipped JSON file. (Restoring it is not offered from the screen; a
 *    damaged system database is a server-level repair.)
 * Every job is audited (backup-jobs.ts for organizations, here for the
 * system database).
 */
import fs from 'fs'
import path from 'path'
import { createGzip } from 'zlib'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import { systemDb, writeSystemAudit } from '@/lib/system-db'
import { runForOrganization } from '@/lib/organization-context'
import { listOrganizations } from '@/lib/organizations'
import { createProgressId, updateProgress, getProgress } from '@/lib/backup-progress'
import { startBackupJob, BACKUPS_DIR, SYSTEM_JOB, type BackupActor } from '@/lib/backup-jobs'
import type { SystemAdminActor } from './system-auth'

export const systemActor = (admin: SystemAdminActor): BackupActor => ({ type: 'SYSTEM_ADMIN', id: admin.id, email: admin.email, name: admin.name || admin.email })

const FULL = { backupType: 'full' as const, includeDemoData: true, includeDeviceData: false, includeAuditLogs: true, auditLogLimit: 100000 }

/** A full backup of one organization (it must be switched on) */
export function backUpOrganization(organizationId: string, admin: SystemAdminActor, progressId?: string) {
  return runForOrganization(organizationId, () => startBackupJob(FULL, systemActor(admin), progressId))
}

/** The system database as one file (small: no business data) */
export function backUpSystemDatabase(admin: SystemAdminActor, progressId = createProgressId(SYSTEM_JOB)) {
  const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\.\d{3}Z$/, '')
  const filename = `MultiBusinessSyncService-system-database_${timestamp}.json.gz`
  const dir = path.join(BACKUPS_DIR, '_system')
  const filePath = path.join(dir, filename)
  updateProgress(progressId, { model: 'starting', processed: 0, total: 0 })
  const done = (async () => {
    try {
      const db = systemDb()
      updateProgress(progressId, { model: 'creating' })
      const tables = {
        organizations: await db.organizations.findMany(),
        organizationLicenses: await db.organizationLicenses.findMany(),
        systemAdmins: await db.systemAdmins.findMany(),
        userDirectory: await db.userDirectory.findMany(),
        devices: await db.devices.findMany(),
        deviceEnrolmentCodes: await db.deviceEnrolmentCodes.findMany(),
        systemAuditLog: await db.systemAuditLog.findMany({ orderBy: { occurredAt: 'asc' } }),
      }
      const totalRecords = Object.values(tables).reduce((n, rows) => n + rows.length, 0)
      const body = JSON.stringify({
        metadata: { kind: 'mbm-system-database', version: '1', timestamp: new Date().toISOString(), createdBy: admin.email, totalRecords },
        tables,
      }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
      await fs.promises.mkdir(dir, { recursive: true })
      await pipeline(Readable.from([body]), createGzip(), fs.createWriteStream(filePath))
      const sizeBytes = (await fs.promises.stat(filePath)).size
      updateProgress(progressId, { model: 'completed', processed: totalRecords, total: totalRecords, filePath, filename, sizeBytes })
      await writeSystemAudit({
        actorType: 'SYSTEM_ADMIN', actorId: admin.id, actorEmail: admin.email, action: 'BACKUP',
        targetType: 'SystemBackup', targetId: progressId, outcome: 'SUCCESS', details: { filename, totalRecords, sizeBytes },
      }).catch(err => console.error('[system backup] audit failed:', err))
    } catch (err: any) {
      console.error('[system backup] failed:', err)
      updateProgress(progressId, { model: 'error', errors: [err?.message || 'Unknown error'] })
      await fs.promises.unlink(filePath).catch(() => {})
      await writeSystemAudit({
        actorType: 'SYSTEM_ADMIN', actorId: admin.id, actorEmail: admin.email, action: 'BACKUP',
        targetType: 'SystemBackup', targetId: progressId, outcome: 'FAILURE', details: { filename, error: err?.message || 'Unknown error' },
      }).catch(e => console.error('[system backup] audit failed:', e))
    }
  })()
  return { progressId, done }
}

export interface EverythingJob { organizationId: string | null; name: string; progressId: string }

/**
 * Back up everything: every switched-on organization, one after another (a
 * switched-off organization's database is skipped and listed as such), then
 * the system database. Returns the job list at once.
 */
export function backUpEverything(admin: SystemAdminActor): { jobs: EverythingJob[]; skipped: string[] } {
  const orgs = listOrganizations()
  const active = orgs.filter(o => o.isActive)
  const jobs: EverythingJob[] = active.map(o => ({ organizationId: o.id, name: o.name, progressId: createProgressId(o.id) }))
  const systemJob: EverythingJob = { organizationId: null, name: 'System database', progressId: createProgressId(SYSTEM_JOB) }
  for (const j of jobs) updateProgress(j.progressId, { model: 'waiting' })
  updateProgress(systemJob.progressId, { model: 'waiting' })
  void (async () => {
    for (const j of jobs) {
      try { await backUpOrganization(j.organizationId!, admin, j.progressId).done }
      catch (err: any) { updateProgress(j.progressId, { model: 'error', errors: [err?.message || 'Unknown error'] }) }
    }
    await backUpSystemDatabase(admin, systemJob.progressId).done
  })()
  return { jobs: [...jobs, systemJob], skipped: orgs.filter(o => !o.isActive).map(o => o.name) }
}

/** Any backup / restore job, for the system administrator */
export const systemJobProgress = (id: string) => getProgress(id)
