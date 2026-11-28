import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { formatPayeeDisplayName } from '@/types/payee'
import { getServerUser } from '@/lib/get-server-user'
import { getUserGrantLevel } from '@/lib/expense-account-access'
import { periodGroupOf, safeTimeZone } from '@/lib/receipts/receipt-groups'
import { requestsForLoanNumbers, loanNumberInNotes } from '@/lib/expense-account/loan-request-link'

// MBM-361: Group by on the history
const TXN_GROUP_BYS = ['request', 'day', 'week', 'month', 'category', 'payee'] as const
type TxnGroupBy = typeof TXN_GROUP_BYS[number]
const SOURCE_LABEL: Record<string, string> = {
  CASH: 'Cash', BANK_TRANSFER: 'Bank transfer', BUSINESS_TRANSFER: 'Business transfer', BUSINESS: 'From business',
  LOAN_RECEIVED: 'Loan received', LOAN_REPAYMENT: 'Loan repayment', PAYROLL_FUNDING: 'Payroll funding',
  TRANSFER_RETURN: 'Transfer return', WIFI_TOKEN_SALE: 'WiFi portal sale', R710_TOKEN_SALE: 'R710 WiFi sale',
  PETTY_CASH: 'Petty cash', ACCOUNT_TRANSFER: 'Account transfer', COMBO_SETTLE: 'Combo settlement', PAYMENT_ADJUSTMENT: 'Payment adjustment',
}
const titleCase = (v: string) => v.replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase())

/** A transaction's group: key + label, and the request / loan it belongs to */
function txnGroupOf(t: any, by: TxnGroupBy, tz: string): { key: string; label: string; sort: string } {
  const isDeposit = t.type === 'DEPOSIT'
  if (by === 'day' || by === 'week' || by === 'month') {
    const g = periodGroupOf(new Date(t.date), by, tz)
    return { ...g, sort: g.key }
  }
  if (by === 'request') {
    const lr = t.loanRequest
    if (lr) return { key: `req:${lr.id}`, label: lr.title, sort: '' }
    if (!isDeposit && t.comboRequestId) return { key: `req:${t.comboRequestId}`, label: t.comboRequestTitle || 'Combo request', sort: '' }
    if (!isDeposit && t.pettyCashRequestId) return { key: `pc:${t.pettyCashRequestId}`, label: `Petty cash: ${t.pettyCashPurpose || 'request'}`, sort: '' }
    return isDeposit ? { key: 'other-in', label: 'Other deposits', sort: '' } : { key: 'other-out', label: 'Other payments', sort: '' }
  }
  if (by === 'category') {
    if (isDeposit) {
      const label = t.incomeCategory?.name || SOURCE_LABEL[t.sourceType] || (t.sourceType ? titleCase(t.sourceType) : 'Deposits')
      return { key: `in:${t.incomeCategory?.id || t.sourceType || '-'}`, label: `Money in: ${label}`, sort: '' }
    }
    const c = t.category
    return c ? { key: `c:${c.id}`, label: `${c.emoji ? c.emoji + ' ' : ''}${c.name}`, sort: '' } : { key: 'c:-', label: 'No category', sort: '' }
  }
  // payee
  if (isDeposit) return { key: 'in', label: 'Money in (deposits)', sort: '' }
  const name = t.payeeUser?.name || t.payeeEmployee?.fullName || t.payeePerson?.fullName || t.payeeBusiness?.name || t.payeeSupplier?.name || ''
  return name ? { key: `p:${name.toLowerCase()}`, label: name, sort: '' } : { key: 'p:-', label: 'No payee', sort: '' }
}

/**
 * GET /api/expense-account/[accountId]/transactions
 * Get combined transaction history (deposits + payments) in chronological order
 *
 * Query params:
 * - startDate: Filter from this date (optional)
 * - endDate: Filter up to this date (optional)
 * - transactionType: Filter by type (DEPOSIT | PAYMENT) (optional)
 * - limit: Number of transactions to return (default: 50)
 * - offset: Number of transactions to skip (default: 0)
 * - sortOrder: Sort order (asc | desc) (default: desc)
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

    // Get user permissions (pass full user object, not just ID)
    const permissions = getEffectivePermissions(user)
    if (!permissions.canAccessExpenseAccount) {
      return NextResponse.json(
        { error: 'You do not have permission to access expense accounts' },
        { status: 403 }
      )
    }

    const { accountId } = await params

    // Determine if this user has PERSONAL-only access (own transactions, no balance)
    const isAdmin = user.role === 'admin'
    const grantLevel = isAdmin ? null : await getUserGrantLevel(user.id, accountId)
    const isPersonalOnly = grantLevel === 'PERSONAL'

    // For PERSONAL users: include deposits they created OR combo-settle deposits for their requests,
    // and payments they created OR payments linked to their combo requests.
    let depositPersonalFilter: any = {}
    let paymentPersonalFilter: any = {}
    if (isPersonalOnly) {
      // Payments linked to this user's combo requests (e.g. cashier-created approval payments)
      const linkedPaymentIds = await prisma.comboPaymentRequests.findMany({
        where: { accountId, createdBy: user.id, linkedPaymentId: { not: null } },
        select: { linkedPaymentId: true },
      }).then(rows => rows.map(r => r.linkedPaymentId!))

      depositPersonalFilter = { createdBy: user.id }
      paymentPersonalFilter = linkedPaymentIds.length > 0
        ? { OR: [{ createdBy: user.id }, { id: { in: linkedPaymentIds } }] }
        : { createdBy: user.id }
    }

    // Check if expense account exists
    const account = await prisma.expenseAccounts.findUnique({
      where: { id: accountId },
      select: { id: true, accountName: true, balance: true },
    })

    if (!account) {
      return NextResponse.json(
        { error: 'Expense account not found' },
        { status: 404 }
      )
    }

    // Get query params
    const { searchParams } = new URL(request.url)
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')
    const transactionType = searchParams.get('transactionType')
    const sourceType = searchParams.get('sourceType')
    const search = searchParams.get('search')?.trim() || ''
    const limit = parseInt(searchParams.get('limit') || '50')
    const offset = parseInt(searchParams.get('offset') || '0')
    const sortOrder = searchParams.get('sortOrder') || 'desc'
    const minAmount = parseFloat(searchParams.get('minAmount') || '')
    const maxAmount = parseFloat(searchParams.get('maxAmount') || '')

    // Build amount filter
    const amountFilter: any = {}
    if (!isNaN(minAmount)) amountFilter.gte = minAmount
    if (!isNaN(maxAmount)) amountFilter.lte = maxAmount

    // Build date filter
    const dateFilter: any = {}
    if (startDate) dateFilter.gte = new Date(startDate)
    if (endDate) {
      const end = new Date(endDate)
      end.setDate(end.getDate() + 1) // include the full end day
      dateFilter.lt = end
    }

    // Search filters
    // Whole-dollar amount search — "317" matches $317.00 through $317.99,
    // ignoring cents (and any cents typed in the search term itself, so
    // "317.89" matches the same $317.xx range rather than requiring an
    // exact cents match).
    const searchAsWholeDollar = /^\d+(\.\d+)?$/.test(search) ? Math.floor(parseFloat(search)) : null
    const amountSearchClause = searchAsWholeDollar !== null
      ? [{ amount: { gte: searchAsWholeDollar, lt: searchAsWholeDollar + 1 } }]
      : []

    const depositSearchFilter: any = search
      ? {
          OR: [
            { manualNote: { contains: search, mode: 'insensitive' } },
            { autoGeneratedNote: { contains: search, mode: 'insensitive' } },
            { sourceType: { contains: search, mode: 'insensitive' } },
            { sourceBusiness: { name: { contains: search, mode: 'insensitive' } } },
            { depositSource: { name: { contains: search, mode: 'insensitive' } } },
            { fundSource: { name: { contains: search, mode: 'insensitive' } } },
            { subSource: { name: { contains: search, mode: 'insensitive' } } },
            { fundSourceNote: { contains: search, mode: 'insensitive' } },
            { subSourceNote: { contains: search, mode: 'insensitive' } },
            ...amountSearchClause,
          ],
        }
      : {}

    const paymentSearchFilter: any = search
      ? {
          OR: [
            { notes: { contains: search, mode: 'insensitive' } },
            { receiptNumber: { contains: search, mode: 'insensitive' } },
            { payeeUser: { name: { contains: search, mode: 'insensitive' } } },
            { payeeEmployee: { fullName: { contains: search, mode: 'insensitive' } } },
            { payeePerson: { fullName: { contains: search, mode: 'insensitive' } } },
            { payeeBusiness: { name: { contains: search, mode: 'insensitive' } } },
            { payeeSupplier: { name: { contains: search, mode: 'insensitive' } } },
            { category: { name: { contains: search, mode: 'insensitive' } } },
            // MBM-271: also match itemized receipts (number/description), not just the
            // single payment-level receiptNumber above
            { expense_payment_receipts: { some: { receiptNumber: { contains: search, mode: 'insensitive' } } } },
            { expense_payment_receipts: { some: { description: { contains: search, mode: 'insensitive' } } } },
            ...amountSearchClause,
          ],
        }
      : {}

    // Fetch deposits and payments
    const fetchDeposits = transactionType !== 'PAYMENT'
    // MBM-357: a source filter is a deposit filter: no payments with it
    const fetchPayments = transactionType !== 'DEPOSIT' && !sourceType

    const [deposits, payments] = await Promise.all([
      fetchDeposits
        ? prisma.expenseAccountDeposits.findMany({
            where: {
              expenseAccountId: accountId,
              ...depositPersonalFilter,
              ...(sourceType && { sourceType }),
              ...(Object.keys(dateFilter).length > 0 && { depositDate: dateFilter }),
              ...(Object.keys(amountFilter).length > 0 && { amount: amountFilter }),
              ...depositSearchFilter,
            },
            include: {
              sourceBusiness: {
                select: { id: true, name: true, type: true },
              },
              depositSource: {
                select: { id: true, name: true, emoji: true },
              },
              fundSource: {
                select: { id: true, name: true, emoji: true },
              },
              subSource: {
                select: { id: true, name: true, emoji: true },
              },
              creator: {
                select: { id: true, name: true, email: true },
              },
              // MBM-312: loan number/status/balance for LOAN_RECEIVED and
              // LOAN_REPAYMENT deposits, so the row shows real loan detail
              // instead of just the generic sourceType label.
              source_outgoing_loan: {
                select: {
                  id: true, loanNumber: true, status: true,
                  principalAmount: true, remainingBalance: true,
                  expenseAccount: { select: { accountName: true } },
                  recipientBusiness: { select: { name: true } },
                  combo_request: { select: { id: true, title: true } }, // MBM-361
                },
              },
            },
            orderBy: { depositDate: sortOrder as 'asc' | 'desc' },
          })
        : [],
      fetchPayments
        ? prisma.expenseAccountPayments.findMany({
            where: {
              expenseAccountId: accountId,
              status: { in: ['PAID', 'SUBMITTED', 'APPROVED'] },
              // Combine personal filter OR + date filter OR inside AND to avoid OR key collision
              AND: [
                ...(Object.keys(paymentPersonalFilter).length > 0 ? [paymentPersonalFilter] : []),
                ...(Object.keys(dateFilter).length > 0 ? [{
                  OR: [
                    // Combo-linked payments: the account is debited at approval time
                    // (close to paymentDate/submittedAt) — paidAt only means "every
                    // line item has a reconciled receipt", which can trail the real
                    // transaction by months, so it must never decide which month this
                    // belongs to. Detected via the actual DB relation (not payeeType —
                    // a payment's payeeType can be edited later to attach a real payee,
                    // e.g. "Mr Muchena", even though it started as payeeType: 'COMBO').
                    { combo_request: { isNot: null }, paymentDate: dateFilter },
                    { combo_request: null, paidAt: dateFilter },
                    { combo_request: null, paidAt: null, paymentDate: dateFilter },
                  ],
                }] : []),
              ],
              ...(Object.keys(amountFilter).length > 0 && { amount: amountFilter }),
              ...paymentSearchFilter,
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
                select: { id: true, name: true },
              },
              category: {
                select: {
                  id: true, name: true, emoji: true, domainId: true,
                  domain: { select: { id: true, name: true, emoji: true } },
                },
              },
              subcategory: {
                select: { id: true, name: true, emoji: true },
              },
              creator: {
                select: { id: true, name: true, email: true },
              },
              destinationDeposit: {
                select: {
                  id: true,
                  expenseAccountId: true,
                  expenseAccount: { select: { id: true, accountName: true } },
                },
              },
              project: {
                select: { id: true, name: true },
              },
            },
            orderBy: [{ paidAt: sortOrder as 'asc' | 'desc' }, { paymentDate: sortOrder as 'asc' | 'desc' }],
          })
        : [],
    ])

    // Look up PaymentBatchSubmissions for BUSINESS deposits (to expose batchSubmissionId)
    const businessDepositIds = deposits
      .filter((d) => d.sourceType === 'BUSINESS')
      .map((d) => d.id)
    const batchMap = new Map<string, string>()
    if (businessDepositIds.length > 0) {
      const batches = await prisma.paymentBatchSubmissions.findMany({
        where: { depositId: { in: businessDepositIds } },
        select: { id: true, depositId: true },
      })
      batches.forEach((b) => { if (b.depositId) batchMap.set(b.depositId, b.id) })
    }

    // Look up petty cash requests linked to deposits (PETTY_CASH sourceType)
    const pettyCashDepositIds = deposits
      .filter((d) => d.sourceType === 'PETTY_CASH')
      .map((d) => d.id)
    const depositToPettyCashMap = new Map<string, { id: string; purpose: string }>()
    if (pettyCashDepositIds.length > 0) {
      const pcRequests = await prisma.pettyCashRequests.findMany({
        where: { depositId: { in: pettyCashDepositIds } },
        select: { id: true, depositId: true, purpose: true },
      })
      pcRequests.forEach((pc) => { if (pc.depositId) depositToPettyCashMap.set(pc.depositId, { id: pc.id, purpose: pc.purpose }) })
    }

    // Look up petty cash request IDs for payments (via PettyCashTransaction.paymentId)
    const paymentIds = payments.map((p) => p.id)
    const paymentToPettyCashMap = new Map<string, { id: string; purpose: string }>()
    if (paymentIds.length > 0) {
      const pcTxns = await prisma.pettyCashTransaction.findMany({
        where: { paymentId: { in: paymentIds } },
        select: { paymentId: true, requestId: true, request: { select: { purpose: true } } },
      })
      pcTxns.forEach((t) => { if (t.paymentId) paymentToPettyCashMap.set(t.paymentId, { id: t.requestId, purpose: t.request.purpose }) })
    }

    // Look up combo request IDs for COMBO-type payments (paymentId → comboRequestId)
    const comboRequestMap = new Map<string, string>()
    const comboRequesterMap = new Map<string, { id: string; name: string }>() // paymentId → requester
    const comboTitleMap = new Map<string, string>() // MBM-361: comboRequestId → title

    // MBM-361: payments made from a business-loan request (one per item) →
    // that request, so the row links to it and groups with the loan's deposit
    const loanRequestMap = new Map<string, { id: string; title: string; loanNumber: string | null }>()
    if (paymentIds.length > 0) {
      const generated = await prisma.comboPaymentRequestItems.findMany({
        where: { generatedPaymentId: { in: paymentIds } },
        select: { generatedPaymentId: true, generatedPayment: { select: { notes: true } }, request: { select: { id: true, title: true, outgoingLoan: { select: { loanNumber: true } } } } },
      })
      generated.forEach(g => {
        // the loan that paid it, named in its notes (a request can end up paid through two loans)
        if (g.generatedPaymentId) loanRequestMap.set(g.generatedPaymentId, { id: g.request.id, title: g.request.title, loanNumber: loanNumberInNotes(g.generatedPayment?.notes) ?? g.request.outgoingLoan?.loanNumber ?? null })
      })
    }
    if (paymentIds.length > 0) {
      const comboLinks = await prisma.comboPaymentRequests.findMany({
        where: { linkedPaymentId: { in: paymentIds }, accountId },
        select: { id: true, title: true, linkedPaymentId: true, creator: { select: { id: true, name: true } } },
      })
      comboLinks.forEach((r) => {
        if (r.linkedPaymentId) {
          comboRequestMap.set(r.linkedPaymentId, r.id)
          comboTitleMap.set(r.id, r.title)
          if (r.creator) comboRequesterMap.set(r.linkedPaymentId, r.creator)
        }
      })
    }

    // Fetch section-level payees for each combo request (for display in transaction list)
    const comboPayeesMap = new Map<string, { name: string; phone?: string | null }[]>()
    const comboRequestIds = [...comboRequestMap.values()]
    if (comboRequestIds.length > 0) {
      const comboSections = await prisma.comboPaymentRequestSections.findMany({
        where: { requestId: { in: comboRequestIds } },
        select: {
          requestId: true,
          payeeUser:     { select: { name: true } },
          payeeEmployee: { select: { fullName: true, phone: true } },
          payeePerson:   { select: { fullName: true, phone: true } },
          payeeBusiness: { select: { name: true } },
          payeeSupplier: { select: { name: true, phone: true } },
        },
        orderBy: { sortOrder: 'asc' },
      })
      for (const sec of comboSections) {
        let payee: { name: string; phone?: string | null } | null = null
        if (sec.payeeUser)     payee = { name: sec.payeeUser.name }
        else if (sec.payeeEmployee) payee = { name: sec.payeeEmployee.fullName, phone: sec.payeeEmployee.phone }
        else if (sec.payeePerson)   payee = { name: sec.payeePerson.fullName,   phone: sec.payeePerson.phone }
        else if (sec.payeeBusiness) payee = { name: sec.payeeBusiness.name }
        else if (sec.payeeSupplier) payee = { name: sec.payeeSupplier.name,     phone: sec.payeeSupplier.phone }
        if (payee) {
          const list = comboPayeesMap.get(sec.requestId) ?? []
          if (!list.some(p => p.name === payee!.name)) list.push(payee)
          comboPayeesMap.set(sec.requestId, list)
        }
      }
    }

    // MBM-312: loan number/status/balance for LOAN_DISBURSEMENT/LOAN_REPAYMENT
    // payments — ExpenseAccountPayments.outgoingLoanId has no Prisma relation
    // defined (raw FK only), so this is a batch lookup, same pattern as the
    // combo/petty-cash maps above.
    const outgoingLoanIds = [...new Set(
      payments.map((p) => (p as any).outgoingLoanId).filter(Boolean) as string[]
    )]
    const outgoingLoanMap = new Map<string, {
      id: string; loanNumber: string; status: string
      principalAmount: number; remainingBalance: number
      sourceAccountName: string | null; recipientBusinessName: string | null
    }>()
    if (outgoingLoanIds.length > 0) {
      const outgoingLoans = await prisma.accountOutgoingLoans.findMany({
        where: { id: { in: outgoingLoanIds } },
        select: {
          id: true, loanNumber: true, status: true,
          principalAmount: true, remainingBalance: true,
          expenseAccount: { select: { accountName: true } },
          recipientBusiness: { select: { name: true } },
        },
      })
      outgoingLoans.forEach((l) => outgoingLoanMap.set(l.id, {
        id: l.id, loanNumber: l.loanNumber, status: l.status,
        principalAmount: Number(l.principalAmount), remainingBalance: Number(l.remainingBalance),
        sourceAccountName: l.expenseAccount?.accountName ?? null,
        recipientBusinessName: l.recipientBusiness?.name ?? null,
      }))
    }

    // Batch-lookup income category and subcategory names for deposits
    const incomeCategoryIds = deposits.map(d => (d as any).incomeCategoryId).filter(Boolean) as string[]
    const incomeSubcategoryIds = deposits.map(d => (d as any).incomeSubcategoryId).filter(Boolean) as string[]
    const [incomeCategoriesArr, incomeSubcategoriesArr] = await Promise.all([
      incomeCategoryIds.length > 0
        ? prisma.expenseCategories.findMany({ where: { id: { in: incomeCategoryIds } }, select: { id: true, name: true, emoji: true } })
        : [],
      incomeSubcategoryIds.length > 0
        ? prisma.expenseSubcategories.findMany({ where: { id: { in: incomeSubcategoryIds } }, select: { id: true, name: true, emoji: true } })
        : [],
    ])
    const incomeCategoryMap = new Map(incomeCategoriesArr.map(c => [c.id, c]))
    const incomeSubcategoryMap = new Map(incomeSubcategoriesArr.map(s => [s.id, s]))

    // Transform to unified transaction format
    const transactions: any[] = []

    // MBM-361: loans whose request doesn't point back at them
    const unlinkedLoanNumbers = deposits
      .filter((d: any) => d.sourceType === 'LOAN_RECEIVED' && d.source_outgoing_loan && !d.source_outgoing_loan.combo_request)
      .map((d: any) => d.source_outgoing_loan.loanNumber as string)
    const fallbackLoanRequests = await requestsForLoanNumbers(unlinkedLoanNumbers, [accountId])

    // MBM-338: WiFi sale lines show the pass and the customer's code. New notes
    // read "📶 8 Hour Pass — code 7KQ2M9"; older ones only hold the token's
    // username ("R710 WiFi Token Sale - [DS-…]"), so look the code up from it.
    const wifiRefs = deposits
      .filter((d: any) => d.sourceType === 'R710_TOKEN_SALE' && d.autoGeneratedNote)
      .map((d: any) => {
        const note = d.autoGeneratedNote as string
        const code = note.match(/— code (\S+)$/)?.[1] ?? null
        const username = code ? null : (note.match(/\[([^\]]+)\]/)?.[1] ?? null)
        return { id: d.id, code, username }
      })
    const wifiTokens = wifiRefs.length > 0
      ? await prisma.r710Tokens.findMany({
          where: {
            OR: [
              { username: { in: wifiRefs.map(r => r.username).filter(Boolean) as string[] } },
              { password: { in: wifiRefs.map(r => r.code).filter(Boolean) as string[] } },
            ],
          },
          select: {
            username: true, password: true,
            r710_token_configs: { select: { name: true } },
            r710_token_sales: { select: { soldAt: true, saleChannel: true, users: { select: { name: true } } }, take: 1 },
          },
        })
      : []
    const wifiByDeposit = new Map<string, { code: string; packageName: string | null; soldBy: string | null; soldAt: Date | null; channel: string | null }>()
    for (const r of wifiRefs) {
      const t = wifiTokens.find(t => (r.code ? t.password === r.code : t.username === r.username))
      const code = r.code ?? t?.password
      if (!code) continue
      const sale = t?.r710_token_sales?.[0]
      wifiByDeposit.set(r.id, {
        code,
        packageName: t?.r710_token_configs?.name ?? null,
        soldBy: sale?.users?.name ?? null,
        soldAt: sale?.soldAt ?? null,
        channel: sale?.saleChannel ?? null,
      })
    }

    deposits.forEach((deposit) => {
      let description = deposit.autoGeneratedNote || 'Deposit'
      if (deposit.manualNote) {
        description = deposit.manualNote
      }
      if (deposit.sourceBusiness) {
        description = `Deposit from ${deposit.sourceBusiness.name}`
      }
      if ((deposit as any).depositSource) {
        description = (deposit as any).depositSource.name
      }

      // Add pseudo-category based on sourceType for deposits
      let category = null
      if (deposit.sourceType === 'PETTY_CASH') {
        category = { id: 'petty-cash-category', name: 'Petty Cash', emoji: '🪙' }
      } else if (deposit.sourceType === 'R710_TOKEN_SALE') {
        category = {
          id: 'r710-wifi-category',
          name: 'R710 WiFi',
          emoji: '📶'
        }
      } else if (deposit.sourceType === 'WIFI_TOKEN_SALE') {
        category = {
          id: 'wifi-category',
          name: 'WiFi Portal',
          emoji: '📡'
        }
      } else if (deposit.sourceType === 'BUSINESS' && deposit.autoGeneratedNote?.startsWith('EOD batch approval')) {
        category = {
          id: 'eod-payment-funding',
          name: 'Payment Funding',
          emoji: '💼'
        }
      }

      const isAutoXferIn = deposit.sourceType === 'ACCOUNT_TRANSFER'
      const wifi = wifiByDeposit.get(deposit.id) ?? null
      // For auto-transfer deposits the autoGeneratedNote already describes the source well
      const depositDescription = isAutoXferIn
        ? (deposit.autoGeneratedNote || 'Auto Expense Transfer In')
        : wifi
          ? `📶 ${wifi.packageName || 'WiFi'} — code ${wifi.code}`
          : description
      // Parse the source account name from the auto-generated note, e.g.
      // 'Auto-transfer from "Fashions HXI Expense Account" for supplier payment #abc'
      const autoTransferSource = isAutoXferIn
        ? (deposit.autoGeneratedNote?.match(/"([^"]+)"/)?.[1] ?? null)
        : null

      transactions.push({
        id: deposit.id,
        type: 'DEPOSIT',
        amount: Number(deposit.amount),
        date: deposit.depositDate,
        description: depositDescription,
        sourceType: deposit.sourceType,
        sourceBusiness: deposit.sourceBusiness,
        depositSource: (deposit as any).depositSource || null,
        fundSource: (deposit as any).fundSource || null,
        subSource: (deposit as any).subSource || null,
        fundSourceNote: (deposit as any).fundSourceNote || null,
        subSourceNote: (deposit as any).subSourceNote || null,
        transactionType: deposit.transactionType,
        isAutoTransfer: isAutoXferIn,
        autoTransferSource,
        category, // Add category for display
        wifi, // MBM-338: { code, packageName, soldBy, soldAt, channel } for WiFi sale lines
        incomeCategory: (deposit as any).incomeCategoryId ? (incomeCategoryMap.get((deposit as any).incomeCategoryId) ?? null) : null,
        incomeSubcategory: (deposit as any).incomeSubcategoryId ? (incomeSubcategoryMap.get((deposit as any).incomeSubcategoryId) ?? null) : null,
        sourcePaymentId: (deposit as any).sourcePaymentId ?? null,
        pettyCashRequestId: depositToPettyCashMap.get(deposit.id)?.id ?? null,
        createdBy: deposit.creator,
        createdAt: deposit.createdAt,
        batchSubmissionId: batchMap.get(deposit.id) ?? null,
        // MBM-361: the request a loan came from (read-only view, grouping)
        loanRequest: (() => {
          const l = (deposit as any).source_outgoing_loan
          const r = l ? (l.combo_request ?? (deposit.sourceType === 'LOAN_RECEIVED' ? fallbackLoanRequests.get(l.loanNumber) : null)) : null
          return r ? { id: r.id, title: r.title, loanNumber: l.loanNumber } : null
        })(),
        loan: (deposit as any).source_outgoing_loan ? {
          id: (deposit as any).source_outgoing_loan.id,
          loanNumber: (deposit as any).source_outgoing_loan.loanNumber,
          status: (deposit as any).source_outgoing_loan.status,
          principalAmount: Number((deposit as any).source_outgoing_loan.principalAmount),
          remainingBalance: Number((deposit as any).source_outgoing_loan.remainingBalance),
          // This deposit is on the RECIPIENT side (LOAN_RECEIVED) or the
          // LENDER side (LOAN_REPAYMENT) — show whichever account is the
          // counterpart to the one this list is already for.
          counterpartName: deposit.sourceType === 'LOAN_RECEIVED'
            ? (deposit as any).source_outgoing_loan.expenseAccount?.accountName ?? null
            : (deposit as any).source_outgoing_loan.recipientBusiness?.name ?? null,
        } : null,
      })
    })

    payments.forEach((payment) => {
      // Get payee name
      let payeeName = 'Unknown Payee'
      if (payment.payeeType === 'NONE') {
        payeeName = null
      } else if (payment.payeeUser) {
        payeeName = payment.payeeUser.name
      } else if (payment.payeeEmployee) {
        payeeName = payment.payeeEmployee.fullName
      } else if (payment.payeePerson) {
        payeeName = payment.payeePerson.fullName
      } else if (payment.payeeBusiness) {
        payeeName = payment.payeeBusiness.name
      } else if ((payment as any).payeeSupplier) {
        payeeName = (payment as any).payeeSupplier.name
      }

      const isAutoXferOut = (payment as any).paymentType === 'TRANSFER_OUT'
      let description: string
      if (isAutoXferOut) {
        // Use the notes which contain 'Auto-transfer to primary account for supplier payment #...'
        description = (payment as any).notes || 'Auto Expense Transfer Out'
      } else {
        description = payeeName ? `Payment to ${payeeName}` : 'General Payment'
      }

      transactions.push({
        id: payment.id,
        type: 'PAYMENT',
        amount: -Number(payment.amount), // Negative for payments (debit)
        // Combo-linked: paidAt means "every line item has a reconciled receipt", not
        // when the money left the account (that happened at approval, close to
        // paymentDate) — can trail by months, so never use it as the display date.
        // Detected via comboRequestMap (the real linkedPaymentId relation), not
        // payeeType — a payment's payeeType can be edited later to attach a real
        // payee even though it started out as a combo payment.
        // Everything else: paidAt is the actual disbursement date when set.
        date: comboRequestMap.has(payment.id) ? payment.paymentDate : ((payment as any).paidAt || payment.paymentDate),
        paymentDate: payment.paymentDate, // original user-entered/requested date — may predate the actual paidAt for requests that sat unpaid before being settled
        description,
        notes: payment.notes ?? null,
        payeeType: payment.payeeType,
        payeeUser: payment.payeeUser,
        payeeEmployee: payment.payeeEmployee,
        payeePerson: payment.payeePerson,
        payeeBusiness: payment.payeeBusiness,
        payeeSupplier: (payment as any).payeeSupplier ?? null,
        category: payment.category,
        subcategory: (payment as any).subcategory ?? null,
        paymentType: (payment as any).paymentType || 'REGULAR',
        isAutoTransfer: isAutoXferOut,
        destinationDepositId: (payment as any).destinationDeposit?.id ?? null,
        destinationAccountId: (payment as any).destinationDeposit?.expenseAccountId ?? null,
        destinationAccountName: (payment as any).destinationDeposit?.expenseAccount?.accountName ?? null,
        receiptNumber: payment.receiptNumber,
        status: payment.status,
        locked: (payment as any).locked ?? false,
        pettyCashRequestId: paymentToPettyCashMap.get(payment.id)?.id ?? null,
        pettyCashPurpose: paymentToPettyCashMap.get(payment.id)?.purpose ?? null,
        comboRequestId: comboRequestMap.get(payment.id) ?? null,
        comboRequestTitle: (() => { const rid = comboRequestMap.get(payment.id); return rid ? (comboTitleMap.get(rid) ?? null) : null })(),
        loanRequest: loanRequestMap.get(payment.id) ?? null, // MBM-361
        comboPayees: (() => { const rid = comboRequestMap.get(payment.id); return rid ? (comboPayeesMap.get(rid) ?? []) : [] })(),
        comboRequester: comboRequesterMap.get(payment.id) ?? null,
        projectId: payment.projectId ?? null,
        project: (payment as any).project ?? null,
        createdBy: payment.creator,
        createdAt: payment.createdAt,
        loan: (payment as any).outgoingLoanId && outgoingLoanMap.has((payment as any).outgoingLoanId) ? (() => {
          const l = outgoingLoanMap.get((payment as any).outgoingLoanId)!
          return {
            id: l.id,
            loanNumber: l.loanNumber,
            status: l.status,
            principalAmount: l.principalAmount,
            remainingBalance: l.remainingBalance,
            // LOAN_DISBURSEMENT: this account is the lender — counterpart is
            // the recipient business. LOAN_REPAYMENT: this account is the
            // borrower being debited — counterpart is the lending account.
            counterpartName: (payment as any).paymentType === 'LOAN_DISBURSEMENT' ? l.recipientBusinessName : l.sourceAccountName,
          }
        })() : null,
      })
    })

    // Sort combined transactions by date
    transactions.sort((a, b) => {
      const dateA = new Date(a.date).getTime()
      const dateB = new Date(b.date).getTime()
      return sortOrder === 'desc' ? dateB - dateA : dateA - dateB
    })

    // MBM-361: Group by — ?groupBy= returns the groups (whole range, same
    // filters); ?groupBy=&groupKey= lists one group's transactions
    let groupByParam = searchParams.get('groupBy')
    const groupKey = searchParams.get('groupKey')
    if (groupByParam === 'auto') {
      // a request / loan view where the account has request money, else days
      groupByParam = transactions.some(t => t.loanRequest || t.comboRequestId) ? 'request' : 'day'
    }
    if (groupByParam && (TXN_GROUP_BYS as readonly string[]).includes(groupByParam)) {
      const by = groupByParam as TxnGroupBy
      const tz = safeTimeZone(searchParams.get('timezone'))
      if (groupKey === null) {
        const groups = new Map<string, { key: string; label: string; sort: string; count: number; moneyIn: number; moneyOut: number; latest: number; loan: any; loanNumbers: Set<string>; loans: Map<string, any> }>()
        for (const t of transactions) {
          const g = txnGroupOf(t, by, tz)
          const row = groups.get(g.key) || { ...g, count: 0, moneyIn: 0, moneyOut: 0, latest: 0, loan: null, loanNumbers: new Set<string>(), loans: new Map<string, any>() }
          row.count++
          if (t.amount >= 0) row.moneyIn += t.amount; else row.moneyOut += -t.amount
          row.latest = Math.max(row.latest, new Date(t.date).getTime())
          if (t.loanRequest?.loanNumber) row.loanNumbers.add(t.loanRequest.loanNumber)
          if (t.loanRequest && t.loan) row.loans.set(t.loan.loanNumber, t.loan)
          groups.set(g.key, row)
        }
        const r2 = (n: number) => Math.round(n * 100) / 100
        const byDate = by === 'day' || by === 'week' || by === 'month'
        // a request's loans: named in the label; amounts added up
        for (const g of groups.values()) {
          if (g.loanNumbers.size > 0) g.label = `${g.label} (loan ${[...g.loanNumbers].sort().join(', ')})`
          const loans = [...g.loans.values()]
          if (loans.length > 0) {
            g.loan = {
              loanNumber: loans.map(l => l.loanNumber).join(', '),
              status: loans.every(l => l.status === loans[0].status) ? loans[0].status : 'MIXED',
              principalAmount: loans.reduce((x, l) => x + l.principalAmount, 0),
              remainingBalance: loans.reduce((x, l) => x + l.remainingBalance, 0),
            }
          }
        }
        const list = [...groups.values()]
          .map(g => ({ key: g.key, label: g.label, count: g.count, moneyIn: r2(g.moneyIn), moneyOut: r2(g.moneyOut), net: r2(g.moneyIn - g.moneyOut), loan: g.loan, requestId: g.key.startsWith('req:') ? g.key.slice(4) : null, latest: g.latest }))
          .sort((a, b) => byDate ? b.key.localeCompare(a.key)
            : by === 'request'
              // requests newest first; "Other …" last
              ? (Number(a.key.startsWith('other')) - Number(b.key.startsWith('other'))) || b.latest - a.latest
              : (b.moneyOut + b.moneyIn) - (a.moneyOut + a.moneyIn))
        const moneyIn = r2(list.reduce((x, g) => x + g.moneyIn, 0))
        const moneyOut = r2(list.reduce((x, g) => x + g.moneyOut, 0))
        return NextResponse.json({
          success: true,
          data: { groupBy: by, groups: list, summary: { count: transactions.length, moneyIn, moneyOut, net: r2(moneyIn - moneyOut) } },
        })
      }
      const inGroup = transactions.filter(t => txnGroupOf(t, by, tz).key === groupKey)
      transactions.length = 0
      transactions.push(...inGroup)
    }

    // Apply pagination
    const totalCount = transactions.length
    const paginatedTransactions = transactions.slice(offset, offset + limit)

    // Calculate running balance for each transaction
    let runningBalance = Number(account.balance)

    // If descending, we need to calculate backwards from current balance
    if (sortOrder === 'desc') {
      paginatedTransactions.forEach((transaction) => {
        transaction.balanceAfter = runningBalance
        runningBalance -= transaction.amount
      })
    } else {
      // For ascending, calculate from the start
      // First, get the balance at the start of the period
      const depositsBeforeSum = await prisma.expenseAccountDeposits.aggregate({
        where: {
          expenseAccountId: accountId,
          depositDate: { lt: paginatedTransactions[0]?.date || new Date() },
        },
        _sum: { amount: true },
      })

      const paymentsBeforeSum = await prisma.expenseAccountPayments.aggregate({
        where: {
          expenseAccountId: accountId,
          status: { in: ['PAID', 'SUBMITTED', 'APPROVED'] },
          OR: [
            { combo_request: { isNot: null }, paymentDate: { lt: paginatedTransactions[0]?.date || new Date() } },
            { combo_request: null, paidAt: { lt: paginatedTransactions[0]?.date || new Date() } },
            { combo_request: null, paidAt: null, paymentDate: { lt: paginatedTransactions[0]?.date || new Date() } },
          ],
        },
        _sum: { amount: true },
      })

      runningBalance =
        Number(depositsBeforeSum._sum.amount || 0) -
        Number(paymentsBeforeSum._sum.amount || 0)

      paginatedTransactions.forEach((transaction) => {
        runningBalance += transaction.amount
        transaction.balanceAfter = runningBalance
      })
    }

    return NextResponse.json({
      success: true,
      data: {
        transactions: paginatedTransactions.map((t) => ({
          ...t,
          date: t.date.toISOString(),
          createdAt: t.createdAt.toISOString(),
          // Strip running balance for PERSONAL grant users
          balanceAfter: isPersonalOnly ? null : t.balanceAfter,
        })),
        pagination: {
          total: totalCount,
          limit,
          offset,
          hasMore: offset + limit < totalCount,
        },
        currentBalance: isPersonalOnly ? null : Number(account.balance),
        accountName: account.accountName,
      },
    })
  } catch (error) {
    console.error('Error fetching transaction history:', error)
    return NextResponse.json(
      { error: 'Failed to fetch transaction history' },
      { status: 500 }
    )
  }
}
