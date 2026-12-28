import { syncPaymentVehicleCosts } from '@/lib/vehicles/payment-vehicle-cost'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { salesBalanceForEntryInTx } from '@/lib/sales-balance'
import { getServerUser } from '@/lib/get-server-user'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { updateExpenseAccountBalanceTx, calculateExpenseAccountBalance } from '@/lib/expense-account-utils'
import { emitNotification } from '@/lib/notifications/notification-emitter'
import { getCashBucketBalance, getLendableAccounts, fundsShortBody, checkBorrowPlan, borrowInTx, auditLoans, type Shortfall, type BorrowLine } from '@/lib/internal-loans'

/**
 * POST /api/eod-payment-batches/[batchId]/review
 * Cashier submits the EOD batch review — approves or rejects each payment.
 *
 * Body: { approvedPaymentIds: string[], rejectedPaymentIds: string[], notes?: string }
 *
 * For APPROVED items (atomic):
 *   - status → APPROVED
 *   - Cash bucket debited (sum of approved amounts)
 *   - ExpenseAccountDeposit created per expense account
 *   - PaymentBatchSubmissions record created per expense account
 *   - Expense account balances recalculated
 *
 * For REJECTED items:
 *   - status → QUEUED, eodBatchId cleared (re-enters queue for next EOD)
 *
 * EODPaymentBatch updated: REVIEWED, counts, totalApproved
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ batchId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const permissions = getEffectivePermissions(user)
    if (!permissions.canSubmitPaymentBatch && user.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { batchId } = await params
    const body = await request.json()
    const {
      approvedPaymentIds = [],
      rejectedPaymentIds = [],
      notes,
      globalRejectionReason,
      rejectionReasons = {},
    }: {
      approvedPaymentIds: string[]
      rejectedPaymentIds: string[]
      notes?: string
      globalRejectionReason?: string
      rejectionReasons?: Record<string, string>
    } = body

    if (approvedPaymentIds.length === 0 && rejectedPaymentIds.length === 0) {
      return NextResponse.json({ error: 'No payment IDs provided' }, { status: 400 })
    }

    const batch = await prisma.eODPaymentBatch.findUnique({
      where: { id: batchId },
      include: { business: { select: { id: true, name: true } } },
    })

    if (!batch) return NextResponse.json({ error: 'Batch not found' }, { status: 404 })
    if (batch.status !== 'PENDING_REVIEW') {
      return NextResponse.json(
        { error: `Batch is already ${batch.status} and cannot be reviewed again` },
        { status: 400 }
      )
    }

    // Load all payments that belong to this batch
    const allIds = [...approvedPaymentIds, ...rejectedPaymentIds]
    const payments = await prisma.expenseAccountPayments.findMany({
      where: { id: { in: allIds }, eodBatchId: batchId },
      include: {
        expenseAccount: { select: { id: true, accountName: true, businessId: true } },
        payeeUser: { select: { id: true, name: true, email: true } },
        payeeEmployee: { select: { id: true, fullName: true, phone: true } },
        payeePerson: { select: { id: true, fullName: true, phone: true } },
        payeeBusiness: { select: { id: true, name: true, phone: true } },
        payeeSupplier: { select: { id: true, name: true, phone: true, contactPerson: true } },
        category: { select: { id: true, name: true, emoji: true } },
        subcategory: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
      },
    })

    const foundIds = payments.map((p) => p.id)
    const missing = allIds.filter((id) => !foundIds.includes(id))
    if (missing.length > 0) {
      return NextResponse.json(
        { error: `Some payments not found in this batch: ${missing.join(', ')}` },
        { status: 400 }
      )
    }

    const approvedPayments = payments.filter((p) => approvedPaymentIds.includes(p.id))
    const rejectedPayments = payments.filter((p) => rejectedPaymentIds.includes(p.id))
    const totalApproved = approvedPayments.reduce((s, p) => s + Number(p.amount), 0)

    // Split approved payments by channel
    const cashApproved = approvedPayments.filter((p) => (p as any).paymentChannel !== 'ECOCASH')
    const ecocashApproved = approvedPayments.filter((p) => (p as any).paymentChannel === 'ECOCASH')
    const totalCashApproved = cashApproved.reduce((s, p) => s + Number(p.amount), 0)

    // Determine which cash accounts are pre-funded via EOD (EOD_AUTO_DEPOSIT or EOD_RENT_TRANSFER).
    // Pre-funded accounts: the expense account balance was built up daily via EOD deposits from the
    // business account. At approval: the expense account balance is the source of truth — the cash
    // bucket is NOT checked or debited for these accounts (the money flowed Business Account →
    // Expense Account, not through the cash bucket).
    const preFundedAccountIds = new Set<string>()
    if (cashApproved.length > 0) {
      const byCashAccountIds = [...new Set(cashApproved.map(p => p.expenseAccountId))]
      for (const accountId of byCashAccountIds) {
        const eodAgg = await prisma.expenseAccountDeposits.aggregate({
          where: { expenseAccountId: accountId, sourceType: { in: ['EOD_AUTO_DEPOSIT', 'EOD_RENT_TRANSFER'] } },
          _sum: { amount: true },
        })
        if (Number(eodAgg._sum.amount ?? 0) > 0) {
          preFundedAccountIds.add(accountId)
        }
      }
    }

    // Non-pre-funded cash payments are settled from the physical cash bucket.
    // Pre-funded payments (rent, auto-deposit) are settled from their expense account balance.
    const nonPreFundedCashApproved = cashApproved.filter(p => !preFundedAccountIds.has(p.expenseAccountId))
    const totalNonPreFundedCash = nonPreFundedCashApproved.reduce((s, p) => s + Number(p.amount), 0)

    // MBM-403: a shortfall (cash drawer, or a pre-funded account's own balance) no longer
    // only fails: the approver may cover it by borrowing from the business's other accounts.
    const shortfalls: Shortfall[] = []

    // MBM-403: a paper (back-dated) expense was paid back then, often from the rent /
    // allocation money. "Paid from" an account records that as a loan from it, so the
    // drawer does not pay a second time (loan in + payment out of the drawer = 0).
    const paidFrom: Record<string, string> = body.paidFrom && typeof body.paidFrom === 'object' ? body.paidFrom : {}
    const paidFromLines: BorrowLine[] = []
    for (const [paymentId, fromAccountId] of Object.entries(paidFrom)) {
      if (!fromAccountId) continue
      const p: any = approvedPayments.find(x => x.id === paymentId)
      if (!p) continue // not approved in this review: ignore
      if (!p.isBackdated || p.paymentChannel === 'ECOCASH' || preFundedAccountIds.has(p.expenseAccountId)) {
        return NextResponse.json({ error: '"Paid from" is only for paper (back-dated) cash expenses' }, { status: 400 })
      }
      const day = new Date(p.paymentDate).toISOString().split('T')[0]
      paidFromLines.push({ fromAccountId, amount: Number(p.amount), toAccountId: null, note: `paper expense dated ${day} (paid from this account)` })
    }
    const paidFromTotal = Math.round(paidFromLines.reduce((t, l) => t + l.amount, 0) * 100) / 100

    // Verify sufficient CASH bucket balance (only for non-pre-funded cash payments)
    if (nonPreFundedCashApproved.length > 0) {
      const bucketBalance = Math.round((await getCashBucketBalance(prisma, batch.businessId, 'CASH') + paidFromTotal) * 100) / 100
      if (bucketBalance < totalNonPreFundedCash) {
        shortfalls.push({
          toAccountId: null,
          label: `💵 Cash drawer (${batch.business?.name ?? 'this business'})` + (paidFromTotal > 0 ? ` incl. $${paidFromTotal.toFixed(2)} paid from accounts` : ''),
          available: bucketBalance,
          required: totalNonPreFundedCash,
          short: Math.round((totalNonPreFundedCash - bucketBalance) * 100) / 100,
        })
      }
    }

    // Verify sufficient expense account balance for pre-funded accounts.
    // The expense account balance is the bookkeeping record of how much was set aside.
    for (const accountId of preFundedAccountIds) {
      const balance = await calculateExpenseAccountBalance(accountId)
      const accountPayments = cashApproved.filter(p => p.expenseAccountId === accountId)
      const required = accountPayments.reduce((s, p) => s + Number(p.amount), 0)
      const accountName = (accountPayments[0] as any)?.expenseAccount?.accountName ?? 'Account'
      if (balance < required) {
        shortfalls.push({
          toAccountId: accountId,
          label: `"${accountName}"`,
          available: balance,
          required,
          short: Math.round((required - balance) * 100) / 100,
        })
      }
    }

    let borrowPlan: BorrowLine[] = []
    if (shortfalls.length > 0 || paidFromLines.length > 0) {
      const canBorrow = user.role === 'admin' || !!getEffectivePermissions(user, batch.businessId).canApproveInternalBorrowing
      if (paidFromLines.length > 0 && !canBorrow) {
        return NextResponse.json({ error: 'You do not have permission to borrow between accounts ("Paid from")' }, { status: 403 })
      }
      const paidAccountIds = [...new Set(approvedPayments.map(p => p.expenseAccountId))]
      const allLenders = await getLendableAccounts(prisma, batch.businessId, paidAccountIds)
      const paidFromError = checkBorrowPlan(paidFromLines, [{ toAccountId: null, label: 'Paid from', available: 0, required: paidFromTotal, short: paidFromTotal }], allLenders)
      if (paidFromLines.length > 0 && paidFromError) {
        return NextResponse.json({ error: `"Paid from": ${paidFromError}` }, { status: 400 })
      }
      // What each account still has free after the "Paid from" amounts
      const lenders = allLenders
        .map(l => ({ ...l, available: Math.round((l.available - paidFromLines.filter(x => x.fromAccountId === l.id).reduce((t, x) => t + x.amount, 0)) * 100) / 100 }))
        .filter(l => l.available > 0)
      if (shortfalls.length === 0) {
        borrowPlan = paidFromLines
      } else {
        const plan: BorrowLine[] = Array.isArray(body.borrow) ? body.borrow : []
        if (plan.length === 0) {
          const detail = shortfalls.map(s => `${s.label}: available $${s.available.toFixed(2)}, required $${s.required.toFixed(2)}`).join('; ')
          return NextResponse.json(
            fundsShortBody(shortfalls, canBorrow ? lenders : [], canBorrow,
              `Insufficient funds — ${detail}.` + (canBorrow && lenders.length > 0 ? ' You can cover it from this business\'s other accounts.' : '')),
            { status: 409 }
          )
        }
        if (!canBorrow) {
          return NextResponse.json({ error: 'You do not have permission to borrow between accounts' }, { status: 403 })
        }
        const planError = checkBorrowPlan(plan, shortfalls, lenders)
        if (planError) return NextResponse.json(fundsShortBody(shortfalls, lenders, true, planError), { status: 409 })
        borrowPlan = [...paidFromLines, ...plan.map(l => ({ fromAccountId: l.fromAccountId, amount: Number(l.amount), toAccountId: l.toAccountId ?? null }))]
      }
    }

    // Verify sufficient EcoCash wallet balance (debit happens at Mark as Sent, but check now to prevent approval of undeliverable payments)
    if (ecocashApproved.length > 0) {
      const totalEcocashApproved = ecocashApproved.reduce((s, p) => s + Number(p.amount), 0)
      const ecocashRows = await prisma.cashBucketEntry.groupBy({
        by: ['direction'],
        where: { businessId: batch.businessId, paymentChannel: 'ECOCASH' },
        _sum: { amount: true },
      })
      const ecocashInflow = Number(ecocashRows.find(r => r.direction === 'INFLOW')?._sum.amount ?? 0)
      const ecocashOutflow = Number(ecocashRows.find(r => r.direction === 'OUTFLOW')?._sum.amount ?? 0)
      const ecocashBalance = ecocashInflow - ecocashOutflow
      if (ecocashBalance < totalEcocashApproved) {
        return NextResponse.json(
          { error: `Insufficient 📱 EcoCash wallet for ${batch.business?.name ?? 'this business'}. Available: $${ecocashBalance.toFixed(2)}, Required: $${totalEcocashApproved.toFixed(2)}. Top up EcoCash wallet first.` },
          { status: 400 }
        )
      }
    }

    const now = new Date()

    let loans: any[] = []
    const result = await prisma.$transaction(async (tx: any) => {
      const batchSubmissions: { id: string; expenseAccountId: string; totalAmount: number }[] = []

      // MBM-403: move the borrowed money first, so the approval below has what it needs
      if (borrowPlan.length > 0) {
        const eodDay = batch.eodDate ? new Date(batch.eodDate).toISOString().split('T')[0] : ''
        const requesters = [...new Set(approvedPayments.map(p => p.createdBy))]
        loans = await borrowInTx(tx, borrowPlan, {
          businessId: batch.businessId,
          requestType: 'EOD_BATCH',
          requestId: batchId,
          requestedBy: requesters.length === 1 ? requesters[0] : null,
          approvedBy: user.id,
          note: `EOD payment batch ${eodDay}`.trim(),
        })
      }

      if (approvedPayments.length > 0) {
        // Debit cash bucket for non-pre-funded CASH payments only.
        // Pre-funded (rent, auto-deposit) payments skip the bucket — their balance is in the expense account.
        // EcoCash payments are only approved here — CashBucketEntry is created when "Mark as Sent" later.
        if (nonPreFundedCashApproved.length > 0) {
          const drawerOut = await tx.cashBucketEntry.create({
            data: {
              businessId: batch.businessId,
              entryType: 'PAYMENT_APPROVAL',
              direction: 'OUTFLOW',
              amount: totalNonPreFundedCash,
              paymentChannel: 'CASH',
              referenceType: 'EOD_BATCH',
              referenceId: batchId,
              notes: `${nonPreFundedCashApproved.length} cash payment(s) approved`,
              entryDate: now,
              createdBy: user.id,
            },
          })
          await salesBalanceForEntryInTx(tx, drawerOut, user.id) // MBM-404: Sales Balance follows the drawer
        }

        // For CASH payments: create deposit + PaymentBatchSubmissions per expense account
        const byCashAccount = new Map<string, typeof cashApproved>()
        for (const p of cashApproved) {
          const acc = byCashAccount.get(p.expenseAccountId) ?? []
          acc.push(p)
          byCashAccount.set(p.expenseAccountId, acc)
        }

        for (const [accountId, accountPayments] of byCashAccount) {
          const accountTotal = accountPayments.reduce((s, p) => s + Number(p.amount), 0)
          const isPreFunded = preFundedAccountIds.has(accountId)

          // For non-pre-funded accounts: create a BUSINESS deposit (ad-hoc flow).
          // For pre-funded accounts (EOD-funded): skip — balance was already built up via
          // daily EOD deposits. Creating another deposit here would double-fund the account,
          // causing the balance to not decrease after the payment is marked SUBMITTED.
          let depositId: string | null = null
          if (!isPreFunded) {
            const deposit = await tx.expenseAccountDeposits.create({
              data: {
                expenseAccountId: accountId,
                sourceType: 'BUSINESS',
                sourceBusinessId: batch.businessId,
                amount: accountTotal,
                depositDate: now,
                autoGeneratedNote: `EOD batch approval ${now.toISOString().split('T')[0]}`,
                createdBy: user.id,
              },
            })
            depositId = deposit.id
          }

          const batchSub = await tx.paymentBatchSubmissions.create({
            data: {
              businessId: batch.businessId,
              expenseAccountId: accountId,
              submittedBy: user.id,
              submittedAt: now,
              totalAmount: accountTotal,
              depositId: depositId,
              paymentCount: accountPayments.length,
              notes: notes?.trim() || null,
            },
          })

          batchSubmissions.push({ id: batchSub.id, expenseAccountId: accountId, totalAmount: accountTotal })

          for (const p of accountPayments) {
            await tx.expenseAccountPayments.update({
              where: { id: p.id },
              data: { status: 'APPROVED', batchSubmissionId: batchSub.id },
            })
          }

          await updateExpenseAccountBalanceTx(tx, accountId)
        }

        // For ECOCASH payments: just mark APPROVED — no deposit or bucket entry yet.
        // Funds are sent via EcoCash separately; "Mark as Sent" creates deposit + CashBucketEntry.
        for (const p of ecocashApproved) {
          await tx.expenseAccountPayments.update({
            where: { id: p.id },
            data: { status: 'APPROVED' },
          })
        }
      }

      // Rejected payments: set REJECTED status so the requester must explicitly act.
      // Each payment gets the per-item reason if provided, falling back to the global reason.
      if (rejectedPayments.length > 0) {
        for (const p of rejectedPayments) {
          const reason = rejectionReasons[p.id]?.trim() || globalRejectionReason?.trim() || null
          await tx.expenseAccountPayments.update({
            where: { id: p.id },
            data: {
              status: 'REJECTED',
              eodBatchId: null,
              rejectedBy: user.id,
              rejectedAt: now,
              rejectionReason: reason,
            },
          })
        }
      }

      // Deferred payments: any PENDING_APPROVAL payments in this batch not explicitly decided
      // go back to QUEUED so they re-enter the queue for the next EOD cycle.
      const decidedIds = [...approvedPaymentIds, ...rejectedPaymentIds]
      const deferred = await tx.expenseAccountPayments.updateMany({
        where: {
          eodBatchId: batchId,
          status: 'PENDING_APPROVAL',
          ...(decidedIds.length > 0 ? { id: { notIn: decidedIds } } : {}),
        },
        data: { status: 'QUEUED', eodBatchId: null },
      })
      const deferredCount = deferred.count

      // MBM-347: approved vehicle costs go to Vehicle Management; rejected ones don't
      await syncPaymentVehicleCosts(tx, decidedIds)

      // Update EOD batch status
      await tx.eODPaymentBatch.update({
        where: { id: batchId },
        data: {
          status: 'REVIEWED',
          reviewedBy: user.id,
          reviewedAt: now,
          approvedCount: approvedPayments.length,
          rejectedCount: rejectedPayments.length,
          totalApproved: totalApproved > 0 ? totalApproved : null,
          notes: [notes?.trim(), deferredCount > 0 ? `${deferredCount} deferred to next EOD` : null].filter(Boolean).join(' | ') || null,
        },
      })

      return { batchSubmissions, totalApproved, approvedCount: approvedPayments.length, deferredCount }
    }, { timeout: 30000 })

    if (loans.length > 0) await auditLoans(user.id, loans)

    // Propagate APPROVED status to any linked supplier payment requests (non-blocking)
    if (approvedPaymentIds.length > 0) {
      prisma.supplierPaymentRequests.updateMany({
        where: { linkedPaymentId: { in: approvedPaymentIds }, status: 'QUEUED' },
        data: { status: 'APPROVED' },
      }).catch(() => { /* non-critical */ })
    }

    // Notify payment requesters of approved/rejected outcomes (per-user so each sees only their payments)
    const resolvePayeeName = (p: any) =>
      p.payeeUser?.name ?? p.payeeEmployee?.fullName ?? p.payeePerson?.fullName ?? p.payeeBusiness?.name ?? p.payeeSupplier?.name ?? null

    const buildPaymentLine = (p: any) => {
      const payee = resolvePayeeName(p)
      const cat = p.category?.name || null
      const note = p.notes?.trim() || null
      const channel = (p as any).paymentChannel === 'ECOCASH' ? '📱 EcoCash' : '💵 Cash'
      const urgent = (p as any).priority === 'URGENT' ? '🚨 ' : ''
      const detail = [payee, cat, note].filter(Boolean).join(' · ')
      return `${urgent}$${Number(p.amount).toFixed(2)} ${detail ? `— ${detail} ` : ''}[${channel}]`
    }

    try {
      if (approvedPayments.length > 0) {
        const byUser = approvedPayments.reduce((acc, p) => {
          const uid = p.creator?.id; if (!uid) return acc
          ;(acc[uid] = acc[uid] || []).push(p); return acc
        }, {} as Record<string, any[]>)
        for (const [uid, payments] of Object.entries(byUser)) {
          const total = payments.reduce((s, p) => s + Number(p.amount), 0)
          const preview = payments.length === 1
            ? buildPaymentLine(payments[0])
            : `$${total.toFixed(2)} total — ${payments.slice(0, 3).map(p => `${resolvePayeeName(p) ?? '?'} ($${Number(p.amount).toFixed(2)})`).join(', ')}${payments.length > 3 ? ` +${payments.length - 3} more` : ''}`
          await emitNotification({
            userIds: [uid],
            type: 'PAYMENT_APPROVED',
            title: 'Payment Approved',
            message: `Approved by ${user.name} — ${preview}`,
            linkUrl: '/expense-accounts/my-payments',
          })
        }
      }
      if (rejectedPayments.length > 0) {
        const byUser = rejectedPayments.reduce((acc, p) => {
          const uid = p.creator?.id; if (!uid) return acc
          ;(acc[uid] = acc[uid] || []).push(p); return acc
        }, {} as Record<string, any[]>)
        for (const [uid, payments] of Object.entries(byUser)) {
          const preview = payments.length === 1
            ? buildPaymentLine(payments[0])
            : `${payments.slice(0, 3).map(p => `${resolvePayeeName(p) ?? '?'} ($${Number(p.amount).toFixed(2)})`).join(', ')}${payments.length > 3 ? ` +${payments.length - 3} more` : ''}`
          await emitNotification({
            userIds: [uid],
            type: 'PAYMENT_REJECTED',
            title: 'Payment Returned to Queue',
            message: `Returned by ${user.name} — ${preview}`,
            linkUrl: '/expense-accounts/my-payments?tab=rejected',
          })
        }
      }
    } catch { /* non-critical */ }

    // Build print data
    const printData = {
      batchId,
      businessName: batch.business?.name ?? '',
      cashierName: user.name,
      reviewedAt: now.toISOString(),
      totalApproved: result.totalApproved,
      approvedCount: result.approvedCount,
      rejectedCount: rejectedPayments.length,
      payments: approvedPayments.map((p) => {
        const payeeName =
          p.payeeUser?.name ??
          p.payeeEmployee?.fullName ??
          p.payeePerson?.fullName ??
          p.payeeBusiness?.name ??
          (p.payeeSupplier as any)?.name ??
          '—'
        const payeePhone =
          p.payeeEmployee?.phone ??
          p.payeePerson?.phone ??
          p.payeeBusiness?.phone ??
          (p.payeeSupplier as any)?.phone ??
          p.payeeUser?.email ??
          null
        const payeeContact = (p.payeeSupplier as any)?.contactPerson ?? null
        return {
          id: p.id,
          adHoc: p.adHoc,
          payeeName,
          payeePhone,
          payeeContact,
          categoryName: p.category ? `${p.category.emoji ?? ''} ${p.category.name}`.trim() : '—',
          amount: Number(p.amount),
          notes: p.notes,
          requestedBy: p.creator?.name ?? '—',
          expenseAccount: p.expenseAccount?.accountName ?? '—',
        }
      }),
    }

    return NextResponse.json({
      success: true,
      message: `Review submitted: ${result.approvedCount} approved, ${rejectedPayments.length} rejected${result.deferredCount > 0 ? `, ${result.deferredCount} deferred to next EOD` : ''}${loans.length > 0 ? `. Borrowed: ${loans.map(l => `$${Number(l.amount).toFixed(2)} from "${l.lenderName}"`).join(', ')}` : ''}`,
      data: { printData, loans: loans.map(l => ({ id: l.id, amount: Number(l.amount), lenderName: l.lenderName, toLabel: l.toLabel })) },
    })
  } catch (error) {
    console.error('Error submitting EOD batch review:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to submit review' },
      { status: 500 }
    )
  }
}
