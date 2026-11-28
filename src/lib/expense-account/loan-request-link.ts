// MBM-361: the business-loan request behind a loan. The request normally
// points at its loan (ComboPaymentRequests.outgoingLoanId), but that's one
// loan per request — when a request ends up paid through a second loan (e.g.
// data merged by a backup restore) the second loan has no link back. Every
// payment a loan made for an item is still tied to its item
// (ComboPaymentRequestItems.generatedPaymentId) and names the loan in its
// notes — 'Combo request "…" (loan OL-2026-374993): Petrol' — so the request
// is found from those payments.
import { prisma } from '@/lib/prisma'

export interface LoanRequestRef { id: string; title: string }

/** loanNumber → the request whose items that loan paid (on the given accounts) */
export async function requestsForLoanNumbers(loanNumbers: string[], accountIds: string[]): Promise<Map<string, LoanRequestRef>> {
  const out = new Map<string, LoanRequestRef>()
  const numbers = [...new Set(loanNumbers.filter(Boolean))]
  if (numbers.length === 0 || accountIds.length === 0) return out
  const items = await prisma.comboPaymentRequestItems.findMany({
    where: {
      generatedPayment: {
        expenseAccountId: { in: [...new Set(accountIds)] },
        OR: numbers.map(n => ({ notes: { contains: `(loan ${n})` } })),
      },
    },
    select: { request: { select: { id: true, title: true } }, generatedPayment: { select: { notes: true } } },
  })
  for (const it of items) {
    const n = loanNumberInNotes(it.generatedPayment?.notes)
    if (n && !out.has(n)) out.set(n, it.request)
  }
  return out
}

/** The loan number a loan-paid item's payment names in its notes */
export function loanNumberInNotes(notes: string | null | undefined): string | null {
  return notes?.match(/\(loan ([A-Z]+-\d{4}-\d+)\)/)?.[1] ?? null
}
