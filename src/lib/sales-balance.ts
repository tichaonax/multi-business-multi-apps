/**
 * MBM-404: "Sales Balance" (business account) follows the cash drawer.
 *
 * Since 2026-03 approvals take money out of the cash drawer (cash_bucket_entries)
 * and never touched the business account, so Sales Balance stayed too high.
 * Every drawer payment / return now writes a matching business_transactions row
 * (referenceType DRAWER_PAYMENT, referenceId = the drawer entry), so it can never
 * be written twice, and the one-time correction can find what is missing.
 *
 * Never blocks: Sales Balance may go below zero (it is a record, not a gate).
 */
import { prisma } from '@/lib/prisma'

export const DRAWER_PAYMENT_REF = 'DRAWER_PAYMENT'
const LEGACY_APPROVAL_CUTOFF = new Date('2026-03-14T00:00:00Z')

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Drawer movements that change Sales Balance, by entry type.
 * OUTFLOW → Sales Balance down; INFLOW → up.
 *   PAYMENT_APPROVAL  expense / loan repayment paid from the drawer
 *   PETTY_CASH        petty cash handed out (cash or EcoCash)
 *   PETTY_CASH_RETURN petty cash handed back
 * Not PAYROLL_FUNDING: it is a hold that is cleared (soft-deleted) when the payroll
 * period is approved, and the EOD contribution debits Sales Balance itself.
 *   INTERNAL_LOAN     MBM-403: rent/allocation money lent into the drawer (in), paid back (out)
 */
export const SALES_BALANCE_ENTRY_TYPES = ['PAYMENT_APPROVAL', 'PETTY_CASH', 'PETTY_CASH_RETURN', 'INTERNAL_LOAN']

/** Older code that already wrote a Sales Balance row for this kind of entry (matched by amount + time). */
export function legacyRefFor(entryType: string): string | null {
  if (entryType === 'PETTY_CASH') return 'PETTY_CASH'
  if (entryType === 'PETTY_CASH_RETURN') return 'PETTY_CASH_RETURN'
  if (entryType === 'PAYMENT_APPROVAL') return 'EXPENSE_DEPOSIT'
  return null
}

export interface DrawerMovement {
  businessId: string
  cashBucketEntryId: string
  amount: number
  direction: 'INFLOW' | 'OUTFLOW'
  description: string
  userId: string
  createdAt?: Date
}

/**
 * Writes the Sales Balance row for one drawer entry, inside the caller's
 * transaction. Does nothing if the business has no account yet or the row
 * already exists.
 */
export async function recordDrawerMovementInTx(tx: any, m: DrawerMovement): Promise<boolean> {
  const amount = round2(Number(m.amount))
  if (!(amount > 0)) return false
  const exists = await tx.businessTransactions.findFirst({
    where: { referenceType: DRAWER_PAYMENT_REF, referenceId: m.cashBucketEntryId },
    select: { id: true },
  })
  if (exists) return false
  const account = await tx.businessAccounts.findUnique({ where: { businessId: m.businessId }, select: { balance: true } })
  if (!account) return false
  const signed = m.direction === 'OUTFLOW' ? -amount : amount
  await tx.businessAccounts.update({
    where: { businessId: m.businessId },
    data: { balance: { increment: signed }, updatedAt: new Date() },
  })
  await tx.businessTransactions.create({
    data: {
      businessId: m.businessId,
      type: m.direction === 'OUTFLOW' ? 'DEBIT' : 'CREDIT',
      amount: signed,
      description: m.description.slice(0, 250),
      balanceAfter: round2(Number(account.balance) + signed),
      createdBy: m.userId,
      referenceType: DRAWER_PAYMENT_REF,
      referenceId: m.cashBucketEntryId,
      ...(m.createdAt ? { createdAt: m.createdAt } : {}),
    },
  })
  return true
}

/**
 * Convenience for code that just created a drawer entry: pass the created row.
 * Only entry types in SALES_BALANCE_ENTRY_TYPES change Sales Balance.
 */
export async function salesBalanceForEntryInTx(tx: any, entry: { id: string; businessId: string; entryType: string; direction: string; amount: any; notes?: string | null }, userId: string) {
  if (!SALES_BALANCE_ENTRY_TYPES.includes(entry.entryType)) return false
  return recordDrawerMovementInTx(tx, {
    businessId: entry.businessId,
    cashBucketEntryId: entry.id,
    amount: Number(entry.amount),
    direction: entry.direction === 'INFLOW' ? 'INFLOW' : 'OUTFLOW',
    description: describe(entry.entryType, entry.direction, entry.notes),
    userId,
  })
}

export function describe(entryType: string, direction: string, notes?: string | null) {
  const label: Record<string, string> = {
    PAYMENT_APPROVAL: 'Paid from cash drawer',
    PETTY_CASH: 'Petty cash handed out',
    PETTY_CASH_RETURN: 'Petty cash handed back',
    INTERNAL_LOAN: direction === 'INFLOW' ? 'Borrowed into cash drawer (internal loan)' : 'Cash drawer paid back internal loan',
  }
  return `${label[entryType] ?? entryType}${notes ? ` — ${notes}` : ''}`
}

// ── One-time correction ───────────────────────────────────────────────────────

export interface MissingEntry {
  id: string
  entryType: string
  direction: 'INFLOW' | 'OUTFLOW'
  channel: string
  amount: number
  signed: number
  entryDate: Date
  createdAt: Date
  notes: string | null
  referenceType: string | null
  description: string
}

export interface BusinessCorrection {
  businessId: string
  businessName: string
  salesBalanceNow: number
  salesBalanceAfter: number
  paidOut: number
  cameBack: number
  since: Date | null // last "Manual balance correction" of Sales Balance (entries before it are left out)
  alreadyCounted: number
  entries: MissingEntry[]
}

/** True balance from the transaction history (same sum as getBusinessBalance). */
async function salesBalanceOf(db: any, businessId: string): Promise<number> {
  const rows: Array<{ bal: string }> = await db.$queryRaw`
    SELECT COALESCE(SUM(CASE WHEN type IN ('deposit','transfer','loan_received','CREDIT') THEN ABS(amount) ELSE 0 END), 0)
         - COALESCE(SUM(CASE WHEN type IN ('withdrawal','loan_disbursement','loan_payment','DEBIT') THEN ABS(amount) ELSE 0 END), 0) AS bal
    FROM business_transactions WHERE "businessId" = ${businessId}`
  return round2(Number(rows[0]?.bal ?? 0))
}

/**
 * Past drawer payments / returns that never reached Sales Balance.
 * Left out: entries before the business's last "Manual balance correction" (that set
 * Sales Balance by hand), entries with a DRAWER_PAYMENT row, and entries that older
 * code already matched (same kind, same amount, written within 5 minutes).
 */
export async function findMissingDrawerMovements(db: any = prisma, businessId?: string): Promise<BusinessCorrection[]> {
  const businesses = await db.businesses.findMany({
    where: businessId ? { id: businessId } : {},
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  })

  const out: BusinessCorrection[] = []
  for (const b of businesses) {
    const hasAccount = await db.businessAccounts.findUnique({ where: { businessId: b.id }, select: { id: true } })
    if (!hasAccount) continue
    const lastManual = await db.businessTransactions.findFirst({
      where: { businessId: b.id, referenceType: null, description: 'Manual balance correction' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    const since: Date | null = lastManual?.createdAt ?? null
    const entries = await db.cashBucketEntry.findMany({
      where: {
        businessId: b.id,
        deletedAt: null,
        entryType: { in: SALES_BALANCE_ENTRY_TYPES },
        ...(since ? { createdAt: { gt: since } } : {}),
      },
      orderBy: { entryDate: 'asc' },
      select: { id: true, entryType: true, direction: true, paymentChannel: true, amount: true, entryDate: true, createdAt: true, notes: true, referenceType: true },
    })
    if (entries.length === 0) continue

    const done = await db.businessTransactions.findMany({
      where: { businessId: b.id, referenceType: DRAWER_PAYMENT_REF, referenceId: { in: entries.map((e: any) => e.id) } },
      select: { referenceId: true },
    })
    const doneIds = new Set(done.map((d: any) => d.referenceId))
    // Older code's rows, used once each.
    const legacy = await db.businessTransactions.findMany({
      where: { businessId: b.id, referenceType: { in: ['PETTY_CASH', 'PETTY_CASH_RETURN', 'EXPENSE_DEPOSIT'] } },
      select: { id: true, referenceType: true, amount: true, createdAt: true },
    })
    const used = new Set<string>()

    const missing: MissingEntry[] = []
    let alreadyCounted = 0
    for (const e of entries) {
      if (doneIds.has(e.id)) continue
      const amount = round2(Number(e.amount))
      if (!(amount > 0)) continue
      // Rows older code already wrote (early petty cash, pre-March approvals).
      // Batch approvals stopped debiting Sales Balance on 2026-03-13 (80ed8141); only match
      // PAYMENT_APPROVAL entries from before then, so an unrelated same-amount debit can't hide one.
      const ref = e.entryType === 'PAYMENT_APPROVAL' && new Date(e.createdAt) >= LEGACY_APPROVAL_CUTOFF ? null : legacyRefFor(e.entryType)
      const match = ref
        ? legacy.find((t: any) => !used.has(t.id) && t.referenceType === ref && Math.abs(Math.abs(Number(t.amount)) - amount) < 0.005 && Math.abs(new Date(t.createdAt).getTime() - new Date(e.createdAt).getTime()) < 5 * 60 * 1000)
        : null
      if (match) { used.add(match.id); alreadyCounted++; continue }
      const direction = e.direction === 'INFLOW' ? 'INFLOW' : 'OUTFLOW'
      missing.push({
        id: e.id,
        entryType: e.entryType,
        direction,
        channel: e.paymentChannel,
        amount,
        signed: direction === 'OUTFLOW' ? -amount : amount,
        entryDate: e.entryDate,
        createdAt: e.createdAt,
        notes: e.notes,
        referenceType: e.referenceType,
        description: describe(e.entryType, direction, e.notes),
      })
    }
    if (missing.length === 0) continue
    const now = await salesBalanceOf(db, b.id)
    const paidOut = round2(missing.filter(m => m.direction === 'OUTFLOW').reduce((s, m) => s + m.amount, 0))
    const cameBack = round2(missing.filter(m => m.direction === 'INFLOW').reduce((s, m) => s + m.amount, 0))
    out.push({
      businessId: b.id,
      businessName: b.name,
      salesBalanceNow: now,
      salesBalanceAfter: round2(now - paidOut + cameBack),
      paidOut,
      cameBack,
      since,
      alreadyCounted,
      entries: missing,
    })
  }
  return out
}
