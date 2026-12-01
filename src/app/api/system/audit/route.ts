/**
 * MBM-384: the system audit trail (read only — the database refuses changes).
 * GET ?organizationId=&action=&outcome=&before=<ISO time>&limit=  newest first
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemDb } from '@/lib/system-db'
import { requireSystemAdmin, systemErrorResponse } from '@/lib/system/system-auth'

export async function GET(req: NextRequest) {
  const auth = await requireSystemAdmin()
  if ('response' in auth) return auth.response
  const q = req.nextUrl.searchParams
  const limit = Math.min(Math.max(Number(q.get('limit')) || 100, 1), 500)
  const before = q.get('before') ? new Date(q.get('before')!) : null
  try {
    const entries = await systemDb().systemAuditLog.findMany({
      where: {
        ...(q.get('organizationId') ? { organizationId: q.get('organizationId')! } : {}),
        ...(q.get('action') ? { action: q.get('action')! } : {}),
        ...(q.get('outcome') ? { outcome: q.get('outcome')! } : {}),
        ...(before && !isNaN(before.getTime()) ? { occurredAt: { lt: before } } : {}),
      },
      orderBy: { occurredAt: 'desc' },
      take: limit,
    })
    return NextResponse.json({ entries, more: entries.length === limit })
  } catch (err) {
    return systemErrorResponse(err, 'Could not read the audit trail')
  }
}
