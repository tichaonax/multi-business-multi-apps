/**
 * MBM-405: customer item requests (wish list). Items customers ask for that the business doesn't stock,
 * captured from the POS, grouped per item (one request, one demand entry per interested customer),
 * ranked by demand, with a status history and a 3-month auto-expiry counted from the latest customer.
 */
import { prisma } from '@/lib/prisma'
import { getEffectivePermissions } from '@/lib/permission-utils'

import {
  REQUEST_STATUSES, OPEN_STATUSES, FINISHED_STATUSES, EXPECTED_OPTIONS, EXPIRY_MONTHS, phoneKey, expectedByFor,
  type RequestStatus,
} from '@/lib/customer-requests-shared'
export * from '@/lib/customer-requests-shared'


/** The same normalization in SQL, for business_customers.phone. */
const SQL_PHONE_KEY = `(CASE
  WHEN regexp_replace(phone, '\\D', '', 'g') LIKE '00%' THEN substr(regexp_replace(phone, '\\D', '', 'g'), 3)
  WHEN regexp_replace(phone, '\\D', '', 'g') LIKE '0%' THEN '263' || substr(regexp_replace(phone, '\\D', '', 'g'), 2)
  WHEN length(regexp_replace(phone, '\\D', '', 'g')) = 9 THEN '263' || regexp_replace(phone, '\\D', '', 'g')
  ELSE regexp_replace(phone, '\\D', '', 'g') END)`

export interface MatchedCustomer { id: string; name: string; customerNumber: string; phone: string | null; businessId: string; businessName: string | null }

/**
 * The existing customer with this phone number. Each organization has its own database, so this only
 * ever finds customers of the same organization. A phone identifies one person across the businesses
 * (the /api/customers rule), so this business's own record is preferred, then any other.
 */
export async function findCustomerByPhone(businessId: string, rawPhone: string): Promise<MatchedCustomer | null> {
  const key = phoneKey(rawPhone)
  if (!key) return null
  const rows: MatchedCustomer[] = await prisma.$queryRawUnsafe(
    `SELECT c.id, c.name, c."customerNumber", c.phone, c."businessId", b.name AS "businessName"
       FROM business_customers c LEFT JOIN businesses b ON b.id = c."businessId"
      WHERE c.phone IS NOT NULL AND c."isActive" = true AND ${SQL_PHONE_KEY.replace(/phone/g, 'c.phone')} = $1
      ORDER BY (c."businessId" = $2) DESC, c."createdAt" ASC
      LIMIT 1`,
    key, businessId,
  )
  return rows[0] || null
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2)

/** Requests of this business still taking customers, with wording like `q` (best first). */
export async function suggestRequests(businessId: string, q: string, limit = 6) {
  const qw = words(q)
  if (!qw.length) return []
  const open = await prisma.customerItemRequests.findMany({
    where: { businessId, mergedIntoId: null, status: { notIn: FINISHED_STATUSES } },
    select: { id: true, description: true, details: true, status: true, lastDemandAt: true, _count: { select: { demands: true } } },
    orderBy: { lastDemandAt: 'desc' },
    take: 1000,
  })
  return open
    .map(r => {
      const rw = words(`${r.description} ${r.details || ''}`)
      const hits = qw.filter(w => rw.some(x => x.startsWith(w) || w.startsWith(x))).length
      return { r, score: hits / qw.length }
    })
    .filter(x => x.score >= 0.5)
    .sort((a, b) => b.score - a.score || b.r._count.demands - a.r._count.demands)
    .slice(0, limit)
    .map(x => ({ id: x.r.id, description: x.r.description, details: x.r.details, status: x.r.status, customers: x.r._count.demands }))
}

export interface DemandInput {
  customerId?: string | null
  customerName?: string | null
  customerPhone?: string | null
  quantity?: number | null
  expectedLabel?: string | null
  notes?: string | null
}

/**
 * Add a customer to a request. The same customer (linked record, else phone) asking again for the same
 * request adds a repeat to their entry instead of a second entry. Moves the request's lastDemandAt, so its
 * 3 months start again.
 */
export async function addDemandInTx(tx: any, requestId: string, input: DemandInput, userId: string) {
  const key = phoneKey(input.customerPhone)
  const now = new Date()
  const quantity = Math.max(1, Math.floor(Number(input.quantity) || 1))
  const expectedBy = expectedByFor(input.expectedLabel, now)
  const sameCustomer = input.customerId || key
    ? await tx.customerItemRequestDemands.findFirst({
        where: { requestId, OR: [...(input.customerId ? [{ customerId: input.customerId }] : []), ...(key ? [{ phoneKey: key }] : [])] },
      })
    : null

  let demand, repeat = false
  if (sameCustomer) {
    repeat = true
    demand = await tx.customerItemRequestDemands.update({
      where: { id: sameCustomer.id },
      data: {
        timesAsked: { increment: 1 },
        lastAskedAt: now,
        quantity,
        ...(input.expectedLabel ? { expectedLabel: input.expectedLabel, expectedBy } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
        ...(!sameCustomer.customerId && input.customerId ? { customerId: input.customerId } : {}),
        ...(!sameCustomer.customerName && input.customerName ? { customerName: input.customerName } : {}),
        // asking again means they are interested again
        ...(sameCustomer.status === 'NOT_INTERESTED' ? { status: 'WAITING' } : {}),
      },
    })
  } else {
    demand = await tx.customerItemRequestDemands.create({
      data: {
        requestId,
        customerId: input.customerId || null,
        customerName: input.customerName?.trim() || null,
        customerPhone: input.customerPhone?.trim() || null,
        phoneKey: key,
        quantity,
        expectedLabel: input.expectedLabel || null,
        expectedBy,
        notes: input.notes?.trim() || null,
        createdBy: userId,
      },
    })
  }
  await tx.customerItemRequests.update({ where: { id: requestId }, data: { lastDemandAt: now } })
  return { demand, repeat }
}

/** Change a request's status and record who, when and why. */
export async function setStatusInTx(tx: any, requestId: string, toStatus: RequestStatus, userId: string | null, note?: string | null) {
  const r = await tx.customerItemRequests.findUnique({ where: { id: requestId }, select: { status: true } })
  if (!r) throw new Error('Request not found')
  if (r.status === toStatus && !note) return r
  const finished = FINISHED_STATUSES.includes(toStatus)
  const updated = await tx.customerItemRequests.update({
    where: { id: requestId },
    data: {
      status: toStatus,
      closedAt: finished ? new Date() : null,
      // reopening an expired request gives it a fresh 3 months
      ...(r.status === 'EXPIRED' && !finished ? { lastDemandAt: new Date() } : {}),
    },
  })
  await tx.customerItemRequestHistory.create({
    data: { requestId, fromStatus: r.status, toStatus, note: note?.trim() || null, userId },
  })
  return updated
}

/** Customers counted once each: linked record, else phone, else the entry itself. */
const customerIdentity = (d: { id: string; customerId: string | null; phoneKey: string | null }) => d.customerId || d.phoneKey || d.id

/** The demand figures shown for a request (people no longer interested are left out). */
export function summarize(demands: Array<{ id: string; customerId: string | null; phoneKey: string | null; quantity: number; expectedBy: Date | null; lastAskedAt: Date; createdAt: Date; status: string; timesAsked: number }>) {
  const active = demands.filter(d => d.status !== 'NOT_INTERESTED')
  const expected = active.map(d => d.expectedBy).filter(Boolean) as Date[]
  const asked = demands.map(d => d.lastAskedAt)
  const first = demands.map(d => d.createdAt)
  return {
    customers: new Set(active.map(customerIdentity)).size,
    totalQuantity: active.reduce((s, d) => s + d.quantity, 0),
    timesAsked: demands.reduce((s, d) => s + d.timesAsked, 0),
    soonestExpected: expected.length ? new Date(Math.min(...expected.map(d => +d))) : null,
    lastRequested: asked.length ? new Date(Math.max(...asked.map(d => +d))) : null,
    firstRequested: first.length ? new Date(Math.min(...first.map(d => +d))) : null,
    waiting: active.filter(d => d.status === 'WAITING').length,
  }
}

/**
 * Nightly: NEW / UNDER_REVIEW requests nobody asked for in 3 months become EXPIRED, recorded as a
 * system change. ORDERED or later is never expired.
 */
export async function expireStaleRequests(now = new Date()): Promise<number> {
  const cutoff = new Date(now)
  cutoff.setMonth(cutoff.getMonth() - EXPIRY_MONTHS)
  const stale = await prisma.customerItemRequests.findMany({
    where: { status: { in: OPEN_STATUSES }, lastDemandAt: { lt: cutoff }, mergedIntoId: null },
    select: { id: true },
  })
  for (const r of stale) {
    await prisma.$transaction(tx =>
      setStatusInTx(tx, r.id, 'EXPIRED', null, `Expired automatically: no order within ${EXPIRY_MONTHS} months of the latest customer asking`))
  }
  return stale.length
}

/**
 * Who may do what. Anyone working in the business (an active membership, or a system admin) adds requests
 * and sees the list without contact details; Manage Customer Requests (owners, managers, admins) changes
 * statuses, merges, reopens, runs the report and sees names and phone numbers.
 */
export function requestAccess(user: any, businessId: string) {
  const isAdmin = user?.role === 'admin'
  const member = isAdmin || (user?.businessMemberships || []).some((m: any) => m.isActive && m.businessId === businessId)
  const perms: any = member ? getEffectivePermissions(user, businessId) : {}
  return { member, canManage: isAdmin || (member && !!perms.canManageCustomerRequests) }
}
