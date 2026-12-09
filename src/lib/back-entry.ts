/**
 * MBM-396: back entry — sales written on paper (for example during a server
 * outage) entered later in the POS under their own business date.
 *
 * A cashier opens a back-entry DAY (BackEntryDays: business + cashier + date).
 * While it is OPEN, the live POS order routes accept its id and write the sale
 * with transactionDate = that date (noon UTC, as the older manual entry did),
 * isManualEntry = true and attributes.backEntry = { businessDate, backEntryDayId }.
 * Reports already count COALESCE(transactionDate, createdAt), so the sale lands
 * on its own date, never on today. createdAt / createdBy record when and by
 * whom it was entered.
 *
 * The day is the date's own cash record and EOD: the cashier submits it (no
 * more entries), a manager approves it. It never touches the live day's EOD.
 */
import { prisma } from '@/lib/prisma'
import { isSystemAdmin, hasPermission, type SessionUser } from '@/lib/permission-utils'

export const BACK_ENTRY_MAX_DAYS = 90

/** Today on this server (the business's local date, as the EOD screens use) */
export const todayStr = () => new Date().toLocaleDateString('en-CA')
export const addDays = (d: string, n: number) => {
  const t = new Date(d + 'T00:00:00.000Z')
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}
/** For @db.Date columns (Prisma stores the UTC date) */
export const dbDate = (d: string) => new Date(d + 'T00:00:00.000Z')
/** For BusinessOrders.transactionDate (noon UTC: the same date in every timezone we run in) */
export const saleDate = (d: string) => new Date(d + 'T12:00:00.000Z')
export const dateOf = (dt: Date) => dt.toISOString().slice(0, 10)

/** The dates back entry allows: from 90 days ago to yesterday */
export function backEntryRange() {
  const today = todayStr()
  return { minDate: addDays(today, -BACK_ENTRY_MAX_DAYS), maxDate: addDays(today, -1) }
}

/** Why a date can't be back-entered (format or range), or null */
export function dateProblem(d: unknown): string | null {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(dbDate(d).getTime()) || dateOf(dbDate(d)) !== d) {
    return 'Choose a valid date'
  }
  const { minDate, maxDate } = backEntryRange()
  if (d > maxDate) return 'Back entry is for past dates only (yesterday or earlier)'
  if (d < minDate) return `Back entry goes back at most ${BACK_ENTRY_MAX_DAYS} days (to ${minDate})`
  return null
}

/** The manager closed the books for that date (closed day or locked end-of-day report) */
export async function booksClosed(businessId: string, d: string): Promise<boolean> {
  const closed = await prisma.savedReports.findFirst({
    where: {
      businessId,
      reportDate: dbDate(d),
      OR: [{ reportType: 'DAILY_BOOKS_CLOSE' }, { reportType: 'END_OF_DAY', isLocked: true }],
    },
    select: { id: true },
  })
  return !!closed
}

/** Who may back-enter in a business: whoever can sell there (an active member), or a system admin */
export function canBackEnter(user: SessionUser, businessId: string): boolean {
  if (isSystemAdmin(user)) return true
  return !!user.businessMemberships?.some((m: any) => m.businessId === businessId && m.isActive)
}

/** Who may approve a submitted day: a manager (canCloseBooks) or a system admin */
export function canApproveBackEntry(user: SessionUser, businessId: string): boolean {
  return isSystemAdmin(user) || (user as any).role === 'admin' || hasPermission(user, 'canCloseBooks', businessId)
}

/** Filter for a day's orders */
export const dayOrdersWhere = (day: { id: string; businessId: string }) => ({
  businessId: day.businessId,
  isManualEntry: true,
  status: { notIn: ['CANCELLED', 'REFUNDED'] as any },
  attributes: { path: ['backEntry', 'backEntryDayId'], equals: day.id },
})

/** A day's sales: count and totals by payment method */
export async function daySummary(day: { id: string; businessId: string }) {
  const groups = await prisma.businessOrders.groupBy({
    by: ['paymentMethod'],
    where: dayOrdersWhere(day) as any,
    _sum: { totalAmount: true },
    _count: { _all: true },
  })
  const byMethod: Record<string, { count: number; total: number }> = {}
  let count = 0, total = 0
  for (const g of groups) {
    const m = g.paymentMethod || 'OTHER'
    const t = Number(g._sum.totalAmount || 0)
    byMethod[m] = { count: g._count._all, total: t }
    count += g._count._all
    total += t
  }
  return {
    count,
    total,
    cash: byMethod.CASH?.total || 0,
    ecocash: byMethod.ECOCASH?.total || 0,
    byMethod,
  }
}

/** Payment methods back entry refuses: they change customer balances after the fact */
export const BACK_ENTRY_REFUSED_METHODS = new Set(['LAYAWAY', 'STORE_CREDIT', 'NET_30', 'CREDIT', 'ON_DELIVERY', 'ON_PICKUP'])

/**
 * The order routes: check a sale for a back-entry day. Returns the date to
 * write the sale under, or an error (status + message). Refuses WiFi token
 * items, credit-type payments and loyalty rewards (decided with the user).
 */
export async function checkBackEntrySale(opts: {
  user: SessionUser
  businessId: string
  backEntryDayId: string
  paymentMethod?: string | null
  items: Array<{ attributes?: any }>
  usesReward?: boolean
}): Promise<{ ok: true; businessDate: string; dayId: string } | { ok: false; status: number; error: string }> {
  const { user, businessId, backEntryDayId } = opts
  const day = await prisma.backEntryDays.findUnique({ where: { id: backEntryDayId } })
  if (!day || day.businessId !== businessId) return { ok: false, status: 404, error: 'Back-entry day not found for this business' }
  if (day.cashierId !== user.id) return { ok: false, status: 403, error: 'This back-entry day belongs to another cashier' }
  const d = dateOf(day.businessDate)
  if (day.status !== 'OPEN') return { ok: false, status: 409, error: `The EOD for back entry on ${d} has been submitted: no more sales can be added for that date` }
  const problem = dateProblem(d)
  if (problem) return { ok: false, status: 409, error: problem }
  if (await booksClosed(businessId, d)) return { ok: false, status: 409, error: `The books for ${d} are closed: no more sales can be added for that date` }
  if (!canBackEnter(user, businessId)) return { ok: false, status: 403, error: 'You can no longer sell in this business' }
  if (opts.items.some(i => i.attributes?.wifiToken === true || i.attributes?.r710Token === true)) {
    return { ok: false, status: 400, error: 'WiFi tokens cannot be back-entered (a token cannot be issued after the fact). Remove them from the cart.' }
  }
  if (opts.paymentMethod && BACK_ENTRY_REFUSED_METHODS.has(opts.paymentMethod)) {
    return { ok: false, status: 400, error: 'Back entry takes cash, EcoCash, card or similar payments: not layby, store credit, account (NET 30) or pay-later.' }
  }
  if (opts.usesReward) return { ok: false, status: 400, error: 'Loyalty rewards and sample offers cannot be used in back entry' }
  return { ok: true, businessDate: d, dayId: day.id }
}
