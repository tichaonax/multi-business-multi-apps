import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { getServerUser } from '@/lib/get-server-user'

// Rejected, cancelled, queued, draft, reversed and pending-approval payments never went out — left out of the list and Total Paid
const NOT_PAID = ['REJECTED', 'CANCELLED', 'QUEUED', 'DRAFT', 'REVERSED', 'PENDING_APPROVAL']

/**
 * MBM-383: every payment to a payee (one you can pick on the page, or a combo), newest first, in
 * the date range — what Payee Payment History lists before a payee is picked.
 * One row per payment, naming its payee (a combo payment: "Several payees").
 * The caller has already checked the user's permissions.
 */
async function allPayeePayments(request: NextRequest) {
  const sp = new URL(request.url).searchParams
  const startDate = sp.get('startDate')
  const endDate = sp.get('endDate')
  const limit = Math.min(parseInt(sp.get('limit') || '200'), 1000)

  // Real payees only — not NONE / OTHER (internal costs), transfers or loan payments
  const where: any = { status: { notIn: NOT_PAID }, payeeType: { in: ['USER', 'EMPLOYEE', 'PERSON', 'BUSINESS', 'SUPPLIER', 'COMBO'] } }
  if (startDate || endDate) {
    where.paymentDate = {}
    if (startDate) where.paymentDate.gte = new Date(startDate)
    if (endDate) { const end = new Date(endDate); end.setUTCDate(end.getUTCDate() + 1); where.paymentDate.lt = end }
  }

  const [rows, totals] = await Promise.all([
    prisma.expenseAccountPayments.findMany({
      where,
      include: {
        expenseAccount: { select: { id: true, accountName: true, accountNumber: true } },
        category: { select: { id: true, name: true, emoji: true } },
        creator: { select: { id: true, name: true, email: true } },
        submitter: { select: { id: true, name: true, email: true } },
        payeeUser: { select: { id: true, name: true } },
        payeeEmployee: { select: { id: true, fullName: true } },
        payeePerson: { select: { id: true, fullName: true } },
        payeeBusiness: { select: { id: true, name: true } },
        payeeSupplier: { select: { id: true, name: true } },
        _count: { select: { expense_payment_receipts: true } },
      },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
      take: limit,
    }),
    prisma.expenseAccountPayments.aggregate({ where, _count: true, _sum: { amount: true } }),
  ])

  const payeeOf = (p: any): { type: string; id: string | null; name: string } => {
    switch (p.payeeType) {
      case 'USER': return { type: 'USER', id: p.payeeUserId, name: p.payeeUser?.name || 'Unknown user' }
      case 'EMPLOYEE': return { type: 'EMPLOYEE', id: p.payeeEmployeeId, name: p.payeeEmployee?.fullName || 'Unknown employee' }
      case 'PERSON': return { type: 'PERSON', id: p.payeePersonId, name: p.payeePerson?.fullName || 'Unknown person' }
      case 'BUSINESS': return { type: 'BUSINESS', id: p.payeeBusinessId, name: p.payeeBusiness?.name || 'Unknown business' }
      case 'SUPPLIER': return { type: 'SUPPLIER', id: p.payeeSupplierId, name: p.payeeSupplier?.name || 'Unknown supplier' }
      case 'COMBO': return { type: 'COMBO', id: null, name: 'Several payees' }
      default: return { type: p.payeeType, id: null, name: p.payeeType }
    }
  }

  const payments = rows.map(p => ({
    id: p.id,
    paymentId: p.id,
    hasReceipt: p._count.expense_payment_receipts > 0,
    amount: Number(p.amount),
    paymentAmount: Number(p.amount),
    paymentDate: p.paymentDate.toISOString(),
    category: p.category,
    receiptNumber: p.receiptNumber,
    notes: p.notes,
    status: p.status,
    expenseAccount: p.expenseAccount,
    createdBy: p.creator,
    submittedBy: p.submitter,
    createdAt: p.createdAt.toISOString(),
    payee: payeeOf(p),
  }))

  return NextResponse.json({
    success: true,
    data: {
      payee: { id: 'ALL', type: 'ALL', name: 'All payees' },
      totalPaid: Number(totals._sum.amount ?? 0),
      paymentCount: totals._count,
      payments,
      pagination: { total: totals._count, limit, offset: 0, hasMore: totals._count > payments.length },
    },
  })
}

/**
 * GET /api/expense-account/payees/[payeeType]/[payeeId]/payments
 * Fetch all payments to a specific payee across ALL expense accounts
 *
 * Query params:
 * - startDate: Filter from this date (optional)
 * - endDate: Filter up to this date (optional)
 * - limit: Number of payments to return (default: 100)
 * - offset: Number of payments to skip (default: 0)
 * - accountId: Filter by specific expense account (optional)
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ payeeType: string; payeeId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Get user permissions — either full account access OR report-viewing
    // access is enough to look up a payee's payment history (this endpoint
    // backs both the account drill-down UI and the expense reports' payee
    // popups/pages, which are gated on canViewExpenseReports, not this).
    const permissions = getEffectivePermissions(user)
    if (!permissions.canAccessExpenseAccount && !permissions.canViewExpenseReports && user.role !== 'admin') {
      return NextResponse.json(
        { error: 'You do not have permission to access expense accounts' },
        { status: 403 }
      )
    }

    const { payeeType, payeeId } = await params

    // MBM-383: /payees/ALL/ALL/payments — every payment that has a payee,
    // newest first, each naming its payee (Payee Payment History with no
    // payee picked yet).
    if (payeeType === 'ALL') return allPayeePayments(request)

    // Validate payeeType (CONTRACTOR is an alias for PERSON — stored as PERSON in DB)
    const validPayeeTypes = ['USER', 'EMPLOYEE', 'PERSON', 'CONTRACTOR', 'BUSINESS', 'SUPPLIER']
    if (!validPayeeTypes.includes(payeeType)) {
      return NextResponse.json(
        { error: 'Invalid payee type. Must be USER, EMPLOYEE, PERSON, CONTRACTOR, BUSINESS, or SUPPLIER' },
        { status: 400 }
      )
    }

    // Get query params
    const { searchParams } = new URL(request.url)
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')
    const limit = parseInt(searchParams.get('limit') || '100')
    const offset = parseInt(searchParams.get('offset') || '0')
    const accountId = searchParams.get('accountId')

    // Build date filter
    const dateFilter: any = {}
    if (startDate) dateFilter.gte = new Date(startDate)
    // MBM-383: up to the start of the next day, so payments made on the end day count
    if (endDate) { const end = new Date(endDate); end.setUTCDate(end.getUTCDate() + 1); dateFilter.lt = end }

    // Build payee filter based on type
    const payeeFilter: any = { status: { notIn: NOT_PAID } }
    switch (payeeType) {
      case 'USER':
        payeeFilter.payeeType = 'USER'
        payeeFilter.payeeUserId = payeeId
        break
      case 'EMPLOYEE':
        payeeFilter.payeeType = 'EMPLOYEE'
        payeeFilter.payeeEmployeeId = payeeId
        break
      case 'PERSON':
      case 'CONTRACTOR':
        payeeFilter.payeeType = 'PERSON'
        payeeFilter.payeePersonId = payeeId
        break
      case 'BUSINESS':
        payeeFilter.payeeType = 'BUSINESS'
        payeeFilter.payeeBusinessId = payeeId
        break
      case 'SUPPLIER':
        payeeFilter.payeeType = 'SUPPLIER'
        payeeFilter.payeeSupplierId = payeeId
        break
    }

    // Add date filter if provided
    if (Object.keys(dateFilter).length > 0) {
      payeeFilter.paymentDate = dateFilter
    }

    // Add account filter if provided
    if (accountId) {
      payeeFilter.expenseAccountId = accountId
    }

    // Fetch payee information
    let payeeInfo: any = null
    switch (payeeType) {
      case 'USER':
        payeeInfo = await prisma.users.findUnique({
          where: { id: payeeId },
          select: { id: true, name: true, email: true },
        })
        break
      case 'EMPLOYEE':
        payeeInfo = await prisma.employees.findUnique({
          where: { id: payeeId },
          select: { id: true, fullName: true, employeeNumber: true },
        })
        break
      case 'PERSON':
      case 'CONTRACTOR':
        payeeInfo = await prisma.persons.findUnique({
          where: { id: payeeId },
          select: { id: true, fullName: true, nationalId: true },
        })
        break
      case 'BUSINESS':
        payeeInfo = await prisma.businesses.findUnique({
          where: { id: payeeId },
          select: { id: true, name: true, type: true },
        })
        break
      case 'SUPPLIER':
        payeeInfo = await prisma.businessSuppliers.findUnique({
          where: { id: payeeId },
          select: { id: true, name: true, notes: true, phone: true, email: true },
        })
        break
    }

    if (!payeeInfo) {
      return NextResponse.json(
        { error: 'Payee not found' },
        { status: 404 }
      )
    }

    // Receipt-level attribution only applies to PERSON/BUSINESS/SUPPLIER —
    // ExpensePaymentReceipts has no payeeUserId/payeeEmployeeId, so USER and
    // EMPLOYEE payees keep the original payment-level-only query below
    // (their payments are never COMBO/split-attributed).
    type NormalizedEntry = {
      id: string
      // The underlying ExpenseAccountPayments row this entry belongs to —
      // for a fromReceipts entry, `id` above is the receipt's own id, so
      // paymentId is what the Payment Details modal / receipts list need.
      paymentId: string
      hasReceipt: boolean
      amount: number
      // The parent payment's own total amount — for a fromReceipts entry
      // this differs from `amount` (that receipt's own amount); used when
      // opening the full receipts list for the payment (expects the
      // payment total, not one receipt's slice of it).
      paymentAmount: number
      paymentDate: string
      category: { id: string; name: string; emoji: string } | null
      receiptNumber: string | null
      receiptUrl: string | null
      notes: string | null
      status: string
      expenseAccount: { id: string; accountName: string; accountNumber: string }
      createdBy: { id: string; name: string; email: string } | null
      submittedBy: { id: string; name: string; email: string } | null
      createdAt: string
    }

    let allEntries: NormalizedEntry[]

    if (payeeType === 'PERSON' || payeeType === 'CONTRACTOR' || payeeType === 'BUSINESS' || payeeType === 'SUPPLIER') {
      const receiptPayeeField = payeeType === 'BUSINESS' ? 'payeeBusinessId' : payeeType === 'SUPPLIER' ? 'payeeSupplierId' : 'payeePersonId'
      const receiptPayeeType = payeeType === 'CONTRACTOR' ? 'PERSON' : payeeType

      const receiptWhere: any = {
        payeeType: receiptPayeeType,
        [receiptPayeeField]: payeeId,
        expensePayment: {
          status: { notIn: NOT_PAID },
          ...(accountId ? { expenseAccountId: accountId } : {}),
        },
      }
      if (Object.keys(dateFilter).length > 0) receiptWhere.receiptDate = dateFilter

      const receipts = await prisma.expensePaymentReceipts.findMany({
        where: receiptWhere,
        select: {
          id: true, amount: true, receiptDate: true, receiptNumber: true, notes: true, description: true, createdAt: true,
          category: { select: { id: true, name: true, emoji: true } },
          creator: { select: { id: true, name: true, email: true } },
          expensePayment: {
            select: {
              id: true,
              status: true,
              amount: true,
              expenseAccount: { select: { id: true, accountName: true, accountNumber: true } },
              category: { select: { id: true, name: true, emoji: true } },
            },
          },
        },
        orderBy: { receiptDate: 'desc' },
      })

      // Payments with this payee directly, but with NO itemized receipts at
      // all — the fallback case (full amount attributed to the payment-level
      // payee, same as the behavior before receipts existed for it).
      const fallbackPayments = await prisma.expenseAccountPayments.findMany({
        where: { ...payeeFilter, expense_payment_receipts: { none: {} } },
        include: {
          expenseAccount: { select: { id: true, accountName: true, accountNumber: true } },
          category: { select: { id: true, name: true, emoji: true } },
          creator: { select: { id: true, name: true, email: true } },
          submitter: { select: { id: true, name: true, email: true } },
        },
        orderBy: { paymentDate: 'desc' },
      })

      const fromReceipts: NormalizedEntry[] = receipts.map((r) => ({
        id: r.id,
        paymentId: r.expensePayment.id,
        hasReceipt: true,
        amount: Number(r.amount),
        paymentAmount: Number(r.expensePayment.amount),
        paymentDate: r.receiptDate.toISOString(),
        category: r.category ?? r.expensePayment.category,
        receiptNumber: r.receiptNumber,
        receiptUrl: null,
        notes: r.notes ?? r.description,
        status: r.expensePayment.status,
        expenseAccount: r.expensePayment.expenseAccount,
        createdBy: r.creator,
        submittedBy: null,
        createdAt: r.createdAt.toISOString(),
      }))
      const fromFallback: NormalizedEntry[] = fallbackPayments.map((p) => ({
        id: p.id,
        paymentId: p.id,
        hasReceipt: false,
        amount: Number(p.amount),
        paymentAmount: Number(p.amount),
        paymentDate: p.paymentDate.toISOString(),
        category: p.category,
        receiptNumber: p.receiptNumber,
        receiptUrl: (p as any).receiptUrl ?? null,
        notes: p.notes,
        status: p.status,
        expenseAccount: p.expenseAccount,
        createdBy: p.creator,
        submittedBy: p.submitter,
        createdAt: p.createdAt.toISOString(),
      }))

      allEntries = [...fromReceipts, ...fromFallback].sort((a, b) => new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime())
    } else {
      const payments = await prisma.expenseAccountPayments.findMany({
        where: payeeFilter,
        include: {
          expenseAccount: { select: { id: true, accountName: true, accountNumber: true } },
          category: { select: { id: true, name: true, emoji: true } },
          creator: { select: { id: true, name: true, email: true } },
          submitter: { select: { id: true, name: true, email: true } },
          _count: { select: { expense_payment_receipts: true } },
        },
        orderBy: { paymentDate: 'desc' },
      })
      allEntries = payments.map((p) => ({
        id: p.id,
        paymentId: p.id,
        hasReceipt: p._count.expense_payment_receipts > 0,
        amount: Number(p.amount),
        paymentAmount: Number(p.amount),
        paymentDate: p.paymentDate.toISOString(),
        category: p.category,
        receiptNumber: p.receiptNumber,
        receiptUrl: (p as any).receiptUrl ?? null,
        notes: p.notes,
        status: p.status,
        expenseAccount: p.expenseAccount,
        createdBy: p.creator,
        submittedBy: p.submitter,
        createdAt: p.createdAt.toISOString(),
      }))
    }

    const totalCount = allEntries.length
    const totalPaid = allEntries.reduce((sum, e) => sum + e.amount, 0)
    const payments = allEntries.slice(offset, offset + limit)

    // Group payments by account
    const accountMap = new Map<string, any>()

    allEntries.forEach((entry) => {
      const accId = entry.expenseAccount.id
      if (!accountMap.has(accId)) {
        accountMap.set(accId, {
          accountId: accId,
          accountName: entry.expenseAccount.accountName,
          accountNumber: entry.expenseAccount.accountNumber,
          totalPaid: 0,
          paymentCount: 0,
        })
      }
      const accountData = accountMap.get(accId)
      accountData.totalPaid += entry.amount
      accountData.paymentCount += 1
    })

    const accountsCount = accountMap.size
    const accountBreakdown = Array.from(accountMap.values())

    return NextResponse.json({
      success: true,
      data: {
        payee: {
          id: payeeInfo.id,
          type: payeeType,
          name:
            payeeInfo.name ||
            payeeInfo.fullName ||
            payeeInfo.displayName ||
            'Unknown',
          ...payeeInfo,
        },
        totalPaid,
        paymentCount: totalCount,
        accountsCount,
        accountBreakdown,
        payments,
        pagination: {
          total: totalCount,
          limit,
          offset,
          hasMore: offset + limit < totalCount,
        },
      },
    })
  } catch (error) {
    console.error('Error fetching payee payments:', error)
    return NextResponse.json(
      { error: 'Failed to fetch payee payments' },
      { status: 500 }
    )
  }
}
