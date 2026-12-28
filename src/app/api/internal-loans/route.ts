/**
 * MBM-403 Phase 2: internal loans (borrowing between a business's own accounts).
 * GET ?businessId=&status=open|OUTSTANDING|PARTIALLY_REPAID|REPAID|all&from=&to=&lenderId=&borrower=CASH_BUCKET|<accountId>&requestedBy=&approvedBy=
 * Admins may leave businessId out (all businesses).
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { loanAgeDays } from '@/lib/internal-loans'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = request.nextUrl.searchParams
  const businessId = sp.get('businessId') || ''
  const isAdmin = user.role === 'admin'
  if (!businessId && !isAdmin) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })

  const perms = getEffectivePermissions(user, businessId || undefined)
  const canView = isAdmin || perms.canApproveInternalBorrowing || perms.canViewExpenseReports || perms.canAccessExpenseAccount
  if (!canView) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const canManage = isAdmin || !!perms.canApproveInternalBorrowing

  const status = sp.get('status') || 'open'
  const where: any = {}
  if (businessId) where.businessId = businessId
  if (status === 'open') where.status = { in: ['OUTSTANDING', 'PARTIALLY_REPAID'] }
  else if (status !== 'all') where.status = status
  const from = sp.get('from'), to = sp.get('to')
  if (from || to) {
    where.borrowedAt = {}
    if (from) where.borrowedAt.gte = new Date(from + 'T00:00:00')
    if (to) where.borrowedAt.lte = new Date(to + 'T23:59:59.999')
  }
  if (sp.get('lenderId')) where.lenderAccountId = sp.get('lenderId')
  const borrower = sp.get('borrower')
  if (borrower === 'CASH_BUCKET') where.borrowerType = 'CASH_BUCKET'
  else if (borrower) where.borrowerAccountId = borrower
  if (sp.get('requestedBy')) where.requestedBy = sp.get('requestedBy')
  if (sp.get('approvedBy')) where.approvedBy = sp.get('approvedBy')

  const [loans, openLoans, business] = await Promise.all([
    prisma.internalLoans.findMany({
      where,
      orderBy: { borrowedAt: 'desc' },
      take: 500,
      include: {
        business: { select: { id: true, name: true } },
        lenderAccount: { select: { id: true, accountName: true } },
        borrowerAccount: { select: { id: true, accountName: true } },
        repayments: { orderBy: { repaidAt: 'asc' }, select: { id: true, amount: true, repaidAt: true, method: true, repaidBy: true } },
      },
    }),
    // The summary always covers every open loan in scope (the dashboard card uses it).
    prisma.internalLoans.findMany({
      where: { ...(businessId ? { businessId } : {}), status: { in: ['OUTSTANDING', 'PARTIALLY_REPAID'] } },
      select: { remainingAmount: true, borrowedAt: true },
    }),
    businessId ? prisma.businesses.findUnique({ where: { id: businessId }, select: { drawerFloat: true } }) : null,
  ])

  const userIds = [...new Set(loans.flatMap((l: any) => [l.requestedBy, l.approvedBy, ...l.repayments.map((r: any) => r.repaidBy)]).filter(Boolean))] as string[]
  const users = userIds.length ? await prisma.users.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : []
  const nameOf = (id: string | null) => (id ? users.find(u => u.id === id)?.name ?? 'Unknown' : null)

  const totalOutstanding = Math.round(openLoans.reduce((s, l) => s + Number(l.remainingAmount), 0) * 100) / 100
  const oldestDays = openLoans.length ? Math.max(...openLoans.map(l => loanAgeDays(l.borrowedAt))) : 0

  return NextResponse.json({
    success: true,
    data: {
      summary: {
        totalOutstanding,
        openCount: openLoans.length,
        oldestDays,
        level: openLoans.length === 0 ? 'none' : oldestDays >= 14 ? 'red' : oldestDays >= 7 ? 'amber' : 'ok',
      },
      drawerFloat: business ? Number(business.drawerFloat) : null,
      canManage,
      loans: loans.map((l: any) => {
        const amount = Number(l.amount)
        const remaining = Number(l.remainingAmount)
        return {
          id: l.id,
          businessId: l.businessId,
          businessName: l.business?.name,
          lender: l.lenderAccount,
          borrowerType: l.borrowerType,
          borrowerLabel: l.borrowerType === 'CASH_BUCKET' ? 'Cash drawer' : l.borrowerAccount?.accountName ?? 'Account',
          borrowerAccountId: l.borrowerAccountId,
          amount,
          repaid: Math.round((amount - remaining) * 100) / 100,
          remaining,
          status: l.status,
          borrowedAt: l.borrowedAt,
          ageDays: loanAgeDays(l.borrowedAt),
          requestType: l.requestType,
          requestId: l.requestId,
          requestLink: l.requestType === 'PETTY_CASH' ? `/petty-cash/${l.requestId}` : `/expense-accounts/payment-batches/${l.requestId}/review`,
          requestedBy: nameOf(l.requestedBy),
          requestedById: l.requestedBy,
          approvedBy: nameOf(l.approvedBy),
          approvedById: l.approvedBy,
          notes: l.notes,
          repayments: l.repayments.map((r: any) => ({ id: r.id, amount: Number(r.amount), repaidAt: r.repaidAt, method: r.method, repaidBy: nameOf(r.repaidBy) })),
        }
      }),
    },
  })
}
