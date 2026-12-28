/**
 * MBM-403: borrowing between a business's own accounts at approval.
 *
 * When an approval finds the money short (the cash drawer for ordinary
 * accounts, or a pre-funded allocation account's own balance), the approver
 * may cover the shortfall from the SAME business's other expense accounts
 * (rent, allocations). Each cover is a tracked InternalLoans row, repaid later.
 *
 * Money moves through the existing records so balances, EOD and reports keep
 * working: the lender gets a TRANSFER_OUT payment (payeeType ACCOUNT_TRANSFER),
 * the borrower gets either a cash-bucket INFLOW (entryType INTERNAL_LOAN) or an
 * ACCOUNT_TRANSFER deposit. Transfers are left out of expense totals.
 */
import { prisma } from '@/lib/prisma'
import { salesBalanceForEntryInTx } from '@/lib/sales-balance'
import { updateExpenseAccountBalanceTx } from '@/lib/expense-account-utils'
import { createAuditLog } from '@/lib/audit'

/** Borrowing target: the business's cash drawer, or one expense account. */
export type BorrowTarget = { type: 'CASH_BUCKET' } | { type: 'ACCOUNT'; accountId: string }

/** One line of the approver's plan: take `amount` from `fromAccountId` for `toAccountId` (null = cash drawer). */
export interface BorrowLine {
  fromAccountId: string
  amount: number
  toAccountId?: string | null
  note?: string // MBM-403: own note for this line (e.g. a paper expense 'Paid from')
}

export interface Shortfall {
  toAccountId: string | null // null = cash drawer
  label: string
  available: number
  required: number
  short: number
}

export interface LendableAccount {
  id: string
  accountName: string
  accountNumber: string
  balance: number
  reserved: number // waiting payments on this account (queued / in a batch / request)
  available: number // balance - reserved
}

const COMMITTED = ['PAID', 'SUBMITTED', 'APPROVED']
const WAITING = ['QUEUED', 'PENDING_APPROVAL', 'REQUEST']
const round2 = (n: number) => Math.round(n * 100) / 100

/** Cash drawer (cash bucket) balance for a business — same sum the approvals use. */
export async function getCashBucketBalance(db: any, businessId: string, channel: 'CASH' | 'ECOCASH' = 'CASH'): Promise<number> {
  const rows = await db.cashBucketEntry.groupBy({
    by: ['direction'],
    where: { businessId, paymentChannel: channel },
    _sum: { amount: true },
  })
  const inflow = Number(rows.find((r: any) => r.direction === 'INFLOW')?._sum.amount ?? 0)
  const outflow = Number(rows.find((r: any) => r.direction === 'OUTFLOW')?._sum.amount ?? 0)
  return round2(inflow - outflow)
}

/** Accounts funded by EOD allocations (rent / auto-deposit): paid from their own balance, not the drawer. */
export async function getPreFundedAccountIds(db: any, accountIds: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (accountIds.length === 0) return out
  const rows = await db.expenseAccountDeposits.groupBy({
    by: ['expenseAccountId'],
    where: { expenseAccountId: { in: accountIds }, sourceType: { in: ['EOD_AUTO_DEPOSIT', 'EOD_RENT_TRANSFER'] } },
    _sum: { amount: true },
  })
  for (const r of rows) if (Number(r._sum.amount ?? 0) > 0) out.add(r.expenseAccountId)
  return out
}

/** Balance (deposits - committed payments) and waiting payments, per account. */
async function balancesFor(db: any, accountIds: string[]) {
  const [deps, pays, waits] = await Promise.all([
    db.expenseAccountDeposits.groupBy({ by: ['expenseAccountId'], where: { expenseAccountId: { in: accountIds } }, _sum: { amount: true } }),
    db.expenseAccountPayments.groupBy({ by: ['expenseAccountId'], where: { expenseAccountId: { in: accountIds }, status: { in: COMMITTED } }, _sum: { amount: true } }),
    db.expenseAccountPayments.groupBy({ by: ['expenseAccountId'], where: { expenseAccountId: { in: accountIds }, status: { in: WAITING } }, _sum: { amount: true } }),
  ])
  const sum = (rows: any[], id: string) => Number(rows.find((r: any) => r.expenseAccountId === id)?._sum.amount ?? 0)
  const map = new Map<string, { balance: number; reserved: number }>()
  for (const id of accountIds) map.set(id, { balance: round2(sum(deps, id) - sum(pays, id)), reserved: round2(sum(waits, id)) })
  return map
}

/**
 * The business's own accounts that may lend: active, same business, "can lend"
 * on, not a loan or personal account, and with money not already waiting to be
 * paid out. Accounts in `excludeAccountIds` (the ones being paid) are left out.
 */
export async function getLendableAccounts(db: any, businessId: string, excludeAccountIds: string[] = []): Promise<LendableAccount[]> {
  const accounts = await db.expenseAccounts.findMany({
    where: {
      businessId,
      isActive: true,
      canLend: true,
      isLoanAccount: false,
      accountType: { not: 'PERSONAL' },
      ...(excludeAccountIds.length > 0 ? { id: { notIn: excludeAccountIds } } : {}),
    },
    select: { id: true, accountName: true, accountNumber: true },
    orderBy: { accountName: 'asc' },
  })
  if (accounts.length === 0) return []
  const bal = await balancesFor(db, accounts.map((a: any) => a.id))
  return accounts
    .map((a: any) => {
      const b = bal.get(a.id)!
      return { ...a, balance: b.balance, reserved: b.reserved, available: round2(Math.max(0, b.balance - b.reserved)) }
    })
    .filter((a: LendableAccount) => a.available > 0)
}

/** 409 body the approval screens recognise: what is short and who can lend. */
export function fundsShortBody(shortfalls: Shortfall[], lenders: LendableAccount[], canBorrow: boolean, message?: string) {
  const total = round2(shortfalls.reduce((s, f) => s + f.short, 0))
  return {
    error: message || `Funds are short by $${total.toFixed(2)}.` + (canBorrow && lenders.length > 0 ? ' Choose accounts to cover it, or reject the payments.' : ''),
    code: 'FUNDS_SHORT',
    shortfalls,
    lenders,
    canBorrow,
  }
}

/**
 * Checks the approver's plan against the shortfalls (outside a transaction).
 * Returns an error message, or null when the plan covers every shortfall and
 * only uses lendable accounts within what they have available.
 */
export function checkBorrowPlan(plan: BorrowLine[], shortfalls: Shortfall[], lenders: LendableAccount[]): string | null {
  const lenderById = new Map(lenders.map(l => [l.id, l]))
  const usedByLender = new Map<string, number>()
  const coveredByTarget = new Map<string, number>()
  for (const line of plan) {
    const amount = Number(line.amount)
    if (!(amount > 0)) return 'Each amount to borrow must be more than zero'
    const lender = lenderById.get(line.fromAccountId)
    if (!lender) return 'One of the chosen accounts cannot lend (another business, switched off, or has no money free)'
    const target = line.toAccountId ?? null
    if (!shortfalls.some(s => s.toAccountId === target)) return 'Borrowing is only for a shortfall in this approval'
    usedByLender.set(lender.id, round2((usedByLender.get(lender.id) ?? 0) + amount))
    coveredByTarget.set(String(target), round2((coveredByTarget.get(String(target)) ?? 0) + amount))
  }
  for (const [id, used] of usedByLender) {
    const l = lenderById.get(id)!
    if (used > l.available + 0.001) return `"${l.accountName}" has only $${l.available.toFixed(2)} free`
  }
  for (const s of shortfalls) {
    const covered = coveredByTarget.get(String(s.toAccountId)) ?? 0
    if (covered + 0.001 < s.short) return `${s.label} is short by $${s.short.toFixed(2)}; the chosen amounts cover $${covered.toFixed(2)}`
  }
  return null
}

export interface BorrowContext {
  businessId: string
  requestType: 'EOD_BATCH' | 'PETTY_CASH'
  requestId: string
  requestedBy?: string | null
  approvedBy: string
  note: string // e.g. "EOD batch 2026-12-27" / "Petty cash: fuel"
}

/**
 * Moves the money and records the loans, inside the caller's transaction.
 * Re-checks every lender's free money in the transaction.
 */
export async function borrowInTx(tx: any, plan: BorrowLine[], ctx: BorrowContext) {
  const now = new Date()
  const lenderIds = [...new Set(plan.map(l => l.fromAccountId))]
  const lenderRows = await tx.expenseAccounts.findMany({
    where: { id: { in: lenderIds } },
    select: { id: true, accountName: true, businessId: true, isActive: true, canLend: true, isLoanAccount: true, accountType: true },
  })
  const bal = await balancesFor(tx, lenderIds)
  const need = new Map<string, number>()
  for (const l of plan) need.set(l.fromAccountId, round2((need.get(l.fromAccountId) ?? 0) + Number(l.amount)))
  for (const id of lenderIds) {
    const a = lenderRows.find((r: any) => r.id === id)
    if (!a || a.businessId !== ctx.businessId || !a.isActive || !a.canLend || a.isLoanAccount || a.accountType === 'PERSONAL') {
      throw new Error('One of the chosen accounts cannot lend to this business')
    }
    const b = bal.get(id)!
    const free = round2(b.balance - b.reserved)
    if ((need.get(id) ?? 0) > free + 0.001) throw new Error(`"${a.accountName}" has only $${Math.max(0, free).toFixed(2)} free`)
  }

  const targetIds = [...new Set(plan.map(l => l.toAccountId).filter(Boolean))] as string[]
  const targetRows = targetIds.length
    ? await tx.expenseAccounts.findMany({ where: { id: { in: targetIds } }, select: { id: true, accountName: true, businessId: true } })
    : []
  for (const t of targetRows) if (t.businessId !== ctx.businessId) throw new Error('Borrowing must stay within one business')

  const loans: any[] = []
  for (const line of plan) {
    const amount = round2(Number(line.amount))
    const lender = lenderRows.find((r: any) => r.id === line.fromAccountId)
    const target = line.toAccountId ? targetRows.find((t: any) => t.id === line.toAccountId) : null
    const toLabel = target ? `"${target.accountName}"` : 'the cash drawer'
    const note = line.note || ctx.note

    const lenderPayment = await tx.expenseAccountPayments.create({
      data: {
        expenseAccountId: lender.id,
        payeeType: 'ACCOUNT_TRANSFER',
        paymentType: 'TRANSFER_OUT',
        amount,
        paymentDate: now,
        notes: `Internal loan to ${toLabel} — ${note}`,
        status: 'SUBMITTED',
        createdBy: ctx.approvedBy,
        submittedBy: ctx.approvedBy,
        submittedAt: now,
        isFullPayment: false,
      },
    })

    let borrowerDepositId: string | null = null
    let cashBucketEntryId: string | null = null
    if (target) {
      const dep = await tx.expenseAccountDeposits.create({
        data: {
          expenseAccountId: target.id,
          sourceType: 'ACCOUNT_TRANSFER',
          amount,
          depositDate: now,
          autoGeneratedNote: `Internal loan from "${lender.accountName}" — ${note}`,
          createdBy: ctx.approvedBy,
        },
      })
      borrowerDepositId = dep.id
      await tx.expenseAccountPayments.update({ where: { id: lenderPayment.id }, data: { destinationDepositId: dep.id } })
    } else {
      const entry = await tx.cashBucketEntry.create({
        data: {
          businessId: ctx.businessId,
          entryType: 'INTERNAL_LOAN',
          direction: 'INFLOW',
          amount,
          paymentChannel: 'CASH',
          referenceType: 'INTERNAL_LOAN',
          referenceId: lenderPayment.id,
          notes: `Borrowed from "${lender.accountName}" — ${note}`,
          entryDate: now,
          createdBy: ctx.approvedBy,
        },
      })
      cashBucketEntryId = entry.id
      // MBM-404: rent/allocation money back in the drawer → Sales Balance up (it went down when set aside)
      await salesBalanceForEntryInTx(tx, entry, ctx.approvedBy)
    }

    const loan = await tx.internalLoans.create({
      data: {
        businessId: ctx.businessId,
        lenderAccountId: lender.id,
        borrowerType: target ? 'ACCOUNT' : 'CASH_BUCKET',
        borrowerAccountId: target?.id ?? null,
        amount,
        remainingAmount: amount,
        status: 'OUTSTANDING',
        borrowedAt: now,
        requestType: ctx.requestType,
        requestId: ctx.requestId,
        requestedBy: ctx.requestedBy ?? null,
        approvedBy: ctx.approvedBy,
        lenderPaymentId: lenderPayment.id,
        borrowerDepositId,
        cashBucketEntryId,
        notes: note,
      },
    })
    if (cashBucketEntryId) await tx.cashBucketEntry.update({ where: { id: cashBucketEntryId }, data: { referenceId: loan.id } })

    await updateExpenseAccountBalanceTx(tx, lender.id)
    if (target) await updateExpenseAccountBalanceTx(tx, target.id)
    loans.push({ ...loan, lenderName: lender.accountName, toLabel })
  }
  return loans
}

/** Audit entries for loans created by borrowInTx (call after the transaction commits). */
export async function auditLoans(userId: string, loans: any[]) {
  for (const l of loans) {
    await createAuditLog({
      userId,
      action: 'INTERNAL_LOAN_BORROWED',
      entityType: 'InternalLoan',
      entityId: l.id,
      businessId: l.businessId,
      newValues: {
        businessId: l.businessId,
        lenderAccountId: l.lenderAccountId,
        lenderName: l.lenderName,
        borrowerType: l.borrowerType,
        borrowerAccountId: l.borrowerAccountId,
        amount: Number(l.amount),
        requestType: l.requestType,
        requestId: l.requestId,
        requestedBy: l.requestedBy,
        approvedBy: l.approvedBy,
        lenderPaymentId: l.lenderPaymentId,
        borrowerDepositId: l.borrowerDepositId,
        cashBucketEntryId: l.cashBucketEntryId,
      },
    }).catch(e => console.error('MBM-403 audit (borrow):', e))
  }
}

/**
 * The shortfall a new request faces when it is submitted (null = enough).
 * Ordinary accounts are paid from the cash drawer (or EcoCash wallet);
 * pre-funded allocation accounts from their own balance. Never blocks.
 */
export async function shortAtRequest(accountId: string, businessId: string | null, amount: number, channel: string = 'CASH'): Promise<number | null> {
  try {
    if (!businessId || !(amount > 0)) return null
    const preFunded = await getPreFundedAccountIds(prisma, [accountId])
    let available: number
    if (preFunded.has(accountId)) {
      available = (await balancesFor(prisma, [accountId])).get(accountId)!.balance
    } else {
      available = await getCashBucketBalance(prisma, businessId, channel === 'ECOCASH' ? 'ECOCASH' : 'CASH')
    }
    const short = round2(amount - available)
    return short > 0 ? short : null
  } catch (e) {
    console.error('MBM-403 shortAtRequest:', e)
    return null
  }
}

// ── Phase 2: repayment ────────────────────────────────────────────────────────

/**
 * Cash in the drawer that is not already promised: the drawer balance minus
 * cash payments waiting for approval on this business's drawer-paid accounts
 * and cash petty-cash requests not yet approved, and minus the business's
 * drawer float (cash always left in the drawer). Repaying never touches it.
 */
async function spareDrawerCash(db: any, businessId: string): Promise<number> {
  const balance = await getCashBucketBalance(db, businessId, 'CASH')
  const accounts = await db.expenseAccounts.findMany({
    where: { businessId, accountType: { not: 'PERSONAL' } },
    select: { id: true },
  })
  const ids = accounts.map((a: any) => a.id)
  const preFunded = await getPreFundedAccountIds(db, ids)
  const drawerPaid = ids.filter((id: string) => !preFunded.has(id))
  const [waitingPays, waitingPetty] = await Promise.all([
    drawerPaid.length
      ? db.expenseAccountPayments.aggregate({
          where: { expenseAccountId: { in: drawerPaid }, status: { in: ['QUEUED', 'PENDING_APPROVAL'] }, paymentChannel: { not: 'ECOCASH' }, payeeType: { not: 'ACCOUNT_TRANSFER' } },
          _sum: { amount: true },
        })
      : { _sum: { amount: 0 } },
    db.pettyCashRequests.aggregate({
      where: { businessId, status: 'PENDING', paymentChannel: { not: 'ECOCASH' } },
      _sum: { requestedAmount: true },
    }),
  ])
  const biz = await db.businesses.findUnique({ where: { id: businessId }, select: { drawerFloat: true } })
  const float = Number(biz?.drawerFloat ?? 100)
  return round2(balance - float - Number(waitingPays._sum.amount ?? 0) - Number(waitingPetty._sum.requestedAmount ?? 0))
}

export interface RepaymentResult {
  id: string
  loanId: string
  amount: number
  lenderName: string
  fromLabel: string
  remaining: number
}

/**
 * Pays back a business's open internal loans, oldest first, from the
 * borrower's spare money only (drawer: see spareDrawerCash; account: balance
 * minus waiting payments). Part-payments allowed. One transaction, locked per
 * business so two runs at once cannot repay the same money twice.
 */
export async function repayLoansForBusiness(businessId: string, userId: string, method: 'AUTO_EOD' | 'MANUAL'): Promise<RepaymentResult[]> {
  const results: RepaymentResult[] = await prisma.$transaction(async (tx: any) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'mbm403-repay:' + businessId}))`
    const loans = await tx.internalLoans.findMany({
      where: { businessId, status: { in: ['OUTSTANDING', 'PARTIALLY_REPAID'] } },
      orderBy: { borrowedAt: 'asc' },
      include: {
        lenderAccount: { select: { id: true, accountName: true } },
        borrowerAccount: { select: { id: true, accountName: true } },
      },
    })
    if (loans.length === 0) return []

    // Spare money per borrower, reduced as it is used.
    const spare = new Map<string, number>()
    if (loans.some((l: any) => l.borrowerType === 'CASH_BUCKET')) spare.set('CASH_BUCKET', await spareDrawerCash(tx, businessId))
    const accIds = [...new Set(loans.filter((l: any) => l.borrowerType === 'ACCOUNT' && l.borrowerAccountId).map((l: any) => l.borrowerAccountId))] as string[]
    if (accIds.length) {
      const bal = await balancesFor(tx, accIds)
      for (const id of accIds) { const b = bal.get(id)!; spare.set(id, round2(b.balance - b.reserved)) }
    }

    const now = new Date()
    const done: RepaymentResult[] = []
    const touched = new Set<string>()
    for (const loan of loans) {
      const key = loan.borrowerType === 'CASH_BUCKET' ? 'CASH_BUCKET' : loan.borrowerAccountId
      const free = spare.get(key) ?? 0
      const remaining = round2(Number(loan.remainingAmount))
      const amount = round2(Math.min(free, remaining))
      if (!(amount > 0)) continue
      spare.set(key, round2(free - amount))

      const fromLabel = loan.borrowerType === 'CASH_BUCKET' ? 'the cash drawer' : `"${loan.borrowerAccount?.accountName ?? 'account'}"`
      const note = `Repayment of internal loan (${loan.notes ?? 'borrowed ' + loan.borrowedAt.toISOString().slice(0, 10)})`

      const lenderDeposit = await tx.expenseAccountDeposits.create({
        data: {
          expenseAccountId: loan.lenderAccountId,
          sourceType: 'ACCOUNT_TRANSFER',
          amount,
          depositDate: now,
          autoGeneratedNote: `${note} — from ${fromLabel}`,
          createdBy: userId,
        },
      })

      let borrowerPaymentId: string | null = null
      let cashBucketEntryId: string | null = null
      if (loan.borrowerType === 'CASH_BUCKET') {
        const entry = await tx.cashBucketEntry.create({
          data: {
            businessId,
            entryType: 'INTERNAL_LOAN',
            direction: 'OUTFLOW',
            amount,
            paymentChannel: 'CASH',
            referenceType: 'INTERNAL_LOAN_REPAYMENT',
            referenceId: loan.id,
            notes: `Paid back to "${loan.lenderAccount.accountName}" — ${loan.notes ?? 'internal loan'}`,
            entryDate: now,
            createdBy: userId,
          },
        })
        cashBucketEntryId = entry.id
        // MBM-404: the drawer paying it back (setting it aside again) → Sales Balance down
        await salesBalanceForEntryInTx(tx, entry, userId)
      } else {
        const pay = await tx.expenseAccountPayments.create({
          data: {
            expenseAccountId: loan.borrowerAccountId,
            payeeType: 'ACCOUNT_TRANSFER',
            paymentType: 'TRANSFER_OUT',
            amount,
            paymentDate: now,
            notes: `${note} — to "${loan.lenderAccount.accountName}"`,
            status: 'SUBMITTED',
            createdBy: userId,
            submittedBy: userId,
            submittedAt: now,
            isFullPayment: false,
            destinationDepositId: lenderDeposit.id,
          },
        })
        borrowerPaymentId = pay.id
        touched.add(loan.borrowerAccountId)
      }

      const rep = await tx.internalLoanRepayments.create({
        data: { loanId: loan.id, amount, repaidAt: now, method, repaidBy: userId, lenderDepositId: lenderDeposit.id, borrowerPaymentId, cashBucketEntryId },
      })
      const left = round2(remaining - amount)
      await tx.internalLoans.update({
        where: { id: loan.id },
        data: { remainingAmount: left, status: left <= 0 ? 'REPAID' : 'PARTIALLY_REPAID' },
      })
      touched.add(loan.lenderAccountId)
      done.push({ id: rep.id, loanId: loan.id, amount, lenderName: loan.lenderAccount.accountName, fromLabel, remaining: left })
    }
    for (const id of touched) await updateExpenseAccountBalanceTx(tx, id)
    return done
  }, { timeout: 30000 })

  for (const r of results) {
    await createAuditLog({
      userId,
      action: 'INTERNAL_LOAN_REPAID',
      entityType: 'InternalLoan',
      entityId: r.loanId,
      businessId,
      newValues: { repaymentId: r.id, amount: r.amount, method, lenderName: r.lenderName, from: r.fromLabel, remaining: r.remaining },
    }).catch(e => console.error('MBM-403 audit (repay):', e))
  }
  return results
}

/** Days since a loan was taken (whole days). */
export const loanAgeDays = (borrowedAt: Date | string) =>
  Math.floor((Date.now() - new Date(borrowedAt).getTime()) / 86400000)

/**
 * Loans still open 14+ days: one notification per loan (grouped, so a daily
 * repeat refreshes it rather than piling up) to the approver and the
 * business's owners.
 */
export async function notifyOverdueLoans(businessId: string): Promise<void> {
  try {
    const { emitGroupedNotification } = await import('@/lib/notifications/notification-emitter')
    const cutoff = new Date(Date.now() - 14 * 86400000)
    const loans = await prisma.internalLoans.findMany({
      where: { businessId, status: { in: ['OUTSTANDING', 'PARTIALLY_REPAID'] }, borrowedAt: { lte: cutoff } },
      include: { lenderAccount: { select: { accountName: true } }, business: { select: { name: true } } },
    })
    if (loans.length === 0) return
    const owners = await prisma.businessMemberships.findMany({
      where: { businessId, isActive: true, role: 'business-owner' },
      select: { userId: true },
    })
    for (const l of loans as any[]) {
      const userIds = [...new Set([l.approvedBy, ...owners.map(o => o.userId)].filter(Boolean))]
      for (const userId of userIds) {
        await emitGroupedNotification({
          userId,
          type: 'LOAN_OVERDUE',
          title: 'Internal loan not repaid for 14+ days',
          message: `${l.business?.name ?? 'Business'}: $${Number(l.remainingAmount).toFixed(2)} still owed to "${l.lenderAccount.accountName}" (${loanAgeDays(l.borrowedAt)} days)`,
          linkUrl: `/expense-accounts/reports/internal-loans`,
          metadata: { internalLoanId: l.id, businessId },
          groupKey: `internal-loan-overdue:${l.id}`,
        })
      }
    }
  } catch (e) {
    console.error('MBM-403 notifyOverdueLoans:', e)
  }
}
