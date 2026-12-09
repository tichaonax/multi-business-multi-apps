import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { createAuditLog } from '@/lib/audit'
import {
  backEntryRange, booksClosed, canApproveBackEntry, canBackEnter, dateOf, dateProblem, daySummary, dbDate,
} from '@/lib/back-entry'

/**
 * MBM-396: back-entry days (paper sales entered later under their own date).
 *
 * GET ?businessId=            the calling cashier's open days (to resume) and
 *                             the allowed range; dates already submitted
 * GET ?businessId=&manager=1  every cashier's submitted (and recently approved)
 *                             days, for the manager (canCloseBooks)
 * GET ?dayId=                 one day and its sales summary
 * POST { action: 'start', businessId, date }                 open or resume a date
 * POST { action: 'submit', dayId, cashAmount, ecocashAmount, notes }  that date's EOD
 * POST { action: 'approve', dayId, managerNotes }            manager
 * POST { action: 'discard', dayId }                          an open day with no sales
 */

const dayOut = async (day: any) => ({
  id: day.id,
  businessId: day.businessId,
  cashierId: day.cashierId,
  cashierName: day.cashier?.name ?? null,
  businessDate: dateOf(day.businessDate),
  status: day.status,
  startedAt: day.startedAt,
  cashAmount: Number(day.cashAmount),
  ecocashAmount: Number(day.ecocashAmount),
  notes: day.notes,
  submittedAt: day.submittedAt,
  submittedByName: day.submittedBy?.name ?? null,
  approvedAt: day.approvedAt,
  approvedByName: day.approvedBy?.name ?? null,
  managerNotes: day.managerNotes,
  summary: await daySummary(day),
})
const withNames = { cashier: { select: { name: true } }, submittedBy: { select: { name: true } }, approvedBy: { select: { name: true } } }

export async function GET(request: NextRequest) {
  try {
    const user: any = await getServerUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const sp = new URL(request.url).searchParams
    const dayId = sp.get('dayId')

    if (dayId) {
      const day = await prisma.backEntryDays.findUnique({ where: { id: dayId }, include: withNames })
      if (!day) return NextResponse.json({ error: 'Back-entry day not found' }, { status: 404 })
      if (day.cashierId !== user.id && !canApproveBackEntry(user, day.businessId)) {
        return NextResponse.json({ error: 'Not your back-entry day' }, { status: 403 })
      }
      return NextResponse.json({ success: true, day: await dayOut(day) })
    }

    const businessId = sp.get('businessId')
    if (!businessId) return NextResponse.json({ error: 'businessId required' }, { status: 400 })
    const range = backEntryRange()

    if (sp.get('manager') === '1') {
      if (!canApproveBackEntry(user, businessId)) return NextResponse.json({ error: 'Managers only' }, { status: 403 })
      const days = await prisma.backEntryDays.findMany({
        where: { businessId, status: { in: ['SUBMITTED', 'APPROVED'] }, businessDate: { gte: dbDate(range.minDate) } },
        include: withNames,
        orderBy: [{ status: 'desc' }, { businessDate: 'asc' }], // SUBMITTED (to approve) first
      })
      return NextResponse.json({ success: true, days: await Promise.all(days.map(dayOut)) })
    }

    if (!canBackEnter(user, businessId)) return NextResponse.json({ error: 'You cannot sell in this business' }, { status: 403 })
    const mine = await prisma.backEntryDays.findMany({
      where: { businessId, cashierId: user.id, businessDate: { gte: dbDate(range.minDate) } },
      include: withNames,
      orderBy: { businessDate: 'asc' },
    })
    const open = mine.filter(d => d.status === 'OPEN')
    // Dates whose books the manager has closed (same rule as booksClosed): the calendar greys them out
    const closed = await prisma.savedReports.findMany({
      where: {
        businessId,
        reportDate: { gte: dbDate(range.minDate), lte: dbDate(range.maxDate) },
        OR: [{ reportType: 'DAILY_BOOKS_CLOSE' }, { reportType: 'END_OF_DAY', isLocked: true }],
      },
      select: { reportDate: true },
    })
    return NextResponse.json({
      success: true,
      ...range,
      openDays: await Promise.all(open.map(dayOut)),
      submittedDates: mine.filter(d => d.status !== 'OPEN').map(d => dateOf(d.businessDate)),
      closedDates: [...new Set(closed.map(c => dateOf(c.reportDate)))],
    })
  } catch (error) {
    console.error('[pos/back-entry GET]', error)
    return NextResponse.json({ error: 'Failed to load back entry' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const user: any = await getServerUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const body = await request.json().catch(() => ({}))
    const action = body.action

    if (action === 'start') {
      const { businessId, date } = body
      if (!businessId) return NextResponse.json({ error: 'businessId required' }, { status: 400 })
      if (!canBackEnter(user, businessId)) return NextResponse.json({ error: 'You cannot sell in this business' }, { status: 403 })
      const problem = dateProblem(date)
      if (problem) return NextResponse.json({ error: problem }, { status: 400 })
      if (await booksClosed(businessId, date)) {
        return NextResponse.json({ error: `The books for ${date} are already closed: back entry is not allowed for that date` }, { status: 409 })
      }
      const key = { businessId_cashierId_businessDate: { businessId, cashierId: user.id, businessDate: dbDate(date) } }
      let day = await prisma.backEntryDays.findUnique({ where: key, include: withNames })
      if (day && day.status !== 'OPEN') {
        return NextResponse.json({ error: `You already submitted the back-entry EOD for ${date}: no more entries for that date` }, { status: 409 })
      }
      let resumed = !!day
      if (!day) {
        try {
          day = await prisma.backEntryDays.create({
            data: { businessId, cashierId: user.id, businessDate: dbDate(date), status: 'OPEN' },
            include: withNames,
          })
          await createAuditLog({
            userId: user.id, action: 'BACK_ENTRY_DAY_STARTED', entityType: 'BackEntryDay', entityId: day.id, businessId,
            newValues: { businessDate: date, status: 'OPEN' },
          })
        } catch (e: any) {
          if (e?.code !== 'P2002') throw e
          day = await prisma.backEntryDays.findUnique({ where: key, include: withNames }) // started at the same moment elsewhere
          resumed = true
          if (!day || day.status !== 'OPEN') return NextResponse.json({ error: `Back entry for ${date} is closed` }, { status: 409 })
        }
      }
      return NextResponse.json({ success: true, resumed, day: await dayOut(day) })
    }

    const day = body.dayId ? await prisma.backEntryDays.findUnique({ where: { id: body.dayId } }) : null
    if (!day) return NextResponse.json({ error: 'Back-entry day not found' }, { status: 404 })
    const d = dateOf(day.businessDate)

    if (action === 'submit') {
      if (day.cashierId !== user.id) return NextResponse.json({ error: 'Only the cashier who entered the sales submits their EOD' }, { status: 403 })
      if (day.status !== 'OPEN') return NextResponse.json({ error: `The back-entry EOD for ${d} is already submitted` }, { status: 409 })
      const cash = Number(body.cashAmount), ecocash = Number(body.ecocashAmount ?? 0)
      if (!isFinite(cash) || cash < 0 || !isFinite(ecocash) || ecocash < 0) {
        return NextResponse.json({ error: 'Enter the cash (and EcoCash) amounts, zero or more' }, { status: 400 })
      }
      const summary = await daySummary(day)
      // Only while still OPEN: a sale and the submit at the same moment can't both win
      const done = await prisma.backEntryDays.updateMany({
        where: { id: day.id, status: 'OPEN' },
        data: {
          status: 'SUBMITTED', cashAmount: cash, ecocashAmount: ecocash, notes: body.notes?.trim() || null,
          submittedAt: new Date(), submittedById: user.id,
        },
      })
      if (done.count === 0) return NextResponse.json({ error: `The back-entry EOD for ${d} is already submitted` }, { status: 409 })
      await createAuditLog({
        userId: user.id, action: 'BACK_ENTRY_DAY_SUBMITTED', entityType: 'BackEntryDay', entityId: day.id, businessId: day.businessId,
        oldValues: { status: 'OPEN' },
        newValues: { status: 'SUBMITTED', businessDate: d, cashCounted: cash, ecocashCounted: ecocash, sales: summary.count, salesTotal: summary.total, cashSales: summary.cash, ecocashSales: summary.ecocash },
      })
      notifyManagers(day.businessId, user, d).catch(() => {})
      const fresh = await prisma.backEntryDays.findUnique({ where: { id: day.id }, include: withNames })
      return NextResponse.json({ success: true, day: await dayOut(fresh) })
    }

    if (action === 'approve') {
      if (!canApproveBackEntry(user, day.businessId)) return NextResponse.json({ error: 'Managers only' }, { status: 403 })
      if (day.status !== 'SUBMITTED') return NextResponse.json({ error: day.status === 'APPROVED' ? 'Already approved' : 'The cashier has not submitted this date yet' }, { status: 409 })
      const done = await prisma.backEntryDays.updateMany({
        where: { id: day.id, status: 'SUBMITTED' },
        data: { status: 'APPROVED', approvedAt: new Date(), approvedById: user.id, managerNotes: body.managerNotes?.trim() || null },
      })
      if (done.count === 0) return NextResponse.json({ error: 'Already approved' }, { status: 409 })
      await createAuditLog({
        userId: user.id, action: 'BACK_ENTRY_DAY_APPROVED', entityType: 'BackEntryDay', entityId: day.id, businessId: day.businessId,
        oldValues: { status: 'SUBMITTED' }, newValues: { status: 'APPROVED', businessDate: d, managerNotes: body.managerNotes?.trim() || null },
      })
      const fresh = await prisma.backEntryDays.findUnique({ where: { id: day.id }, include: withNames })
      return NextResponse.json({ success: true, day: await dayOut(fresh) })
    }

    if (action === 'discard') {
      if (day.cashierId !== user.id) return NextResponse.json({ error: 'Not your back-entry day' }, { status: 403 })
      if (day.status !== 'OPEN') return NextResponse.json({ error: 'Only an open date can be discarded' }, { status: 409 })
      const summary = await daySummary(day)
      if (summary.count > 0) return NextResponse.json({ error: `${d} already has ${summary.count} sale(s): submit its EOD instead` }, { status: 409 })
      await prisma.backEntryDays.deleteMany({ where: { id: day.id, status: 'OPEN' } })
      await createAuditLog({
        userId: user.id, action: 'DELETE', entityType: 'BackEntryDay', entityId: day.id, businessId: day.businessId,
        oldValues: { businessDate: d, status: 'OPEN' }, metadata: { reason: 'back-entry date opened by mistake, no sales' },
      })
      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (error) {
    console.error('[pos/back-entry POST]', error)
    return NextResponse.json({ error: 'Back entry failed' }, { status: 500 })
  }
}

// Managers (canCloseBooks roles or permission) hear about a submitted back-entry date
const CLOSE_BOOKS_ROLES = new Set(['admin', 'owner', 'business-owner', 'manager'])
async function notifyManagers(businessId: string, user: any, d: string) {
  const members = await prisma.businessMemberships.findMany({
    where: { businessId, isActive: true },
    select: { userId: true, role: true, permissions: true },
  })
  const ids = members
    .filter(m => m.userId !== user.id && (CLOSE_BOOKS_ROLES.has(m.role) || (m.permissions as any)?.canCloseBooks === true))
    .map(m => m.userId)
  if (!ids.length) return
  await prisma.appNotification.createMany({
    data: ids.map(userId => ({
      userId,
      type: 'BACK_ENTRY_SUBMITTED',
      title: `Back-entry EOD — ${user.name ?? 'Cashier'}`,
      message: `${user.name ?? 'A cashier'} submitted the back-entry EOD for ${d} (sales entered later from paper). Review and approve it.`,
      linkUrl: `/eod/manager?tab=back-entry`,
      expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    })),
    skipDuplicates: true,
  })
}
