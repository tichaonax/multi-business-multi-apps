/**
 * MBM-405: merge a request entered with different wording into another one of the same business
 * (Manage Customer Requests). Its customers move across (a customer already on the other request gets
 * a repeat there instead of a second entry); it is then closed, pointing at the one it went into.
 * POST {intoId, note?}
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { requestAccess, setStatusInTx, FINISHED_STATUSES } from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { requestId } = await params
  const body = await request.json().catch(() => ({}))
  const intoId = String(body.intoId || '')
  if (!intoId || intoId === requestId) return NextResponse.json({ error: 'Pick the request to merge into' }, { status: 400 })

  const [from, into] = await Promise.all([
    prisma.customerItemRequests.findUnique({ where: { id: requestId } }),
    prisma.customerItemRequests.findUnique({ where: { id: intoId } }),
  ])
  if (!from || !into) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (from.businessId !== into.businessId) return NextResponse.json({ error: 'Both requests must be in the same business' }, { status: 400 })
  if (!requestAccess(user, from.businessId).canManage) return NextResponse.json({ error: 'Needs the Manage Customer Requests permission' }, { status: 403 })
  if (from.mergedIntoId || into.mergedIntoId) return NextResponse.json({ error: 'One of these was already merged' }, { status: 409 })
  if (FINISHED_STATUSES.includes(into.status as any)) return NextResponse.json({ error: 'Merge into a request that is still open' }, { status: 409 })

  const moved = await prisma.$transaction(async (tx: any) => {
    const demands = await tx.customerItemRequestDemands.findMany({ where: { requestId } })
    let n = 0
    for (const d of demands) {
      const same = (d.customerId || d.phoneKey)
        ? await tx.customerItemRequestDemands.findFirst({
            where: { requestId: intoId, OR: [...(d.customerId ? [{ customerId: d.customerId }] : []), ...(d.phoneKey ? [{ phoneKey: d.phoneKey }] : [])] },
          })
        : null
      if (same) {
        await tx.customerItemRequestDemands.update({
          where: { id: same.id },
          data: {
            timesAsked: { increment: d.timesAsked },
            quantity: Math.max(same.quantity, d.quantity),
            lastAskedAt: d.lastAskedAt > same.lastAskedAt ? d.lastAskedAt : same.lastAskedAt,
            ...(d.expectedBy && (!same.expectedBy || d.expectedBy < same.expectedBy) ? { expectedBy: d.expectedBy, expectedLabel: d.expectedLabel } : {}),
          },
        })
        await tx.customerItemRequestDemands.delete({ where: { id: d.id } })
      } else {
        await tx.customerItemRequestDemands.update({ where: { id: d.id }, data: { requestId: intoId } })
      }
      n++
    }
    const latest = from.lastDemandAt > into.lastDemandAt ? from.lastDemandAt : into.lastDemandAt
    await tx.customerItemRequests.update({ where: { id: intoId }, data: { lastDemandAt: latest } })
    await tx.customerItemRequests.update({ where: { id: requestId }, data: { mergedIntoId: intoId } })
    await setStatusInTx(tx, requestId, 'CLOSED', user.id, `Merged into "${into.description}"${body.note ? `: ${body.note}` : ''}`)
    await tx.customerItemRequestHistory.create({
      data: { requestId: intoId, fromStatus: into.status, toStatus: into.status, userId: user.id, note: `Merged in: "${from.description}" (${n} customer entr${n === 1 ? 'y' : 'ies'})` },
    })
    return n
  })

  return NextResponse.json({ success: true, message: `Merged: ${moved} customer entr${moved === 1 ? 'y' : 'ies'} moved to "${into.description}"` })
}
