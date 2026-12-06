import { NextResponse } from 'next/server'
import os from 'os'
import { getServerUser } from '@/lib/get-server-user'
import { isBusinessOwner } from '@/lib/permission-utils'
import { currentOrganization } from '@/lib/backup-jobs'

export const runtime = 'nodejs'

/**
 * MBM-393: GET /api/backup/context — what a backup here would hold, for the
 * backup and restore screens: the organization (null with no organizations),
 * its database and this server's name. Same access as GET /api/backup.
 */
export async function GET() {
  const user = await getServerUser()
  const canBackup = user && (user.role === 'admin' || user.role === 'manager' || isBusinessOwner(user))
  if (!canBackup) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const org = currentOrganization()
  let databaseName: string | null = org?.databaseName ?? null
  if (!databaseName) {
    try { databaseName = decodeURIComponent(new URL(process.env.DATABASE_URL || '').pathname.slice(1)) || null } catch { databaseName = null }
  }
  return NextResponse.json({
    organization: org ? { name: org.name, slug: org.slug } : null,
    databaseName,
    server: os.hostname(),
  })
}
