/**
 * MBM-405: one customer item request.
 * GET   the request, its customers (names and phones only with Manage Customer Requests) and its status history.
 * PATCH (Manage Customer Requests) {status?, note?, productId? (null = unlink), description?, details?}
 *       Every status change is recorded with who, when and the note. Reopening an expired request gives it
 *       a fresh 3 months.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { requestAccess, summarize, setStatusInTx, expiresAt, REQUEST_STATUSES, OPEN_STATUSES, type RequestStatus } from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

async function load(requestId: string) {
  return prisma.customerItemRequests.findUnique({
    where: { id: requestId },
    include: {
      businesses: { select: { id: true, name: true } },
      product: { select: { id: true, name: true, sku: true } },
      demands: { orderBy: { createdAt: 'asc' }, include: { customer: { select: { id: true, name: true, customerNumber: true } } } },
      history: { orderBy: { createdAt: 'asc' } },
    },
  })
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { requestId } = await params
  const r = await load(requestId)
  if (!r) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { member, canManage } = requestAccess(user, r.businessId)
  if (!member) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const userIds = [...new Set([r.createdBy, ...r.history.map(h => h.userId), ...r.demands.map(d => d.createdBy)].filter(Boolean) as string[])]
  const users = userIds.length ? await prisma.users.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : []
  const nameOf = (id: string | null) => (id ? users.find(u => u.id === id)?.name || 'Unknown user' : 'System')
  const mergedFrom = await prisma.customerItemRequests.findMany({ where: { mergedIntoId: r.id }, select: { id: true, description: true } })
  const mergedInto = r.mergedIntoId ? await prisma.customerItemRequests.findUnique({ where: { id: r.mergedIntoId }, select: { id: true, description: true } }) : null

  return NextResponse.json({
    success: true,
    canManage,
    data: {
      id: r.id, businessId: r.businessId, businessName: r.businesses.name, description: r.description, details: r.details,
      status: r.status, product: r.product, createdAt: r.createdAt, createdBy: nameOf(r.createdBy), lastDemandAt: r.lastDemandAt,
      expiresAt: OPEN_STATUSES.includes(r.status as any) && !r.mergedIntoId ? expiresAt(r.lastDemandAt) : null,
      closedAt: r.closedAt, mergedInto, mergedFrom,
      ...summarize(r.demands),
      demands: r.demands.map(d => ({
        id: d.id, quantity: d.quantity, expectedBy: d.expectedBy, expectedLabel: d.expectedLabel, notes: d.notes,
        timesAsked: d.timesAsked, lastAskedAt: d.lastAskedAt, createdAt: d.createdAt, status: d.status, enteredBy: nameOf(d.createdBy),
        ...(canManage
          ? { customerName: d.customerName || d.customer?.name || null, customerPhone: d.customerPhone, customer: d.customer }
          : { customerName: null, customerPhone: null, customer: null }),
      })),
      history: r.history.map(h => ({ id: h.id, fromStatus: h.fromStatus, toStatus: h.toStatus, note: h.note, at: h.createdAt, by: nameOf(h.userId), system: !h.userId })),
    },
  })
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ requestId: string }> }) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { requestId } = await params
  const r = await prisma.customerItemRequests.findUnique({ where: { id: requestId } })
  if (!r) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!requestAccess(user, r.businessId).canManage) return NextResponse.json({ error: 'Needs the Manage Customer Requests permission' }, { status: 403 })
  if (r.mergedIntoId) return NextResponse.json({ error: 'This request was merged into another one; change that one instead' }, { status: 409 })

  const body = await request.json().catch(() => ({}))
  const status = body.status as RequestStatus | undefined
  if (status && !REQUEST_STATUSES.includes(status)) return NextResponse.json({ error: 'Unknown status' }, { status: 400 })
  if (status === 'EXPIRED') return NextResponse.json({ error: 'Only the nightly check expires requests' }, { status: 400 })

  const data: any = {}
  if (typeof body.description === 'string') {
    const d = body.description.trim()
    if (!d || d.length > 200) return NextResponse.json({ error: 'The description must be 1–200 characters' }, { status: 400 })
    data.description = d
  }
  if (typeof body.details === 'string') data.details = body.details.trim() || null
  if (body.productId !== undefined) {
    if (body.productId === null) data.productId = null
    else {
      const p = await prisma.businessProducts.findFirst({ where: { id: String(body.productId), businessId: r.businessId }, select: { id: true } })
      if (!p) return NextResponse.json({ error: 'That item is not in this business\'s inventory' }, { status: 400 })
      data.productId = p.id
    }
  }

  await prisma.$transaction(async (tx: any) => {
    if (Object.keys(data).length) await tx.customerItemRequests.update({ where: { id: requestId }, data })
    if (status || body.note) await setStatusInTx(tx, requestId, status || (r.status as RequestStatus), user.id, body.note ? String(body.note) : null)
  })
  return NextResponse.json({ success: true, message: status ? `Status changed to ${status}` : 'Saved' })
}
