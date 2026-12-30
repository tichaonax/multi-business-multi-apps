/**
 * MBM-405: customer requests report (Manage Customer Requests).
 * GET ?businessId=<id>|all &from=YYYY-MM-DD &to=YYYY-MM-DD &status=all|active|<STATUS> &expected=<label> &requestedBy=<userId>
 *     businessId=all: every business of the organization where the user has the permission (admins: all).
 *     A request is in the date range when customers asked for it within it.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { requestAccess, summarize, REQUEST_STATUSES, FINISHED_STATUSES, EXPECTED_OPTIONS } from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = request.nextUrl.searchParams
  const scope = sp.get('businessId') || ''
  if (!scope) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })

  let businessIds: string[]
  if (scope === 'all') {
    const candidates = user.role === 'admin'
      ? (await prisma.businesses.findMany({ where: { isActive: true }, select: { id: true } })).map(b => b.id)
      : (user.businessMemberships || []).filter((m: any) => m.isActive && m.businessId).map((m: any) => m.businessId as string)
    businessIds = candidates.filter(id => requestAccess(user, id).canManage)
    if (!businessIds.length) return NextResponse.json({ error: 'Needs the Manage Customer Requests permission' }, { status: 403 })
  } else {
    if (!requestAccess(user, scope).canManage) return NextResponse.json({ error: 'Needs the Manage Customer Requests permission' }, { status: 403 })
    businessIds = [scope]
  }

  const where: any = { businessId: { in: businessIds }, mergedIntoId: null }
  const status = sp.get('status') || 'all'
  if (status === 'active') where.status = { notIn: FINISHED_STATUSES }
  else if (status !== 'all' && (REQUEST_STATUSES as readonly string[]).includes(status)) where.status = status

  const from = sp.get('from'), to = sp.get('to')
  const demandWhere: any = {}
  if (from || to) {
    demandWhere.lastAskedAt = {}
    if (from) demandWhere.lastAskedAt.gte = new Date(from + 'T00:00:00')
    if (to) demandWhere.lastAskedAt.lte = new Date(to + 'T23:59:59.999')
  }
  const expected = sp.get('expected')
  if (expected && EXPECTED_OPTIONS.some(o => o.value === expected)) demandWhere.expectedLabel = expected
  const requestedBy = sp.get('requestedBy')
  if (requestedBy) demandWhere.createdBy = requestedBy
  if (Object.keys(demandWhere).length) where.demands = { some: demandWhere }

  const rows = await prisma.customerItemRequests.findMany({
    where,
    take: 2000,
    include: {
      businesses: { select: { name: true } },
      demands: { orderBy: { createdAt: 'asc' }, include: { customer: { select: { name: true, customerNumber: true } } } },
    },
  })

  const data = rows.map(r => {
    const s = summarize(r.demands)
    return {
      id: r.id, businessName: r.businesses.name, description: r.description, details: r.details, status: r.status,
      customers: s.customers, totalQuantity: s.totalQuantity, timesAsked: s.timesAsked,
      firstRequested: s.firstRequested, lastRequested: s.lastRequested, soonestExpected: s.soonestExpected,
      contacts: r.demands.map(d => ({
        name: d.customerName || d.customer?.name || null, phone: d.customerPhone, customerNumber: d.customer?.customerNumber || null,
        quantity: d.quantity, expectedLabel: d.expectedLabel, status: d.status, timesAsked: d.timesAsked,
      })),
    }
  }).sort((a, b) => b.customers - a.customers || (+(a.soonestExpected || Infinity) - +(b.soonestExpected || Infinity)))

  // the users who entered requests, for the "requested by" filter
  const enteredBy = await prisma.customerItemRequestDemands.findMany({
    where: { request: { businessId: { in: businessIds } }, createdBy: { not: null } },
    distinct: ['createdBy'], select: { createdBy: true },
  })
  const ids = enteredBy.map(e => e.createdBy!).filter(Boolean)
  const users = ids.length ? await prisma.users.findMany({ where: { id: { in: ids } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) : []

  return NextResponse.json({ success: true, data, users, businesses: businessIds.length })
}
