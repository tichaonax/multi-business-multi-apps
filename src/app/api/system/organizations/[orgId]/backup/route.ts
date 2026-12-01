/**
 * MBM-384 phase 5: back up one organization (system administrator).
 * POST → { progressId }; follow it with GET /api/system/backup?id=…, then ?download=…
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization } from '@/lib/system/organization-routes'
import { backUpOrganization } from '@/lib/system/system-backups'

export const runtime = 'nodejs'
type Ctx = { params: Promise<{ orgId: string }> }

export async function POST(_req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  try {
    const { progressId } = backUpOrganization(r.org.id, r.admin)
    return NextResponse.json({ progressId })
  } catch (err) {
    return systemErrorResponse(err, 'Could not start the backup')
  }
}
