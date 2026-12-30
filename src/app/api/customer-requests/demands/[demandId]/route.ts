/**
 * MBM-405: one customer's entry on a request: mark them notified, purchased, no longer interested, or
 * waiting again (Manage Customer Requests).
 * PATCH {status: WAITING|NOTIFIED|PURCHASED|NOT_INTERESTED}
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { requestAccess, DEMAND_STATUSES } from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ demandId: string }> }) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { demandId } = await params
  const d = await prisma.customerItemRequestDemands.findUnique({ where: { id: demandId }, include: { request: { select: { businessId: true } } } })
  if (!d) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!requestAccess(user, d.request.businessId).canManage) return NextResponse.json({ error: 'Needs the Manage Customer Requests permission' }, { status: 403 })
  const body = await request.json().catch(() => ({}))
  if (!DEMAND_STATUSES.includes(body.status)) return NextResponse.json({ error: 'Unknown status' }, { status: 400 })
  await prisma.customerItemRequestDemands.update({ where: { id: demandId }, data: { status: body.status } })
  return NextResponse.json({ success: true })
}
