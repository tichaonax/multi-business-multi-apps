/**
 * MBM-384 phase 5: restore a backup into one organization (system administrator).
 * POST, body = the backup file as uploaded (streamed), headers:
 *   x-restore-compressed: true      — a .json.gz file
 *   x-confirm-organization: <slug>  — must be this organization's slug (typed by the admin)
 *   x-restore-confirm-base: true    — an incremental backup's base was restored first
 *   x-restore-unsealed-confirm: restore unsealed backup — MBM-388: an unsealed
 *                                     backup into the default organization
 * → { progressId }; 409 when the file is from another organization, or an
 *   incremental backup needs confirming. Follow it with GET /api/system/backup?id=…
 */
import { NextRequest, NextResponse } from 'next/server'
import { Readable } from 'stream'
import { createGunzip } from 'zlib'
import { parseJSONStream } from '@/lib/backup-stream-parse'
import { validateBackupData } from '@/lib/restore-clean'
import { runForOrganization } from '@/lib/organization-context'
import { restoreRefusal, startRestoreJob } from '@/lib/backup-jobs'
import { systemAdminAndOrganization } from '@/lib/system/organization-routes'
import { systemActor } from '@/lib/system/system-backups'
import { BackupHasher, checkBackupSeal, UNSEALED_CONFIRMATION } from '@/lib/backup-seal'

export const runtime = 'nodejs'
export const maxDuration = 300
type Ctx = { params: Promise<{ orgId: string }> }

export async function POST(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  const { org, admin } = r
  if ((req.headers.get('x-confirm-organization') || '').trim().toLowerCase() !== org.slug) {
    return NextResponse.json({ error: `Type ${org.slug} to confirm restoring into ${org.name}` }, { status: 400 })
  }

  let backupData: any
  const hasher = new BackupHasher() // MBM-388: re-computes the backup's checksum while reading it
  try {
    const nodeStream = Readable.fromWeb(req.body as any)
    const source = req.headers.get('x-restore-compressed') === 'true' ? nodeStream.pipe(createGunzip()) : nodeStream
    backupData = await parseJSONStream(hasher.readFrom(source))
  } catch (err: any) {
    return NextResponse.json({ error: 'Could not read the backup file', details: err?.message }, { status: 400 })
  }
  const validation = validateBackupData(backupData)
  if (!validation.valid) return NextResponse.json({ error: 'Not a valid backup file', details: validation.errors }, { status: 400 })

  const actor = systemActor(admin)
  const seal = await checkBackupSeal(backupData, hasher)
  return runForOrganization(org.id, () => {
    const refusal = restoreRefusal(backupData, actor, {
      seal,
      unsealedConfirmed: (req.headers.get('x-restore-unsealed-confirm') || '').trim().toLowerCase() === UNSEALED_CONFIRMATION,
    })
    if (refusal) return NextResponse.json(refusal, { status: 409 })
    const incremental = backupData.metadata?.incremental
    const confirmBaseRestored = req.headers.get('x-restore-confirm-base') === 'true'
    if (incremental && !confirmBaseRestored) {
      return NextResponse.json({ error: 'This is an incremental backup and needs confirmation', requiresBaseConfirmation: true, incremental }, { status: 409 })
    }
    const { progressId, done } = startRestoreJob(backupData, { confirmBaseRestored }, actor)
    done.catch(() => {}) // recorded in the progress entry and the audit trail
    return NextResponse.json({ progressId })
  })
}
