/**
 * MBM-404: one-time correction of Sales Balance for past drawer payments.
 * GET  → per business: what is missing, Sales Balance now → after (nothing changes).
 * POST { businessId, expectedCount, expectedTotal } → writes the missing rows for that
 *      business only. Refused if the list changed since it was shown. Admins only.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { isSystemAdmin } from '@/lib/permission-utils'
import { createAuditLog } from '@/lib/audit'
import { findMissingDrawerMovements, recordDrawerMovementInTx } from '@/lib/sales-balance'

export const dynamic = 'force-dynamic'

const round2 = (n: number) => Math.round(n * 100) / 100
const netOf = (entries: { signed: number }[]) => round2(entries.reduce((s, e) => s + e.signed, 0))

export async function GET() {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isSystemAdmin(user)) return NextResponse.json({ error: 'Only system administrators can see this' }, { status: 403 })
  const list = await findMissingDrawerMovements(prisma)
  return NextResponse.json({
    success: true,
    data: list.map(b => ({ ...b, count: b.entries.length, net: netOf(b.entries) })),
  })
}

export async function POST(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isSystemAdmin(user)) return NextResponse.json({ error: 'Only system administrators can apply this' }, { status: 403 })
  const body = await request.json().catch(() => ({}))
  const businessId: string = body.businessId
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'mbm404-correct:' + businessId}))`
      const [b] = await findMissingDrawerMovements(tx, businessId)
      if (!b || b.entries.length === 0) return { status: 'nothing' as const }
      const net = netOf(b.entries)
      if (b.entries.length !== Number(body.expectedCount) || Math.abs(net - Number(body.expectedTotal)) > 0.005) {
        return { status: 'changed' as const }
      }
      let written = 0
      for (const e of b.entries) {
        const ok = await recordDrawerMovementInTx(tx, {
          businessId,
          cashBucketEntryId: e.id,
          amount: e.amount,
          direction: e.direction,
          description: `Correction: ${e.description} (${new Date(e.entryDate).toISOString().slice(0, 10)})`,
          userId: user.id,
        })
        if (ok) written++
      }
      return { status: 'done' as const, b, written, net }
    }, { timeout: 60000 })

    if (result.status === 'nothing') return NextResponse.json({ success: true, message: 'Nothing to correct for this business.' })
    if (result.status === 'changed') {
      return NextResponse.json({ error: 'The list changed since it was shown (new payments came in). Reload and check it again.' }, { status: 409 })
    }
    await createAuditLog({
      userId: user.id,
      action: 'BUSINESS_UPDATED',
      entityType: 'Business',
      entityId: businessId,
      businessId,
      oldValues: { salesBalance: result.b.salesBalanceNow },
      newValues: {
        salesBalance: result.b.salesBalanceAfter,
        correction: 'MBM-404 drawer payments added to Sales Balance',
        entries: result.written,
        paidOut: result.b.paidOut,
        cameBack: result.b.cameBack,
        since: result.b.since,
      },
    }).catch(e => console.error('MBM-404 audit:', e))
    return NextResponse.json({
      success: true,
      message: `${result.b.businessName}: ${result.written} payments added; Sales Balance ${result.b.salesBalanceNow.toFixed(2)} → ${result.b.salesBalanceAfter.toFixed(2)}`,
    })
  } catch (e) {
    console.error('[sales-balance-correction]', e)
    return NextResponse.json({ error: 'Correction failed — nothing was changed' }, { status: 500 })
  }
}
