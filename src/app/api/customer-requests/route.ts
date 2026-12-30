/**
 * MBM-405: customer item requests.
 * GET  ?businessId=&status=active|all|<STATUS>&sort=customers|quantity|expected|recent|status
 *      The business's requests with their demand figures, ranked (default: most customers, then soonest expected).
 *      Names and phones only with Manage Customer Requests.
 * POST {businessId, requestId?, description, details?, customerName?, customerPhone?, quantity?, expectedLabel?, notes?}
 *      From the POS: a new request, or this customer added to an existing one (requestId). The same customer
 *      asking again for the same request adds a repeat, not a second entry.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import {
  requestAccess, summarize, addDemandInTx, findCustomerByPhone, expiresAt, phoneKey,
  REQUEST_STATUSES, FINISHED_STATUSES, OPEN_STATUSES, EXPECTED_OPTIONS,
} from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

const DEMAND_SELECT = {
  id: true, customerId: true, customerName: true, customerPhone: true, phoneKey: true, quantity: true,
  expectedBy: true, expectedLabel: true, lastAskedAt: true, createdAt: true, status: true, timesAsked: true,
}

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = request.nextUrl.searchParams
  const businessId = sp.get('businessId') || ''
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  const { member, canManage } = requestAccess(user, businessId)
  if (!member) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const status = sp.get('status') || 'active'
  const where: any = { businessId, mergedIntoId: null }
  if (status === 'active') where.status = { notIn: FINISHED_STATUSES }
  else if (status !== 'all' && (REQUEST_STATUSES as readonly string[]).includes(status)) where.status = status

  const rows = await prisma.customerItemRequests.findMany({
    where,
    take: 1000,
    orderBy: { lastDemandAt: 'desc' },
    include: { demands: { select: DEMAND_SELECT }, product: { select: { id: true, name: true } } },
  })

  const items = rows.map(r => {
    const s = summarize(r.demands)
    return {
      id: r.id, description: r.description, details: r.details, status: r.status,
      product: r.product, createdAt: r.createdAt, lastDemandAt: r.lastDemandAt,
      expiresAt: OPEN_STATUSES.includes(r.status as any) ? expiresAt(r.lastDemandAt) : null,
      ...s,
    }
  })

  const sort = sp.get('sort') || 'customers'
  const t = (d: Date | null, empty: number) => (d ? +new Date(d) : empty)
  const bySoonest = (a: any, b: any) => t(a.soonestExpected, Infinity) - t(b.soonestExpected, Infinity)
  items.sort((a, b) => {
    switch (sort) {
      case 'quantity': return b.totalQuantity - a.totalQuantity || b.customers - a.customers
      case 'expected': return bySoonest(a, b) || b.customers - a.customers
      case 'recent': return t(b.lastRequested, 0) - t(a.lastRequested, 0)
      case 'status': return REQUEST_STATUSES.indexOf(a.status as any) - REQUEST_STATUSES.indexOf(b.status as any) || b.customers - a.customers
      default: return b.customers - a.customers || bySoonest(a, b)
    }
  })

  return NextResponse.json({ success: true, data: items, canManage })
}

export async function POST(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  const businessId = String(body.businessId || '')
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  const { member } = requestAccess(user, businessId)
  if (!member) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const description = String(body.description || '').trim()
  const requestId = body.requestId ? String(body.requestId) : null
  if (!requestId && !description) return NextResponse.json({ error: 'Describe the item the customer asked for' }, { status: 400 })
  if (description.length > 200) return NextResponse.json({ error: 'Keep the item description under 200 characters' }, { status: 400 })
  if (body.expectedLabel && !EXPECTED_OPTIONS.some(o => o.value === body.expectedLabel)) {
    return NextResponse.json({ error: 'Unknown purchase timeframe' }, { status: 400 })
  }
  const rawPhone = body.customerPhone ? String(body.customerPhone).trim() : ''
  if (rawPhone && !phoneKey(rawPhone)) return NextResponse.json({ error: 'That phone number looks incomplete' }, { status: 400 })

  // Link the customer record with this phone, if there is one (customer details are never changed here).
  const match = rawPhone ? await findCustomerByPhone(businessId, rawPhone) : null

  try {
    const result = await prisma.$transaction(async (tx: any) => {
      let req
      if (requestId) {
        req = await tx.customerItemRequests.findFirst({ where: { id: requestId, businessId } })
        if (!req) throw Object.assign(new Error('That request was not found in this business'), { status: 404 })
        if (FINISHED_STATUSES.includes(req.status) || req.mergedIntoId) {
          throw Object.assign(new Error('That request is closed; start a new one'), { status: 409 })
        }
      } else {
        req = await tx.customerItemRequests.create({
          data: { businessId, description, details: body.details ? String(body.details).trim() || null : null, createdBy: user.id },
        })
        await tx.customerItemRequestHistory.create({ data: { requestId: req.id, toStatus: 'NEW', userId: user.id, note: 'Requested at the POS' } })
      }
      const { demand, repeat } = await addDemandInTx(tx, req.id, {
        customerId: match?.id || null,
        customerName: body.customerName ? String(body.customerName).trim() : (match?.name || null),
        customerPhone: rawPhone || null,
        quantity: body.quantity,
        expectedLabel: body.expectedLabel || null,
        notes: body.notes ? String(body.notes) : null,
      }, user.id)
      return { req, demand, repeat }
    })

    const what = result.repeat ? 'Asked again: added to their earlier request' : requestId ? 'Customer added to the request' : 'Request saved'
    return NextResponse.json({
      success: true,
      message: `${what} — ${result.req.description}`,
      data: { requestId: result.req.id, demandId: result.demand.id, repeat: result.repeat, matchedCustomer: match ? { id: match.id, name: match.name, customerNumber: match.customerNumber } : null },
    }, { status: requestId ? 200 : 201 })
  } catch (e: any) {
    if (e?.status) return NextResponse.json({ error: e.message }, { status: e.status })
    console.error('[customer-requests] POST failed:', e)
    return NextResponse.json({ error: 'Could not save the request' }, { status: 500 })
  }
}
