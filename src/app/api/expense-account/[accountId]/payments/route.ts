import { syncPaymentVehicleCosts, toPaymentVehicleCost } from '@/lib/vehicles/payment-vehicle-cost'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  validatePaymentAmount,
  validateBatchPaymentTotal,
  updateExpenseAccountBalanceTx,
} from '@/lib/expense-account-utils'
import { validatePayee } from '@/lib/payee-utils'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { hasExpenseAccountPermission } from '@/lib/expense-account-utils'
import { canUserViewAccount, canUserWriteAccount, getUserGrantLevel } from '@/lib/expense-account-access'
import { v4 as uuidv4 } from 'uuid'
import { getServerUser } from '@/lib/get-server-user'
import { emitNotification } from '@/lib/notifications/notification-emitter'
import { shortAtRequest } from '@/lib/internal-loans'
import { createAuditLog } from '@/lib/audit'

/**
 * GET /api/expense-account/[accountId]/payments
 * Get list of expense account payments with pagination and filtering
 *
 * Query params:
 * - payeeType: Filter by payee type (USER | EMPLOYEE | PERSON | BUSINESS) (optional)
 * - payeeId: Filter by specific payee (optional)
 * - categoryId: Filter by expense category (optional)
 * - subcategoryId: Filter by expense subcategory (optional)
 * - status: Filter by status (DRAFT | SUBMITTED) (optional)
 * - startDate: Filter payments from this date (optional)
 * - endDate: Filter payments up to this date (optional)
 * - limit: Number of payments to return (default: 20)
 * - offset: Number of payments to skip (default: 0)
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const permissions = getEffectivePermissions(user)
    const { accountId } = await params

    if (!permissions.canAccessExpenseAccount && user.role !== 'admin') {
      if (!(await canUserViewAccount(user.id, accountId))) {
        return NextResponse.json(
          { error: 'You do not have permission to access this expense account' },
          { status: 403 }
        )
      }
    }

    // Check if expense account exists
    const account = await prisma.expenseAccounts.findUnique({
      where: { id: accountId },
      select: { id: true, accountName: true },
    })

    if (!account) {
      return NextResponse.json(
        { error: 'Expense account not found' },
        { status: 404 }
      )
    }

    // Get query params
    const { searchParams } = new URL(request.url)
    const payeeType = searchParams.get('payeeType')
    const payeeId = searchParams.get('payeeId')
    const categoryId = searchParams.get('categoryId')
    const subcategoryId = searchParams.get('subcategoryId')
    const status = searchParams.get('status')
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')
    const limit = parseInt(searchParams.get('limit') || '20')
    const offset = parseInt(searchParams.get('offset') || '0')
    const sortBy = searchParams.get('sortBy') === 'createdAt' ? 'createdAt' : 'paymentDate'

    // Restricted access: UserAccess canViewOwnOnly=true OR PERSONAL grant → own payments only
    const [accessRecord, grantLevel] = await Promise.all([
      prisma.expenseAccountUserAccess.findUnique({
        where: { accountId_userId: { accountId, userId: user.id } },
        select: { canViewOwnOnly: true, isActive: true },
      }),
      getUserGrantLevel(user.id, accountId),
    ])
    const isRestricted = !!(accessRecord?.isActive && accessRecord?.canViewOwnOnly) || grantLevel === 'PERSONAL'

    // Build where clause
    const where: any = {
      expenseAccountId: accountId,
      ...(isRestricted ? { createdBy: user.id } : {}),
    }

    if (payeeType) {
      where.payeeType = payeeType
    }

    if (payeeId) {
      // Filter by specific payee based on type
      if (payeeType === 'USER') where.payeeUserId = payeeId
      else if (payeeType === 'EMPLOYEE') where.payeeEmployeeId = payeeId
      else if (payeeType === 'PERSON') where.payeePersonId = payeeId
      else if (payeeType === 'BUSINESS') where.payeeBusinessId = payeeId
    }

    if (categoryId) {
      where.categoryId = categoryId
    }

    if (subcategoryId) {
      where.subcategoryId = subcategoryId
    }

    // Default to PAID (ledger view) — pass status=all to include all statuses,
    // or status=APPROVED to see approved-but-not-yet-paid payments
    if (status === 'all') {
      // no filter — return everything
    } else if (status) {
      where.status = status
    } else {
      where.status = 'PAID'
    }

    if (startDate || endDate) {
      where.paymentDate = {}
      if (startDate) {
        where.paymentDate.gte = new Date(startDate)
      }
      if (endDate) {
        const end = new Date(endDate)
        end.setDate(end.getDate() + 1)
        where.paymentDate.lt = end
      }
    }

    // Get payments with pagination
    const [payments, totalCount] = await Promise.all([
      prisma.expenseAccountPayments.findMany({
        where,
        include: {
          payeeUser: {
            select: { id: true, name: true, email: true },
          },
          payeeEmployee: {
            select: {
              id: true,
              employeeNumber: true,
              firstName: true,
              lastName: true,
              fullName: true,
              nationalId: true,
            },
          },
          payeePerson: {
            select: {
              id: true,
              fullName: true,
              nationalId: true,
              phone: true,
            },
          },
          payeeBusiness: {
            select: { id: true, name: true, type: true },
          },
          payeeSupplier: {
            select: { id: true, name: true, supplierNumber: true },
          },
          category: {
            select: { id: true, name: true, emoji: true, color: true },
          },
          subcategory: {
            select: { id: true, name: true, emoji: true },
          },
          creator: {
            select: { id: true, name: true, email: true },
          },
          submitter: {
            select: { id: true, name: true, email: true },
          },
        },
        orderBy: { [sortBy]: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.expenseAccountPayments.count({ where }),
    ])

    return NextResponse.json({
      success: true,
      data: {
        payments: payments.map((p) => ({
          id: p.id,
          expenseAccountId: p.expenseAccountId,
          payeeType: p.payeeType,
          payeeUser: p.payeeUser,
          payeeEmployee: p.payeeEmployee,
          payeePerson: p.payeePerson,
          payeeBusiness: p.payeeBusiness,
          payeeSupplier: (p as any).payeeSupplier,
          category: p.category,
          subcategory: p.subcategory,
          amount: Number(p.amount),
          paymentDate: p.paymentDate.toISOString(),
          notes: p.notes,
          receiptNumber: p.receiptNumber,
          receiptServiceProvider: p.receiptServiceProvider,
          receiptReason: p.receiptReason,
          isFullPayment: p.isFullPayment,
          batchId: p.batchId,
          paymentType: p.paymentType,
          status: p.status,
          paymentChannel: (p as any).paymentChannel ?? 'CASH',
          priority: (p as any).priority ?? 'NORMAL',
          projectId: p.projectId ?? null,
          createdBy: p.creator,
          submittedBy: p.submitter,
          submittedAt: p.submittedAt?.toISOString(),
          createdAt: p.createdAt.toISOString(),
          updatedAt: p.updatedAt.toISOString(),
        })),
        pagination: {
          total: totalCount,
          limit,
          offset,
          hasMore: offset + limit < totalCount,
        },
      },
    })
  } catch (error) {
    console.error('Error fetching expense account payments:', error)
    return NextResponse.json(
      { error: 'Failed to fetch expense account payments' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/expense-account/[accountId]/payments
 * Create new expense account payment(s) - supports both single and batch
 *
 * Body (Single Payment):
 * - payeeType: "USER" | "EMPLOYEE" | "PERSON" | "BUSINESS" (required)
 * - payeeUserId: string (required if payeeType=USER)
 * - payeeEmployeeId: string (required if payeeType=EMPLOYEE)
 * - payeePersonId: string (required if payeeType=PERSON)
 * - payeeBusinessId: string (required if payeeType=BUSINESS)
 * - categoryId: string (required)
 * - subcategoryId: string (optional)
 * - amount: number (required)
 * - paymentDate: string ISO date (optional, default: now)
 * - notes: string (optional)
 * - receiptNumber: string (optional)
 * - receiptServiceProvider: string (optional)
 * - receiptReason: string (optional)
 * - isFullPayment: boolean (optional, default: true)
 * - status: "DRAFT" | "SUBMITTED" (optional, default: "SUBMITTED")
 *
 * Body (Batch Payment):
 * - payments: array of payment objects (required)
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ accountId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const permissions = getEffectivePermissions(user)
    const { accountId } = await params

    if (!permissions.canMakeExpensePayments && user.role !== 'admin') {
      const accountFull = await prisma.expenseAccounts.findUnique({ where: { id: accountId } })
      const hasWrite = await canUserWriteAccount(user.id, accountId)
      const hasOrphaned = accountFull && hasExpenseAccountPermission(user, accountFull, 'canMakeExpensePayments')
      if (!hasWrite && !hasOrphaned) {
        return NextResponse.json(
          { error: 'You do not have permission to make expense payments' },
          { status: 403 }
        )
      }
    }

    // Check if expense account exists and is active
    const account = await prisma.expenseAccounts.findUnique({
      where: { id: accountId },
      select: { id: true, accountName: true, isActive: true, balance: true, businessId: true, accountType: true },
    })

    if (!account) {
      return NextResponse.json(
        { error: 'Expense account not found' },
        { status: 404 }
      )
    }

    if (!account.isActive) {
      return NextResponse.json(
        { error: 'Cannot make payments from inactive expense account' },
        { status: 400 }
      )
    }

    // Parse request body
    const body = await request.json()

    // Duplicate rent payment guard: if this is a RENT account and it's a single
    // (non-batch) payment, check for an existing payment in the current calendar month.
    if (!Array.isArray(body.payments) && account.accountType === 'RENT') {
      const rentConfig = account.businessId
        ? await prisma.businessRentConfig.findFirst({
            where: { businessId: account.businessId, isActive: true },
            select: { id: true },
          })
        : null
      if (rentConfig) {
        const now = new Date()
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999)
        const existingPayment = await prisma.expenseAccountPayments.findFirst({
          where: {
            expenseAccountId: accountId,
            paymentDate: { gte: monthStart, lte: monthEnd },
            status: { notIn: ['CANCELLED', 'REJECTED'] },
          },
          select: { id: true, paymentDate: true, amount: true },
        })
        if (existingPayment) {
          return NextResponse.json(
            {
              error: `A rent payment of ${existingPayment.amount} was already recorded this month (${existingPayment.paymentDate.toLocaleDateString('en-GB')}). To record another payment, use the full expense account page.`,
              isDuplicateRentPayment: true,
              existingPayment,
            },
            { status: 400 }
          )
        }

        // Full-amount enforcement: rent payments must always be for the full configured monthly rent
        const rentConfigFull = account.businessId
          ? await prisma.businessRentConfig.findFirst({
              where: { businessId: account.businessId, isActive: true },
              select: { monthlyRentAmount: true },
            })
          : null
        const monthlyRent = Number(rentConfigFull?.monthlyRentAmount ?? 0)
        const requestedAmount = Number(body.amount)
        if (monthlyRent <= 0) {
          return NextResponse.json(
            { error: 'Rent configuration not found or monthly rent amount is not set.' },
            { status: 400 }
          )
        }
        if (Math.abs(requestedAmount - monthlyRent) > 0.01) {
          return NextResponse.json(
            {
              error: `Rent payments must be for the full configured monthly rent ($${monthlyRent.toFixed(2)}). Partial rent payments are not allowed.`,
              requiredAmount: monthlyRent,
            },
            { status: 400 }
          )
        }
      }
    }

    // Determine default status before validation loop so balance checks can use it.
    // Personal/home accounts (no businessId, or accountType=PERSONAL) bypass the approval queue:
    // payments are submitted and debited immediately as long as there are sufficient funds.
    // For business-linked accounts the normal flow applies: admins go directly to SUBMITTED,
    // everyone else goes to QUEUED for EOD batch approval.
    //
    // requestCashierApproval=true (personal accounts, single payment only): status=REQUEST,
    // balance is NOT debited at creation — cashier approves/rejects via Pending Actions.
    const isPersonalAccount = !account.businessId || account.accountType === 'PERSONAL'

    // Check if batch payment or single payment
    // The frontend always wraps even single payments in an array ({ payments: [payment] }),
    // so a true multi-payment batch is an array with more than 1 item.
    const isBatch = Array.isArray(body.payments)
    const isMultiPaymentBatch = isBatch && body.payments.length > 1

    // REQUEST flow: personal accounts, single payment only (not a true multi-payment batch)
    const isRequestFlow = !isMultiPaymentBatch && isPersonalAccount && body.requestCashierApproval === true
    // MBM-403: expenses entered from the paper book always go through approval on a
    // business account (admins too), so the approver can say where the money came from
    const isPaperEntry = body.paperEntry === true && !isPersonalAccount
    const defaultPaymentStatus = isRequestFlow ? 'REQUEST' : isPaperEntry ? 'QUEUED' : (isPersonalAccount || user.role === 'admin') ? 'SUBMITTED' : 'QUEUED'
    // Skip balance debit for QUEUED (EOD) and REQUEST (cashier-assisted) flows
    const isQueuedFlow = defaultPaymentStatus === 'QUEUED' || isRequestFlow
    const paymentsToCreate = isBatch ? body.payments : [body]

    // Generate unique batchId only for true multi-payment batches
    const batchId = isMultiPaymentBatch ? uuidv4() : null

    // Validate all payments
    for (let i = 0; i < paymentsToCreate.length; i++) {
      const payment = paymentsToCreate[i]
      const paymentIndex = i + 1

      // Validate required fields
      // Payee is optional for cashier-approval (REQUEST) flow — the requester adds it when marking as paid
      if (!isRequestFlow && !payment.payeeType) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Payee type is required`, index: i },
          { status: 400 }
        )
      }

      // NONE payee type is not allowed — every payment must have a known payee
      // Exception: classified payments (RENT, LOAN_REPAYMENT, TRANSFER_RETURN) may omit a payee
      // Exception: REQUEST flow (cashier approval) — payee will be added when marking as paid
      const isClassifiedForPayee = payment.paymentType === 'RENT_PAYMENT' || payment.paymentType === 'LOAN_REPAYMENT' || payment.paymentType === 'TRANSFER_RETURN'
      if (!isRequestFlow && payment.payeeType === 'NONE' && !isClassifiedForPayee) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: A payee is required — please select a supplier, employee, person, or user`, index: i },
          { status: 400 }
        )
      }

      // Validate payee ID based on type (skip for REQUEST flow — payee added at mark-paid time)
      if (!isRequestFlow && payment.payeeType === 'USER' && !payment.payeeUserId) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: User ID is required for USER payee`, index: i },
          { status: 400 }
        )
      }
      if (!isRequestFlow && payment.payeeType === 'EMPLOYEE' && !payment.payeeEmployeeId) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Employee ID is required for EMPLOYEE payee`, index: i },
          { status: 400 }
        )
      }
      if (!isRequestFlow && payment.payeeType === 'PERSON' && !payment.payeePersonId) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Person ID is required for PERSON payee`, index: i },
          { status: 400 }
        )
      }
      if (!isRequestFlow && payment.payeeType === 'BUSINESS' && !payment.payeeBusinessId) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Business ID is required for BUSINESS payee`, index: i },
          { status: 400 }
        )
      }
      if (!isRequestFlow && payment.payeeType === 'SUPPLIER' && !payment.payeeSupplierId) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Supplier ID is required for SUPPLIER payee`, index: i },
          { status: 400 }
        )
      }

      const isClassifiedPayment = payment.paymentType === 'LOAN_REPAYMENT' || payment.paymentType === 'TRANSFER_RETURN' || payment.paymentType === 'RENT_PAYMENT'
      if (!payment.categoryId && !isClassifiedPayment) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Category ID is required`, index: i },
          { status: 400 }
        )
      }

      if (payment.amount === undefined || payment.amount === null) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Amount is required`, index: i },
          { status: 400 }
        )
      }

      // Validate amount format.
      // Balance check is skipped for QUEUED payments — funds are only checked at EOD batch approval.
      const amountValidation = isQueuedFlow
        ? validatePaymentAmount(Number(payment.amount), Number.MAX_SAFE_INTEGER) // skip balance check
        : validatePaymentAmount(Number(payment.amount), Number(account.balance))
      if (!amountValidation.valid) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: ${amountValidation.error}`, index: i },
          { status: 400 }
        )
      }

      // Validate payment date
      const now = new Date()
      const serverToday = now.toISOString().split('T')[0] // YYYY-MM-DD (server UTC date)
      const payDateStr = payment.paymentDate
        ? new Date(payment.paymentDate).toISOString().split('T')[0]
        : serverToday
      const payDate = payment.paymentDate ? new Date(payment.paymentDate) : now
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)

      // Anyone with canMakeExpensePayments can backdate up to 30 days.
      // Dates older than 30 days require canEnterHistoricalData (sibling/archival entry).
      const isDeepHistoricalDate = payDate < thirtyDaysAgo

      if (isDeepHistoricalDate && !permissions.canEnterHistoricalData) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: You do not have permission to enter expense data older than 30 days`, index: i },
          { status: 403 }
        )
      }

      // Payment date cannot be in the future (compare date strings to avoid millisecond clock-skew)
      if (payDateStr > serverToday) {
        return NextResponse.json(
          { error: `Payment ${paymentIndex}: Payment date cannot be in the future`, index: i },
          { status: 400 }
        )
      }

      // Validate payee exists and is active (skip for NONE payee type)
      const payeeId =
        payment.payeeUserId ||
        payment.payeeEmployeeId ||
        payment.payeePersonId ||
        payment.payeeBusinessId ||
        payment.payeeSupplierId

      if (payment.payeeType !== 'NONE') {
        const payeeValidation = await validatePayee(payment.payeeType, payeeId)
        if (!payeeValidation.valid) {
          return NextResponse.json(
            {
              error: `Payment ${paymentIndex}: ${payeeValidation.error}`,
              index: i,
            },
            { status: 400 }
          )
        }
      }

      // Validate payment amount for individuals without national ID
      if (payment.payeeType === 'PERSON') {
        const person = await prisma.persons.findUnique({
          where: { id: payeeId },
          select: { nationalId: true, fullName: true },
        })

        console.log('[PaymentAPI] Validating person payment:', {
          payeeId,
          personFound: !!person,
          personNationalId: person?.nationalId,
          amount: payment.amount
        })

        if (person && !person.nationalId) {
          // Get settings to check max payment without ID
          // Fetch from settings API (should ideally be cached)
          let maxPaymentWithoutId = 100 // Default fallback
          try {
            const settings = await prisma.systemSettings.findFirst({ select: { maxPaymentWithoutId: true } })
            if (settings?.maxPaymentWithoutId) {
              maxPaymentWithoutId = Number(settings.maxPaymentWithoutId)
            }
          } catch (error) {
            console.error('[PaymentAPI] Failed to fetch settings, using default:', error)
          }

          console.log('[PaymentAPI] Person has no national ID - checking limit:', {
            maxPaymentWithoutId,
            amount: Number(payment.amount),
            willBlock: Number(payment.amount) >= maxPaymentWithoutId
          })

          if (Number(payment.amount) >= maxPaymentWithoutId) {
            console.log('[PaymentAPI] BLOCKING payment - exceeds limit')
            return NextResponse.json(
              {
                error: `Payment ${paymentIndex}: Cannot pay $${maxPaymentWithoutId.toFixed(2)} or more to ${person.fullName} without a national ID. Maximum allowed: $${(maxPaymentWithoutId - 0.01).toFixed(2)}. Please add their national ID or reduce the amount.`,
                index: i,
              },
              { status: 400 }
            )
          }
        }
      }

      // Validate category exists (skip for classified payment types)
      let category = null
      if (payment.categoryId) {
        category = await prisma.expenseCategories.findUnique({
          where: { id: payment.categoryId },
        })
        if (!category) {
          return NextResponse.json(
            { error: `Payment ${paymentIndex}: Expense category not found`, index: i },
            { status: 404 }
          )
        }
      }

      // Validate subcategory if category requires it
      if (category?.requiresSubcategory && !payment.subcategoryId) {
        return NextResponse.json(
          {
            error: `Payment ${paymentIndex}: This category requires a subcategory`,
            index: i,
          },
          { status: 400 }
        )
      }

      // Validate subcategory exists if provided
      if (payment.subcategoryId) {
        const subcategory = await prisma.expenseSubcategories.findUnique({
          where: { id: payment.subcategoryId },
        })
        if (!subcategory) {
          return NextResponse.json(
            {
              error: `Payment ${paymentIndex}: Expense subcategory not found`,
              index: i,
            },
            { status: 404 }
          )
        }
        // Validate subcategory belongs to category
        if (subcategory.categoryId !== payment.categoryId) {
          return NextResponse.json(
            {
              error: `Payment ${paymentIndex}: Subcategory does not belong to the selected category`,
              index: i,
            },
            { status: 400 }
          )
        }
      }

      // Validate sub-subcategory exists if provided
      if (payment.subSubcategoryId) {
        const subSubcategory = await prisma.expenseSubSubcategories.findUnique({
          where: { id: payment.subSubcategoryId },
        })
        if (!subSubcategory) {
          return NextResponse.json(
            {
              error: `Payment ${paymentIndex}: Expense sub-subcategory not found`,
              index: i,
            },
            { status: 404 }
          )
        }
        // Validate sub-subcategory belongs to subcategory
        if (subSubcategory.subcategoryId !== payment.subcategoryId) {
          return NextResponse.json(
            {
              error: `Payment ${paymentIndex}: Sub-subcategory does not belong to the selected subcategory`,
              index: i,
            },
            { status: 400 }
          )
        }
      }

      // Validate vehicle expense metadata if provided (optional — for vehicle expense queue items)
      if (payment.vehicleExpense) {
        const { vehicleId, expenseType } = payment.vehicleExpense
        if (!vehicleId) {
          return NextResponse.json(
            { error: `Payment ${paymentIndex}: vehicleExpense.vehicleId is required`, index: i },
            { status: 400 }
          )
        }
        if (!expenseType) {
          return NextResponse.json(
            { error: `Payment ${paymentIndex}: vehicleExpense.expenseType is required`, index: i },
            { status: 400 }
          )
        }

        // Normalise legacy values that may still be in client-side queues
        const expenseTypeNormMap: Record<string, string> = {
          REPAIR: 'MAINTENANCE',
          REPAIRS: 'MAINTENANCE',
          REGISTRATION: 'LICENSING', // MBM-347
          TOLLS: 'TOLL',
        }
        if (expenseTypeNormMap[expenseType]) {
          payment.vehicleExpense.expenseType = expenseTypeNormMap[expenseType]
        }

        const validExpenseTypes = ['FUEL', 'TOLL', 'PARKING', 'MAINTENANCE', 'INSURANCE', 'OTHER', 'FOOD', 'TIRE', 'OIL', 'LICENSING']
        if (!validExpenseTypes.includes(payment.vehicleExpense.expenseType)) {
          return NextResponse.json(
            { error: `Payment ${paymentIndex}: Invalid vehicleExpense.expenseType "${payment.vehicleExpense.expenseType}". Valid values: ${validExpenseTypes.join(', ')}`, index: i },
            { status: 400 }
          )
        }

        const vehicle = await prisma.vehicles.findUnique({
          where: { id: vehicleId },
          select: { id: true, isActive: true },
        })
        if (!vehicle) {
          return NextResponse.json(
            { error: `Payment ${paymentIndex}: Vehicle not found`, index: i },
            { status: 404 }
          )
        }
        if (!vehicle.isActive) {
          return NextResponse.json(
            { error: `Payment ${paymentIndex}: Vehicle is not active`, index: i },
            { status: 400 }
          )
        }
      }
    }

    // Calculate total payment amount.
    // For QUEUED flow: totalAmount is used only for reference — no balance check at creation.
    // For SUBMITTED flow (admin only): balance is checked before proceeding.
    const totalAmount = paymentsToCreate.reduce((sum, p) => sum + Number(p.amount), 0)

    // Balance check only applies for SUBMITTED payments (admin bypass flow)
    if (totalAmount > 0 && !isQueuedFlow) {
      const batchValidation = await validateBatchPaymentTotal(accountId, totalAmount)
      if (!batchValidation.valid) {
        return NextResponse.json(
          {
            error: batchValidation.error,
            required: totalAmount,
            available: batchValidation.availableBalance,
          },
          { status: 400 }
        )
      }
    }

    // MBM-403: record whether funds were short when the request was submitted (never blocks)
    const shortByIndex: (number | null)[] = []
    if (defaultPaymentStatus === 'QUEUED' && account.businessId) {
      for (const p of paymentsToCreate) {
        shortByIndex.push(await shortAtRequest(accountId, account.businessId, Number(p.amount), p.paymentChannel))
      }
    }

    // Create payments in transaction
    const result = await prisma.$transaction(async (tx) => {
      const createdPayments = []

      // Authoritative balance check INSIDE the transaction using SUM calculation.
      // Skipped for QUEUED payments — balance is checked at EOD batch approval time instead.
      if (totalAmount > 0 && !isQueuedFlow) {
        const depositsAgg = await tx.expenseAccountDeposits.aggregate({
          where: { expenseAccountId: accountId },
          _sum: { amount: true },
        })
        const paymentsAgg = await tx.expenseAccountPayments.aggregate({
          where: { expenseAccountId: accountId, status: { in: ['PAID', 'SUBMITTED', 'APPROVED'] } },
          _sum: { amount: true },
        })
        const trueBalance = Number(depositsAgg._sum.amount || 0) - Number(paymentsAgg._sum.amount || 0)
        if (totalAmount > trueBalance) {
          throw new Error(
            `Insufficient balance. Available: $${trueBalance.toFixed(2)}, Required: $${totalAmount.toFixed(2)}`
          )
        }
      }

      for (const payment of paymentsToCreate) {
        // Always use server-determined status — ignore any status sent from the client
        const paymentStatus = defaultPaymentStatus
        const paymentDate = payment.paymentDate ? new Date(payment.paymentDate) : new Date()

        // Create payment
        const newPayment = await tx.expenseAccountPayments.create({
          data: {
            expenseAccountId: accountId,
            payeeType: payment.payeeType,
            payeeUserId: payment.payeeUserId || null,
            payeeEmployeeId: payment.payeeEmployeeId || null,
            payeePersonId: payment.payeePersonId || null,
            payeeBusinessId: payment.payeeBusinessId || null,
            payeeSupplierId: payment.payeeSupplierId || null,
            categoryId: payment.categoryId || null,
            subcategoryId: payment.subcategoryId || null,
            amount: Number(payment.amount),
            paymentDate,
            notes: payment.notes?.trim() || null,
            receiptNumber: payment.receiptNumber?.trim() || null,
            receiptServiceProvider: payment.receiptServiceProvider?.trim() || null,
            receiptReason: payment.receiptReason?.trim() || null,
            isFullPayment: payment.isFullPayment !== undefined ? payment.isFullPayment : true,
            batchId,
            status: paymentStatus,
            paymentType: payment.paymentType || 'REGULAR',
            loanId: payment.loanId || null,
            interestAmount: payment.interestAmount != null ? Number(payment.interestAmount) : null,
            transferLedgerId: payment.transferLedgerId || null,
            paymentChannel: payment.paymentChannel === 'ECOCASH' ? 'ECOCASH' : 'CASH',
            priority: payment.priority === 'URGENT' ? 'URGENT' : 'NORMAL',
            createdBy: user.id,
            submittedBy: paymentStatus === 'SUBMITTED' ? user.id : null,
            submittedAt: paymentStatus === 'SUBMITTED' ? new Date() : null,
            projectId: payment.projectId || null,
            lineItems: (payment.lineItems && Array.isArray(payment.lineItems) && payment.lineItems.length > 0)
              ? payment.lineItems
              : undefined,
            // MBM-347: the vehicle cost waits on the payment until it is approved
            vehicleCost: (toPaymentVehicleCost(payment.vehicleExpense) as any) ?? undefined,
            shortAtRequest: shortByIndex[paymentsToCreate.indexOf(payment)] ?? null,
            // MBM-403: entered later than its date (from the paper book); createdAt/createdBy keep when and who
            isBackdated: isPaperEntry || paymentDate.toISOString().split('T')[0] < new Date().toISOString().split('T')[0],
          },
          include: {
            payeeUser: {
              select: { id: true, name: true, email: true },
            },
            payeeEmployee: {
              select: {
                id: true,
                employeeNumber: true,
                fullName: true,
              },
            },
            payeePerson: {
              select: {
                id: true,
                fullName: true,
                nationalId: true,
              },
            },
            payeeBusiness: {
              select: { id: true, name: true, type: true },
            },
            payeeSupplier: {
              select: { id: true, name: true, supplierNumber: true },
            },
            category: {
              select: { id: true, name: true, emoji: true },
            },
            subcategory: {
              select: { id: true, name: true, emoji: true },
            },
          },
        })

        // If LOAN_REPAYMENT, update loan remaining balance.
        // Interest is a charge that increases the balance (not an extra payment).
        // new balance = (remaining + interest charged) - payment
        // Only `amount` (the payment) is deducted from the expense account.
        if (payment.paymentType === 'LOAN_REPAYMENT' && payment.loanId) {
          const loan = await tx.expenseAccountLoans.findUnique({ where: { id: payment.loanId } })
          if (loan) {
            const interestAmt = Number(payment.interestAmount || 0)
            const newBalance = Math.max(0, Number(loan.remainingBalance) + interestAmt - Number(payment.amount))
            await tx.expenseAccountLoans.update({
              where: { id: payment.loanId },
              data: {
                remainingBalance: newBalance,
                status: newBalance <= 0 ? 'PAID_OFF' : 'ACTIVE',
              },
            })
          }
        }

        // If TRANSFER_RETURN, update ledger outstanding amount and credit originating business
        if (payment.paymentType === 'TRANSFER_RETURN' && payment.transferLedgerId) {
          const ledger = await tx.businessTransferLedger.findUnique({ where: { id: payment.transferLedgerId } })
          if (ledger) {
            // Auto-transfer returns must be paid in full — no partial returns allowed
            if (ledger.isAutoTransfer && Number(payment.amount) < Number(ledger.outstandingAmount) - 0.001) {
              throw new Error(
                `Auto-transfer returns must be paid in full. Outstanding: $${Number(ledger.outstandingAmount).toFixed(2)}, Submitted: $${Number(payment.amount).toFixed(2)}`
              )
            }
            const newOutstanding = Math.max(0, Number(ledger.outstandingAmount) - Number(payment.amount))
            await tx.businessTransferLedger.update({
              where: { id: payment.transferLedgerId },
              data: {
                outstandingAmount: newOutstanding,
                status: newOutstanding <= 0 ? 'RETURNED' : 'PARTIALLY_RETURNED',
              },
            })

            // Credit the originating business's business account
            const fromBizAccount = await tx.businessAccounts.findUnique({ where: { businessId: ledger.fromBusinessId } })
            if (fromBizAccount) {
              const creditedBalance = Number(fromBizAccount.balance) + Number(payment.amount)
              await tx.businessAccounts.update({
                where: { businessId: ledger.fromBusinessId },
                data: { balance: creditedBalance },
              })
              await tx.businessTransactions.create({
                data: {
                  businessId: ledger.fromBusinessId,
                  type: 'CREDIT',
                  amount: Number(payment.amount),
                  description: `Transfer return from expense account`,
                  balanceAfter: creditedBalance,
                  createdBy: user.id,
                  referenceType: 'EXPENSE_TRANSFER_RETURN',
                },
              })
            }
          }
        }

        // MBM-271: opt-in "This is an advance — receipts required" flag.
        // Starts the same submit/review/approve receipt tracking combo pay gets
        // automatically, for a one-off advance outside the combo-pay flow.
        if (payment.isAdvance) {
          await tx.expensePaymentReceiptReviews.create({
            data: { expensePaymentId: newPayment.id, expectedAmount: Number(payment.amount) },
          })
        }

        createdPayments.push(newPayment)

        // MBM-347: a vehicle cost reaches Vehicle Management only once approved —
        // at once when the payment is already SUBMITTED (personal account /
        // admin), otherwise when the queued request is approved
        if (payment.vehicleExpense) await syncPaymentVehicleCosts(tx, [newPayment.id])
      }

      // Update expense account balance using the authoritative utility
      // which counts both PAID and SUBMITTED payments as spent.
      await updateExpenseAccountBalanceTx(tx, accountId)

      return { payments: createdPayments }
    })

    // MBM-403: audit requests submitted while funds were short
    for (let i = 0; i < result.payments.length; i++) {
      const short = shortByIndex[i]
      if (short == null) continue
      const p: any = result.payments[i]
      await createAuditLog({
        userId: user.id,
        action: 'EXPENSE_REQUEST_FUNDS_SHORT',
        entityType: 'ExpenseAccountPayment',
        entityId: p.id,
        businessId: account.businessId ?? undefined,
        newValues: { expenseAccountId: accountId, amount: Number(p.amount), shortAtRequest: short, paymentChannel: p.paymentChannel },
      }).catch(e => console.error('MBM-403 audit (request short):', e))
    }

    // MBM-271: initial reminder for any opt-in advance payments just created
    try {
      for (let i = 0; i < paymentsToCreate.length; i++) {
        const p = paymentsToCreate[i] as any
        if (!p.isAdvance) continue
        const created = result.payments[i]
        const requesterId = p.payeeUserId || user.id
        await emitNotification({
          userIds: [requesterId],
          type: 'RECEIPT_REMINDER',
          title: 'Add receipts for this advance',
          message: `You received $${Number(p.amount).toFixed(2)} — add receipts to account for it.`,
          linkUrl: `/expense-accounts/${accountId}`,
          metadata: { paymentId: created.id, accountId },
        })
      }
    } catch (notifErr) {
      console.error('Advance receipt reminder error (non-blocking):', notifErr)
    }

    // Notify reviewers + submitter of new payment request
    // LOAN_REPAYMENT payments are record-keeping only — no cashier action needed, skip notifications
    const isAllLoanRepayment = paymentsToCreate.every((p: any) => p.paymentType === 'LOAN_REPAYMENT' || p.paymentType === 'LOAN_EXPENSE')
    try {
      if (isAllLoanRepayment) throw new Error('skip') // jump to catch (non-critical)
      const hasUrgent = paymentsToCreate.some((p: any) => p.priority === 'URGENT')
      const channels = [...new Set(paymentsToCreate.map((p: any) => p.paymentChannel === 'ECOCASH' ? '📱 EcoCash' : '💵 Cash'))]
      const channelStr = channels.join(' & ')
      const urgentPrefix = hasUrgent ? '🚨 URGENT — ' : ''
      let detailStr: string
      if (!isBatch) {
        const p = paymentsToCreate[0] as any
        const payee = p.payeeName && p.payeeName !== 'No specific payee' ? p.payeeName : null
        const cat = p.categoryName || null
        const note = p.notes?.trim() || null
        const parts = [payee, cat, note].filter(Boolean)
        detailStr = `$${totalAmount.toFixed(2)}${parts.length ? ` — ${parts.join(' · ')}` : ''} [${channelStr}]`
      } else {
        const names = paymentsToCreate
          .map((p: any) => p.payeeName && p.payeeName !== 'No specific payee' ? `${p.payeeName} ($${Number(p.amount).toFixed(2)})` : `$${Number(p.amount).toFixed(2)}`)
        const preview = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} +${names.length - 3} more`
        detailStr = `$${totalAmount.toFixed(2)} total · ${preview} [${channelStr}]`
      }
      const reviewers = await prisma.users.findMany({
        where: { isActive: true, OR: [{ role: 'admin' }, { permissions: { path: ['canSubmitPaymentBatch'], equals: true } }] },
        select: { id: true },
      })
      const reviewerIds = reviewers.map(r => r.id).filter(id => id !== user.id)
      // Business accounts: notify all eligible reviewers (go through EOD approval queue).
      // Personal REQUEST payments: notify only reviewers who have an explicit grant on this account.
      // Regular personal payments are auto-submitted — no reviewer action needed.
      if (!isPersonalAccount && reviewerIds.length > 0) {
        await emitNotification({
          userIds: reviewerIds,
          type: 'PAYMENT_SUBMITTED',
          title: hasUrgent ? '🚨 Urgent Payment Request' : 'New Payment Request',
          message: `${urgentPrefix}${user.name} → ${account.accountName}: ${detailStr}`,
          linkUrl: isBatch
            ? `/expense-accounts/${accountId}`
            : `/expense-accounts/${accountId}/payments/${result.payments[0].id}`,
        })
      } else if (isRequestFlow) {
        // Notify ALL users with a grant on this personal account (cashier-assisted flow).
        // Do NOT filter by canSubmitPaymentBatch — cashiers are defined purely by account grants.
        const accountGrants = await prisma.expenseAccountGrants.findMany({
          where: { expenseAccountId: accountId, userId: { not: user.id } },
          select: { userId: true },
        })
        const grantedUserIds = accountGrants.map((g: { userId: string }) => g.userId)
        if (grantedUserIds.length > 0) {
          await emitNotification({
            userIds: grantedUserIds,
            type: 'PAYMENT_SUBMITTED',
            title: '💰 Payment Approval Request',
            message: `${user.name} requests cashier approval — ${account.accountName}: ${detailStr}`,
            linkUrl: `/admin/pending-actions`,
          })
        }
      }
      // Notify the submitter — wording differs between immediate, queued, and cashier-request
      await emitNotification({
        userIds: [user.id],
        type: 'PAYMENT_SUBMITTED',
        title: isRequestFlow
          ? 'Payment Request Submitted'
          : isPersonalAccount
          ? (hasUrgent ? '🚨 Payment Processed' : 'Payment Processed')
          : (hasUrgent ? '🚨 Urgent Payment Queued' : 'Payment Queued'),
        message: isRequestFlow
          ? `Your payment request is awaiting cashier approval — ${detailStr}`
          : isPersonalAccount
          ? `Payment processed — ${detailStr}`
          : `Your payment was queued — ${detailStr}`,
        linkUrl: '/expense-accounts/my-payments',
      })
    } catch { /* non-critical */ }

    return NextResponse.json(
      {
        success: true,
        message: isBatch
          ? `${result.payments.length} payments created successfully`
          : 'Payment created successfully',
        data: {
          payments: result.payments.map((p) => ({
            id: p.id,
            expenseAccountId: p.expenseAccountId,
            payeeType: p.payeeType,
            payeeUser: p.payeeUser,
            payeeEmployee: p.payeeEmployee,
            payeePerson: p.payeePerson,
            payeeBusiness: p.payeeBusiness,
            category: p.category,
            subcategory: p.subcategory,
            amount: Number(p.amount),
            paymentDate: p.paymentDate.toISOString(),
            notes: p.notes,
            receiptNumber: p.receiptNumber,
            status: p.status,
            batchId: p.batchId,
            createdAt: p.createdAt.toISOString(),
          })),
          expenseAccountBalance: null,
          totalAmount,
          batchId,
        },
      },
      { status: 201 }
    )
  } catch (error) {
    console.error('Error creating expense account payment(s):', error)
    const msg = error instanceof Error ? error.message : ''
    const isTechnical = msg.includes('prisma') || msg.includes('Invalid `') || msg.includes('database') || msg.length > 200
    return NextResponse.json(
      { error: isTechnical ? 'Failed to save payment. Please try again.' : (msg || 'Failed to create payment') },
      { status: 500 }
    )
  }
}
