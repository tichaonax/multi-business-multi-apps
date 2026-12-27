'use client'
export const dynamic = 'force-dynamic'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { ContentLayout } from '@/components/layout/content-layout'
import { useToastContext } from '@/components/ui/toast'
import { generatePaymentBatchVoucher } from '@/lib/pdf-utils'
import { ExpensePaymentVoucherModal, PaymentSummary } from '@/components/expense-account/expense-payment-voucher-modal'
import { FundsShortPanel, type FundsShortData, type BorrowPlanLine } from '@/components/expense-account/funds-short-panel'

interface CashBucketAllocation { accountName: string; amount: number }
interface CashBucketBreakdown {
  cashBalance: number
  ecocashBalance: number
  physicalCash: number
  allocatedTotal: number
  allocations: CashBucketAllocation[]
}

function useBusinessBalances(businessId: string) {
  const [cashBalance, setCashBalance] = useState<number | null>(null)
  const [ecocashBalance, setEcocashBalance] = useState<number | null>(null)
  const [salesBalance, setSalesBalance] = useState<number | null>(null)
  const [bucketBreakdown, setBucketBreakdown] = useState<CashBucketBreakdown | null>(null)
  const [bucketLoading, setBucketLoading] = useState(true)

  useEffect(() => {
    if (!businessId) return
    // Cash + EcoCash bucket
    setBucketLoading(true)
    fetch(`/api/cash-bucket?businessId=${businessId}`, { credentials: 'include' })
      .then(r => r.json())
      .then(j => {
        const biz = j.data?.balances?.find((b: any) => b.businessId === businessId)
        setCashBalance(biz?.cashBalance ?? 0)
        setEcocashBalance(biz?.ecocashBalance ?? 0)
        if (biz) {
          setBucketBreakdown({
            cashBalance: biz.cashBalance ?? 0,
            ecocashBalance: biz.ecocashBalance ?? 0,
            physicalCash: biz.physicalCash ?? 0,
            allocatedTotal: biz.allocatedTotal ?? 0,
            allocations: biz.allocations ?? [],
          })
        }
      })
      .catch(() => { setCashBalance(null); setEcocashBalance(null) })
      .finally(() => setBucketLoading(false))
    // Sales / business account balance
    fetch(`/api/business/balance/${businessId}`, { credentials: 'include' })
      .then(r => r.json())
      .then(j => setSalesBalance(j.balance ?? null))
      .catch(() => setSalesBalance(null))
  }, [businessId])

  return { cashBalance, ecocashBalance, salesBalance, bucketBreakdown, bucketLoading }
}

interface BatchPayment {
  id: string
  status: string
  adHoc: boolean
  expenseAccountId: string
  expenseAccount: { id: string; accountName: string; accountNumber: string; balance: number } | null
  payeeType: string
  payeeUser?: { name: string } | null
  payeeEmployee?: { fullName: string; phone?: string | null } | null
  payeePerson?: { fullName: string; phone?: string | null } | null
  payeeBusiness?: { name: string; phone?: string | null } | null
  payeeSupplier?: { name: string; phone?: string | null; contactPerson?: string | null } | null
  category?: { name: string; emoji: string } | null
  subcategory?: { name: string } | null
  amount: number
  notes: string | null
  paymentChannel?: string
  priority?: string
  paymentType?: string
  shortAtRequest?: number | null // MBM-403
  isBackdated?: boolean // MBM-403: entered from the paper book
  paymentDate?: string
  creator: { id: string; name: string } | null
  createdAt: string
}

interface Batch {
  id: string
  businessId: string
  business: { id: string; name: string; type: string }
  eodDate: string
  status: string
  approvedCount: number
  rejectedCount: number
  totalApproved: number | null
  reviewer: { name: string } | null
  reviewedAt: string | null
  businessAccountBalance: number | null
  canBorrow?: boolean // MBM-403
  lenders?: { id: string; accountName: string; available: number }[]
  payments: BatchPayment[]
}

function payeeName(p: BatchPayment): string {
  if (p.payeeUser) return p.payeeUser.name
  if (p.payeeEmployee) return p.payeeEmployee.fullName
  if (p.payeePerson) return p.payeePerson.fullName
  if (p.payeeBusiness) return p.payeeBusiness.name
  if (p.payeeSupplier) return p.payeeSupplier.name
  return 'General'
}

function formatPhone(raw: string | null | undefined): string | null {
  if (!raw) return null
  const d = raw.replace(/[\s\-\(\)]/g, '')
  if (d.startsWith('+263') && d.length === 13) {
    const n = d.slice(4)
    return `+263 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`
  }
  if (d.startsWith('263') && d.length === 12) {
    const n = d.slice(3)
    return `+263 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`
  }
  if (d.startsWith('0') && d.length === 10) {
    return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`
  }
  return raw
}

function payeePhone(p: BatchPayment): string | null {
  const phone = p.payeeEmployee?.phone ?? p.payeePerson?.phone ?? p.payeeBusiness?.phone ?? p.payeeSupplier?.phone ?? null
  const contact = p.payeeSupplier?.contactPerson ?? null
  return [formatPhone(phone), contact].filter(Boolean).join(' · ') || null
}

const fmt = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

const PAYEE_TYPES = ['NONE', 'USER', 'EMPLOYEE', 'PERSON', 'BUSINESS', 'SUPPLIER']

export default function BatchReviewPage() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const params = useParams()
  const batchId = params.batchId as string
  const toast = useToastContext()

  const [batch, setBatch] = useState<Batch | null>(null)
  const [loading, setLoading] = useState(true)
  const [approved, setApproved] = useState<Set<string>>(new Set())
  const [rejected, setRejected] = useState<Set<string>>(new Set())
  const [submitting, setSubmitting] = useState(false)
  const [fundsShort, setFundsShort] = useState<FundsShortData | null>(null) // MBM-403
  // MBM-403: the decisions that came back short, re-sent with the borrowing plan
  // (a background reload of the batch clears the on-screen selection)
  const [shortDecisions, setShortDecisions] = useState<{ approvedPaymentIds: string[]; rejectedPaymentIds: string[]; paidFrom: Record<string, string> } | null>(null)
  // MBM-403: paper expense id -> account it was paid from back then (absent = cash drawer)
  const [paidFrom, setPaidFrom] = useState<Record<string, string>>({})
  const [globalRejectionReason, setGlobalRejectionReason] = useState('')
  const [rejectionReasons, setRejectionReasons] = useState<Record<string, string>>({})

  // Ad-hoc form
  const [showAdHoc, setShowAdHoc] = useState(false)
  const [adHocForm, setAdHocForm] = useState({
    expenseAccountId: '', payeeType: 'NONE', amount: '', paymentDate: new Date().toISOString().split('T')[0], notes: '',
  })
  const [adHocAccounts, setAdHocAccounts] = useState<{ id: string; accountName: string }[]>([])
  const [addingAdHoc, setAddingAdHoc] = useState(false)

  const [showBucketModal, setShowBucketModal] = useState(false)
  const { cashBalance: cashBoxBalance, ecocashBalance, salesBalance, bucketBreakdown, bucketLoading } = useBusinessBalances(batch?.business?.id ?? '')

  // Per-payment voucher panel — shown after batch is submitted
  const [batchVoucherPayments, setBatchVoucherPayments] = useState<BatchPayment[]>([])
  const [batchVoucherStatuses, setBatchVoucherStatuses] = useState<Record<string, 'pending' | 'created' | 'skipped'>>({})
  const [batchVoucherItem, setBatchVoucherItem] = useState<BatchPayment | null>(null)

  // MBM-403: the toast value changes with every message; keeping it out of load's
  // dependencies stops a toast from reloading the batch and clearing the selection
  const toastRef = useRef(toast)
  toastRef.current = toast
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/eod-payment-batches/${batchId}`, { credentials: 'include' })
      const json = await res.json()
      if (!res.ok) { toastRef.current.error(json.error || 'Failed to load'); return }
      const b: Batch = json.data
      setBatch(b)
      // Default: no decisions made — cashier must explicitly approve or reject each one
      setApproved(new Set())
      setRejected(new Set())
      setPaidFrom({})
      // Pre-fill ad-hoc account picker with first account
      if (b.payments.length > 0 && b.payments[0].expenseAccount) {
        setAdHocForm(f => ({ ...f, expenseAccountId: b.payments[0].expenseAccount!.id }))
      }
    } finally {
      setLoading(false)
    }
  }, [batchId])

  useEffect(() => {
    if (status === 'unauthenticated') { router.push('/auth/signin'); return }
    if (status === 'authenticated') load()
  }, [status, load, router])

  // Fetch expense accounts for ad-hoc form
  useEffect(() => {
    if (!batch) return
    fetch(`/api/expense-account?businessId=${batch.businessId}&isActive=true`, { credentials: 'include' })
      .then(r => r.json())
      .then(j => {
        const accts = (j.data ?? j.accounts ?? []).map((a: any) => ({ id: a.id, accountName: a.accountName }))
        setAdHocAccounts(accts)
        if (accts.length > 0 && !adHocForm.expenseAccountId) {
          setAdHocForm(f => ({ ...f, expenseAccountId: accts[0].id }))
        }
      })
      .catch(() => {})
  }, [batch])

  const pendingPayments = (batch?.payments ?? []).filter(p => p.status === 'PENDING_APPROVAL')
  const approvedPayments = pendingPayments.filter(p => approved.has(p.id))
  const rejectedPayments = pendingPayments.filter(p => rejected.has(p.id))
  const undecidedPayments = pendingPayments.filter(p => !approved.has(p.id) && !rejected.has(p.id))
  const totalApproved = approvedPayments.reduce((s, p) => s + p.amount, 0)
  const totalCashApproved = approvedPayments.filter(p => p.paymentChannel !== 'ECOCASH' && p.paymentType !== 'RENT_PAYMENT').reduce((s, p) => s + p.amount, 0)
  const totalEcocashApproved = approvedPayments.filter(p => p.paymentChannel === 'ECOCASH').reduce((s, p) => s + p.amount, 0)
  const allDecided = undecidedPayments.length === 0 && pendingPayments.length > 0
  const hasAnyDecision = approvedPayments.length > 0 || rejectedPayments.length > 0

  // For each RENT_PAYMENT, check if the expense account balance covers the amount.
  // Returns { earmarked, required, shortfall } if blocked, null if ok.
  function getRentBlock(p: BatchPayment): { earmarked: number; required: number; shortfall: number } | null {
    if (p.paymentType !== 'RENT_PAYMENT') return null
    const balance = p.expenseAccount?.balance ?? 0
    if (balance < p.amount) {
      return { earmarked: balance, required: p.amount, shortfall: p.amount - balance }
    }
    return null
  }

  function setApprove(id: string) {
    setApproved(prev => new Set([...prev, id]))
    setRejected(prev => { const n = new Set(prev); n.delete(id); return n })
  }

  function setReject(id: string) {
    setRejected(prev => new Set([...prev, id]))
    setApproved(prev => { const n = new Set(prev); n.delete(id); return n })
  }

  async function handleSubmitReview(borrowArg?: unknown) {
    if (submitting) return
    const borrow = Array.isArray(borrowArg) ? (borrowArg as BorrowPlanLine[]) : undefined
    const decisions = borrow && shortDecisions
      ? shortDecisions
      : {
          approvedPaymentIds: [...approved],
          rejectedPaymentIds: rejectedPayments.map(p => p.id),
          paidFrom: Object.fromEntries(Object.entries(paidFrom).filter(([id, acc]) => acc && approved.has(id))),
        }
    setSubmitting(true)
    try {
      const res = await fetch(`/api/eod-payment-batches/${batchId}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          ...decisions,
          globalRejectionReason: (globalRejectionReason.startsWith('__custom:')
            ? globalRejectionReason.replace('__custom:', '')
            : globalRejectionReason).trim() || undefined,
          rejectionReasons,
          ...(borrow ? { borrow } : {}),
        }),
      })
      const json = await res.json()
      // MBM-403: funds short: let the approver cover it from the business's other accounts
      if (res.status === 409 && json.code === 'FUNDS_SHORT') { setFundsShort(json); setShortDecisions(decisions); return }
      if (!res.ok) { toast.error(json.error || 'Failed to submit review'); return }
      setFundsShort(null)
      setShortDecisions(null)
      // Use the decisions actually sent (MBM-403: the on-screen selection may have been reset meanwhile)
      const approvedSent = pendingPayments.filter(p => decisions.approvedPaymentIds.includes(p.id))
      if (json.data?.loans?.length) {
        toast.push(json.message, { type: 'success' })
      } else {
        const deferredCount = undecidedPayments.length
        toast.push(
          `${approvedPayments.length} approved, ${rejectedPayments.length} rejected${deferredCount > 0 ? `, ${deferredCount} deferred to next EOD` : ''}`,
          { type: 'success' }
        )
      }

      // Capture approved payments for per-payment voucher panel before load() resets state
      if (approvedSent.length > 0) {
        setBatchVoucherPayments(approvedSent)
        setBatchVoucherStatuses(Object.fromEntries(approvedSent.map(p => [p.id, 'pending' as const])))
      }

      load()
      // Refresh bell notification count across the app
      window.dispatchEvent(new CustomEvent('pending-actions:refresh'))
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleAddAdHoc(e: React.FormEvent) {
    e.preventDefault()
    if (!adHocForm.expenseAccountId || !adHocForm.amount) return
    setAddingAdHoc(true)
    try {
      const res = await fetch(`/api/eod-payment-batches/${batchId}/add-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          expenseAccountId: adHocForm.expenseAccountId,
          payeeType: adHocForm.payeeType,
          amount: Number(adHocForm.amount),
          paymentDate: adHocForm.paymentDate,
          notes: adHocForm.notes || undefined,
        }),
      })
      const json = await res.json()
      if (!res.ok) { toast.error(json.error || 'Failed to add payment'); return }
      toast.push('Ad-hoc payment added', { type: 'success' })
      setAdHocForm(f => ({ ...f, amount: '', notes: '' }))
      setShowAdHoc(false)
      load()
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setAddingAdHoc(false)
    }
  }

  if (status === 'loading' || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-gray-900 dark:border-gray-100" />
      </div>
    )
  }
  if (!batch) return null

  const isLocked = batch.status !== 'PENDING_REVIEW'

  return (
    <>
    <ContentLayout
      title={isLocked ? '✅ Batch Reviewed' : '🔍 Review Payment Batch'}
      breadcrumb={[
        { label: 'Dashboard', href: '/dashboard' },
        { label: 'Expense Accounts', href: '/expense-accounts' },
        { label: 'Payment Batches', href: '/expense-accounts/payment-batches' },
        { label: 'Review', isActive: true },
      ]}
    >
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Batch meta */}
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-5 grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
          <div>
            <p className="text-gray-500 dark:text-gray-400">Business</p>
            <p className="font-medium text-gray-900 dark:text-gray-100">{batch.business.name}</p>
          </div>
          <div>
            <p className="text-gray-500 dark:text-gray-400">EOD Date</p>
            <p className="font-mono font-medium text-gray-900 dark:text-gray-100">{batch.eodDate}</p>
          </div>
          <div>
            <p className="text-gray-500 dark:text-gray-400">Payments in Batch</p>
            <p className="font-medium text-gray-900 dark:text-gray-100">{batch.payments.length}</p>
          </div>
          {/* Total incoming request amount */}
          <div>
            <p className="text-gray-500 dark:text-gray-400">Total Requested</p>
            <p className="font-medium text-blue-600 dark:text-blue-400">
              {fmt(batch.payments.filter(p => p.status === 'PENDING_APPROVAL').reduce((s, p) => s + p.amount, 0))}
            </p>
          </div>
          {/* Business Balances */}
          {batch.business?.id && (
            <>
              <div>
                <button
                  type="button"
                  onClick={() => bucketBreakdown && setShowBucketModal(true)}
                  className="text-gray-500 dark:text-gray-400 underline decoration-dotted hover:text-gray-700 dark:hover:text-gray-200 transition-colors text-left"
                >
                  💵 Cash Bucket
                </button>
                <span className={`block font-medium ${cashBoxBalance !== null && cashBoxBalance < batch.payments.filter(p => p.status === 'PENDING_APPROVAL' && p.paymentChannel !== 'ECOCASH').reduce((s, p) => s + p.amount, 0) ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>
                  {cashBoxBalance === null ? 'Loading…' : fmt(cashBoxBalance)}
                </span>
              </div>
              <div>
                <p className="text-gray-500 dark:text-gray-400">📱 EcoCash Wallet</p>
                <span className={`font-medium ${ecocashBalance !== null && ecocashBalance < batch.payments.filter(p => p.status === 'PENDING_APPROVAL' && p.paymentChannel === 'ECOCASH').reduce((s, p) => s + p.amount, 0) ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>
                  {ecocashBalance === null ? 'Loading…' : fmt(ecocashBalance)}
                </span>
              </div>
              <div>
                <p className="text-gray-500 dark:text-gray-400">🏦 Sales Balance</p>
                <span className={`font-medium ${salesBalance !== null && salesBalance > 0 ? 'text-green-600 dark:text-green-400' : 'text-gray-500 dark:text-gray-400'}`}>
                  {salesBalance === null ? 'Loading…' : fmt(salesBalance)}
                </span>
              </div>
            </>
          )}
          {/* Cash bucket after approval */}
          {batch.business?.id && !isLocked && cashBoxBalance !== null && totalCashApproved > 0 && (
            <div>
              <p className="text-gray-500 dark:text-gray-400">💵 Cash After Approval</p>
              <span className={`font-medium ${cashBoxBalance - totalCashApproved < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                {fmt(cashBoxBalance - totalCashApproved)}
              </span>
            </div>
          )}
          {batch.business?.id && !isLocked && ecocashBalance !== null && totalEcocashApproved > 0 && (
            <div>
              <p className="text-gray-500 dark:text-gray-400">📱 EcoCash After Approval</p>
              <span className={`font-medium ${ecocashBalance - totalEcocashApproved < 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                {fmt(ecocashBalance - totalEcocashApproved)}
              </span>
            </div>
          )}
          {isLocked && batch.reviewer && (
            <>
              <div>
                <p className="text-gray-500 dark:text-gray-400">Reviewed By</p>
                <p className="font-medium text-gray-900 dark:text-gray-100">{batch.reviewer.name}</p>
              </div>
              <div>
                <p className="text-gray-500 dark:text-gray-400">Approved</p>
                <p className="font-medium text-green-700 dark:text-green-400">{batch.approvedCount} payments · {batch.totalApproved != null ? fmt(batch.totalApproved) : '—'}</p>
              </div>
              <div>
                <p className="text-gray-500 dark:text-gray-400">Rejected</p>
                <p className="font-medium text-red-600 dark:text-red-400">{batch.rejectedCount} payments</p>
              </div>
            </>
          )}
        </div>

        {/* Insufficient balance warnings */}
        {!isLocked && cashBoxBalance !== null && cashBoxBalance < totalCashApproved && totalCashApproved > 0 && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg p-3 text-sm text-red-700 dark:text-red-300">
            ⚠️ 💵 Cash bucket ({fmt(cashBoxBalance)}) is insufficient for cash approvals ({fmt(totalCashApproved)}). When you submit you can cover the shortfall from this business's other accounts, or uncheck some cash items.
          </div>
        )}
        {!isLocked && ecocashBalance !== null && ecocashBalance < totalEcocashApproved && totalEcocashApproved > 0 && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 rounded-lg p-3 text-sm text-red-700 dark:text-red-300">
            ⚠️ 📱 EcoCash wallet ({fmt(ecocashBalance)}) is insufficient for EcoCash approvals ({fmt(totalEcocashApproved)}). Uncheck some EcoCash items.
          </div>
        )}

        {/* Payments table */}
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
          <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between">
            <h2 className="font-semibold text-gray-800 dark:text-gray-200">
              {isLocked ? 'Payments in Batch' : 'Select Payments to Approve'}
            </h2>
            {!isLocked && (
              <button
                onClick={() => setShowAdHoc(s => !s)}
                className="px-3 py-1.5 bg-indigo-600 text-white text-xs font-medium rounded hover:bg-indigo-700"
              >
                + Add Payment
              </button>
            )}
          </div>

          {/* Ad-hoc add form */}
          {showAdHoc && !isLocked && (
            <form onSubmit={handleAddAdHoc} className="px-5 py-4 border-b border-gray-100 dark:border-gray-700 bg-indigo-50 dark:bg-indigo-900/10 space-y-3">
              <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 uppercase">Ad-hoc Payment</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Account</label>
                  <select
                    value={adHocForm.expenseAccountId}
                    onChange={e => setAdHocForm(f => ({ ...f, expenseAccountId: e.target.value }))}
                    className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 bg-white dark:bg-gray-700 dark:text-gray-100"
                    required
                  >
                    {adHocAccounts.map(a => <option key={a.id} value={a.id}>{a.accountName}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Payee Type</label>
                  <select
                    value={adHocForm.payeeType}
                    onChange={e => setAdHocForm(f => ({ ...f, payeeType: e.target.value }))}
                    className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 bg-white dark:bg-gray-700 dark:text-gray-100"
                  >
                    {PAYEE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Amount</label>
                  <input
                    type="number" min="0.01" step="0.01" required
                    value={adHocForm.amount}
                    onChange={e => setAdHocForm(f => ({ ...f, amount: e.target.value }))}
                    className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 bg-white dark:bg-gray-700 dark:text-gray-100"
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Date</label>
                  <input
                    type="date" required
                    value={adHocForm.paymentDate}
                    onChange={e => setAdHocForm(f => ({ ...f, paymentDate: e.target.value }))}
                    className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 bg-white dark:bg-gray-700 dark:text-gray-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Notes</label>
                <input
                  type="text"
                  value={adHocForm.notes}
                  onChange={e => setAdHocForm(f => ({ ...f, notes: e.target.value }))}
                  className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 bg-white dark:bg-gray-700 dark:text-gray-100"
                  placeholder="Purpose / description"
                />
              </div>
              <div className="flex gap-2">
                <button type="submit" disabled={addingAdHoc} className="px-4 py-1.5 bg-indigo-600 text-white text-xs font-medium rounded hover:bg-indigo-700 disabled:opacity-50">
                  {addingAdHoc ? 'Adding…' : 'Add to Batch'}
                </button>
                <button type="button" onClick={() => setShowAdHoc(false)} className="px-4 py-1.5 border border-gray-300 dark:border-gray-600 text-xs font-medium rounded text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Payment rows */}
          <div className="divide-y divide-gray-100 dark:divide-gray-700">
            {batch.payments.length === 0 ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">No payments in this batch.</p>
            ) : (
              batch.payments.map(p => {
                const isApprovedDecision = approved.has(p.id)
                const isRejectedDecision = rejected.has(p.id)
                const isUndecided = !isApprovedDecision && !isRejectedDecision && p.status === 'PENDING_APPROVAL'
                const pName = payeeName(p)
                const catLabel = p.category ? `${p.category.emoji ?? ''} ${p.category.name}`.trim() : ''
                const isEcocash = p.paymentChannel === 'ECOCASH'
                const isUrgent = p.priority === 'URGENT'
                const isRentPayment = p.paymentType === 'RENT_PAYMENT'
                const rentBlock = getRentBlock(p)

                return (
                  <div key={p.id} className={`flex items-start gap-3 px-5 py-3 ${
                    isUrgent && !isApprovedDecision && !isRejectedDecision ? 'border-l-2 border-red-400' : ''
                  } ${
                    isApprovedDecision ? 'bg-green-50/50 dark:bg-green-900/10' :
                    isRejectedDecision ? 'bg-red-50/50 dark:bg-red-900/10 opacity-60' : ''
                  }`}>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {isUrgent && <span className="text-base">🚨</span>}
                        <span className={`text-sm font-medium ${isUrgent ? 'text-red-700 dark:text-red-300' : 'text-gray-900 dark:text-gray-100'}`}>{pName}</span>
                        {isUrgent && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 font-bold">URGENT</span>
                        )}
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                          isEcocash
                            ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300'
                            : 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300'
                        }`}>
                          {isEcocash ? '📱 EcoCash' : '💵 Cash'}
                        </span>
                        {p.isBackdated && (
                          <span title="Entered later from the paper book" className="text-[10px] px-1.5 py-0.5 rounded-full bg-yellow-100 dark:bg-yellow-900/40 text-yellow-800 dark:text-yellow-300 font-semibold">📒 Paper · dated {p.paymentDate ? new Date(p.paymentDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'}</span>
                        )}
                        {p.shortAtRequest != null && p.shortAtRequest > 0 && (
                          <span title="Funds were short when this was requested" className="text-[10px] px-1.5 py-0.5 rounded-full bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300 font-semibold">⚠️ Short {fmt(p.shortAtRequest)} at request</span>
                        )}
                        {p.adHoc && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 font-semibold">Ad-hoc</span>
                        )}
                        {catLabel && <span className="text-xs text-gray-500 dark:text-gray-400">{catLabel}</span>}
                        {p.expenseAccount && (
                          <span className="text-xs text-gray-400 dark:text-gray-500">{p.expenseAccount.accountName}</span>
                        )}
                        {isLocked && (
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                            p.status === 'APPROVED' || p.status === 'SUBMITTED'
                              ? 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300'
                              : p.status === 'QUEUED'
                              ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                              : 'bg-gray-100 dark:bg-gray-700 text-gray-500'
                          }`}>
                            {p.status === 'QUEUED' ? 'Returned to Queue' : p.status === 'REJECTED' ? 'Rejected' : p.status}
                          </span>
                        )}
                      </div>
                      {p.notes && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{p.notes}</p>}
                      {p.isBackdated && !isLocked && !isEcocash && !isRentPayment && batch.canBorrow && (
                        <label className="mt-1 flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                          <span>Paid from:</span>
                          <select
                            value={paidFrom[p.id] ?? ''}
                            onChange={e => setPaidFrom(m => ({ ...m, [p.id]: e.target.value }))}
                            className="px-1.5 py-0.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                          >
                            <option value="">💵 Cash drawer</option>
                            {(batch.lenders ?? []).map(l => (
                              <option key={l.id} value={l.id}>{l.accountName} ({fmt(l.available)} free) — recorded as a loan</option>
                            ))}
                          </select>
                        </label>
                      )}
                      <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                        Requested by {p.creator?.name ?? '—'}
                        {payeePhone(p) && <span className="ml-2 text-gray-500 dark:text-gray-400 font-medium">{payeePhone(p)}</span>}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-sm font-semibold tabular-nums ${isRejectedDecision ? 'text-gray-400 line-through' : 'text-gray-900 dark:text-gray-100'}`}>
                        {fmt(p.amount)}
                      </span>
                      {!isLocked && (
                        <div className="flex flex-col items-end gap-1">
                          {isRentPayment && bucketLoading && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 animate-pulse">
                              Checking allocation…
                            </span>
                          )}
                          {rentBlock && (
                            <div className="text-[10px] px-1.5 py-1 rounded bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300 text-right max-w-[210px] space-y-0.5">
                              <div>⚡ Insufficient rent balance — can be covered from other accounts on submit</div>
                              <div>
                                <span className="text-amber-600 dark:text-amber-400 font-bold">{fmt(rentBlock.earmarked)}</span>
                                <span> available of </span>
                                <span className="text-blue-600 dark:text-blue-400 font-bold">{fmt(rentBlock.required)}</span>
                              </div>
                              <div>
                                <span>shortfall </span>
                                <span className="text-red-600 dark:text-red-400 font-bold">{fmt(rentBlock.shortfall)}</span>
                              </div>
                            </div>
                          )}
                          <div className="flex gap-1">
                          <button
                            onClick={() => setApprove(p.id)}
                            title={rentBlock ? `Shortfall: ${fmt(rentBlock.shortfall)} — you can cover it from other accounts when you submit` : undefined}
                            className={`px-2.5 py-1 text-xs font-semibold rounded border transition-colors ${
                              isApprovedDecision
                                ? 'bg-green-600 text-white border-green-600'
                                : 'border-green-400 text-green-700 dark:text-green-400 hover:bg-green-50 dark:hover:bg-green-900/20'
                            }`}
                          >
                            ✓ Approve
                          </button>
                          <button
                            onClick={() => setReject(p.id)}
                            className={`px-2.5 py-1 text-xs font-semibold rounded border transition-colors ${
                              isRejectedDecision
                                ? 'bg-red-500 text-white border-red-500'
                                : 'border-red-300 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20'
                            }`}
                          >
                            ✗ Reject
                          </button>
                          </div>
                          {isRejectedDecision && (
                            <input
                              type="text"
                              placeholder="Override reason (optional)"
                              value={rejectionReasons[p.id] ?? ''}
                              onChange={e => setRejectionReasons(prev => ({ ...prev, [p.id]: e.target.value }))}
                              className="mt-1 w-full text-xs px-2 py-1 rounded border border-orange-300 dark:border-orange-600 bg-orange-50 dark:bg-orange-900/20 text-orange-800 dark:text-orange-200 placeholder-orange-400 dark:placeholder-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-400"
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {/* Footer totals + submit */}
          {!isLocked && pendingPayments.length > 0 && (
            <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-600 dark:text-gray-400">
                  {!hasAnyDecision
                    ? <span className="text-gray-400 dark:text-gray-500">Approve or reject at least one payment to submit.</span>
                    : <span>
                        {approvedPayments.length > 0 && <span className="text-green-700 dark:text-green-400">{approvedPayments.length} approved</span>}
                        {approvedPayments.length > 0 && rejectedPayments.length > 0 && <span className="text-gray-400 dark:text-gray-500"> · </span>}
                        {rejectedPayments.length > 0 && <span className="text-orange-700 dark:text-orange-300">{rejectedPayments.length} rejected</span>}
                        {undecidedPayments.length > 0 && <span className="text-gray-400 dark:text-gray-500"> · {undecidedPayments.length} deferred to next EOD</span>}
                      </span>
                  }
                </span>
                <span className="font-bold text-gray-900 dark:text-gray-100 text-base tabular-nums">{fmt(totalApproved)}</span>
              </div>
              {rejectedPayments.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    {rejectedPayments.length} payment(s) will be rejected. The requester will be notified and can resubmit or cancel.
                  </p>
                  <div className="flex gap-2 items-center">
                    <select
                      value={globalRejectionReason.startsWith('__custom') ? '__custom' : globalRejectionReason}
                      onChange={e => {
                        if (e.target.value === '__custom') setGlobalRejectionReason('__custom:')
                        else setGlobalRejectionReason(e.target.value)
                      }}
                      className="flex-1 text-xs px-2 py-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    >
                      <option value="">— Select rejection reason (optional) —</option>
                      <option value="Insufficient funds — please resubmit later">Insufficient funds — please resubmit later</option>
                      <option value="Incorrect payee or amount — please review and resubmit">Incorrect payee or amount — please review and resubmit</option>
                      <option value="Duplicate request — this has already been processed">Duplicate request — already processed</option>
                      <option value="Not in budget this period — please resubmit next cycle">Not in budget this period</option>
                      <option value="Needs manager approval before processing">Needs manager approval first</option>
                      <option value="__custom">Other (type below)</option>
                    </select>
                  </div>
                  {globalRejectionReason.startsWith('__custom') && (
                    <input
                      type="text"
                      placeholder="Type rejection reason…"
                      value={globalRejectionReason.replace('__custom:', '')}
                      onChange={e => setGlobalRejectionReason(`__custom:${e.target.value}`)}
                      className="w-full text-xs px-2 py-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    />
                  )}
                </div>
              )}
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    const ids = new Set(pendingPayments.map(p => p.id))
                    setApproved(prev => {
                      const all = pendingPayments.every(p => prev.has(p.id))
                      return all ? new Set() : ids
                    })
                  }}
                  className="px-4 py-2.5 border border-gray-300 dark:border-gray-600 text-sm font-medium rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  Toggle All
                </button>
                <button
                  onClick={handleSubmitReview}
                  disabled={submitting || !hasAnyDecision || (ecocashBalance !== null && ecocashBalance < totalEcocashApproved)}
                  className="px-5 py-2.5 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-50"
                >
                  {submitting
                    ? 'Processing…'
                    : undecidedPayments.length > 0
                      ? `🖨 Process ${approvedPayments.length + rejectedPayments.length} of ${pendingPayments.length} — ${fmt(totalApproved)}`
                      : `🖨 Process & Print Report — ${fmt(totalApproved)}`
                  }
                </button>
              </div>
            </div>
          )}

          {isLocked && (
            <div className="px-5 py-3 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 flex gap-3">
              <button
                onClick={() => batch.totalApproved != null && generatePaymentBatchVoucher({
                  batchId: batch.id,
                  businessName: batch.business.name,
                  cashierName: batch.reviewer?.name ?? '—',
                  reviewedAt: batch.reviewedAt ?? new Date().toISOString(),
                  totalApproved: batch.totalApproved,
                  approvedCount: batch.approvedCount,
                  rejectedCount: batch.rejectedCount,
                  payments: batch.payments.filter(p => p.status === 'APPROVED' || p.status === 'SUBMITTED').map(p => ({
                    payeeName: payeeName(p),
                    payeePhone: payeePhone(p),
                    categoryName: p.category ? `${p.category.emoji ?? ''} ${p.category.name}`.trim() : '—',
                    expenseAccount: p.expenseAccount?.accountName ?? '—',
                    amount: p.amount,
                    notes: p.notes,
                    requestedBy: p.creator?.name ?? '—',
                    adHoc: p.adHoc,
                  })),
                }, 'print')}
                className="px-4 py-2 border border-gray-300 dark:border-gray-600 text-sm font-medium rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
              >
                🖨️ Print Voucher
              </button>
              <button
                onClick={() => batch.totalApproved != null && generatePaymentBatchVoucher({
                  batchId: batch.id,
                  businessName: batch.business.name,
                  cashierName: batch.reviewer?.name ?? '—',
                  reviewedAt: batch.reviewedAt ?? new Date().toISOString(),
                  totalApproved: batch.totalApproved,
                  approvedCount: batch.approvedCount,
                  rejectedCount: batch.rejectedCount,
                  payments: batch.payments.filter(p => p.status === 'APPROVED' || p.status === 'SUBMITTED').map(p => ({
                    payeeName: payeeName(p),
                    payeePhone: payeePhone(p),
                    categoryName: p.category ? `${p.category.emoji ?? ''} ${p.category.name}`.trim() : '—',
                    expenseAccount: p.expenseAccount?.accountName ?? '—',
                    amount: p.amount,
                    notes: p.notes,
                    requestedBy: p.creator?.name ?? '—',
                    adHoc: p.adHoc,
                  })),
                }, 'save')}
                className="px-4 py-2 border border-gray-300 dark:border-gray-600 text-sm font-medium rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
              >
                📄 Save PDF
              </button>
            </div>
          )}
        </div>
      </div>
      {fundsShort && (
        <FundsShortPanel
          data={fundsShort}
          submitting={submitting}
          onCancel={() => { setFundsShort(null); setShortDecisions(null) }}
          onConfirm={plan => handleSubmitReview(plan)}
        />
      )}
    </ContentLayout>

    {/* Cash Bucket Breakdown Modal */}
    {showBucketModal && bucketBreakdown && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={() => setShowBucketModal(false)}>
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-sm p-5 space-y-4" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-gray-900 dark:text-gray-100">💵 Cash Bucket Breakdown</h3>
            <button onClick={() => setShowBucketModal(false)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-lg leading-none">✕</button>
          </div>
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between font-semibold text-gray-800 dark:text-gray-200 border-b border-gray-200 dark:border-gray-700 pb-2">
              <span>Physical cash to count</span>
              <span className="text-green-600 dark:text-green-400">{fmt(bucketBreakdown.physicalCash)}</span>
            </div>
            <div className="flex items-center justify-between text-gray-600 dark:text-gray-400">
              <span className="flex items-center gap-1"><span className="text-green-500">✅</span> Free / available</span>
              <span className="font-medium text-green-600 dark:text-green-400">{fmt(bucketBreakdown.cashBalance)}</span>
            </div>
            {bucketBreakdown.allocations.length > 0 && (
              <div>
                <div className="flex items-center justify-between text-gray-600 dark:text-gray-400 mb-1">
                  <span className="flex items-center gap-1"><span>🔒</span> Earmarked ({bucketBreakdown.allocations.length} items)</span>
                  <span className="font-medium text-amber-600 dark:text-amber-400">{fmt(bucketBreakdown.allocatedTotal)}</span>
                </div>
                <div className="pl-4 space-y-1 border-l-2 border-amber-200 dark:border-amber-700">
                  {bucketBreakdown.allocations.map((a, i) => (
                    <div key={i} className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                      <span className="truncate pr-2">└ {a.accountName}</span>
                      <span className="shrink-0 font-medium">{fmt(a.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {bucketBreakdown.ecocashBalance > 0 && (
              <div className="flex items-center justify-between text-gray-600 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 pt-2">
                <span className="flex items-center gap-1"><span>📱</span> EcoCash wallet</span>
                <span className="font-medium text-purple-600 dark:text-purple-400">{fmt(bucketBreakdown.ecocashBalance)}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    )}
    {/* Per-payment voucher panel — appears after batch is submitted */}
    {batchVoucherItem && (
      <ExpensePaymentVoucherModal
        payment={{
          id: batchVoucherItem.id,
          amount: batchVoucherItem.amount,
          paymentDate: batchVoucherItem.createdAt,
          payeeName: payeeName(batchVoucherItem),
          payeeType: batchVoucherItem.payeeType,
          purpose: batchVoucherItem.notes ?? batchVoucherItem.category?.name ?? '—',
          category: batchVoucherItem.category
            ? `${batchVoucherItem.category.emoji} ${batchVoucherItem.category.name}`
            : undefined,
          businessId: batch?.businessId ?? null,
          businessName: batch?.business?.name ?? null,
        } as PaymentSummary}
        existingVoucher={null}
        userId={(session?.user as any)?.id ?? ''}
        creatorName={(session?.user as any)?.name ?? ''}
        onClose={() => setBatchVoucherItem(null)}
        onSaved={() => {
          setBatchVoucherStatuses(prev => ({ ...prev, [batchVoucherItem.id]: 'created' }))
          setBatchVoucherItem(null)
        }}
      />
    )}

    {batchVoucherPayments.length > 0 && (
      <div className="fixed bottom-4 right-4 z-40 w-full max-w-md bg-white dark:bg-gray-800 border border-green-300 dark:border-green-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-green-50 dark:bg-green-900/30 border-b border-green-200 dark:border-green-700">
          <div>
            <p className="font-semibold text-green-800 dark:text-green-200 text-sm">
              ✅ {batchVoucherPayments.length} Payment{batchVoucherPayments.length !== 1 ? 's' : ''} Approved — Create Vouchers
            </p>
            <p className="text-xs text-green-600 dark:text-green-400 mt-0.5">Each voucher captures the payee&apos;s signature as proof of receipt.</p>
          </div>
          <button
            onClick={() => { setBatchVoucherPayments([]); setBatchVoucherStatuses({}) }}
            className="text-green-600 dark:text-green-400 hover:text-green-800 dark:hover:text-green-200 text-lg leading-none ml-3"
            title="Dismiss"
          >✕</button>
        </div>
        <div className="divide-y divide-gray-100 dark:divide-gray-700 max-h-72 overflow-y-auto">
          {batchVoucherPayments.map(pmt => {
            const vStatus = batchVoucherStatuses[pmt.id] ?? 'pending'
            return (
              <div key={pmt.id} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                    {payeeName(pmt)}
                    <span className="ml-2 font-semibold text-gray-700 dark:text-gray-300">{fmt(pmt.amount)}</span>
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                    {pmt.category?.name ?? pmt.notes ?? '—'}
                    <span className="ml-2">{pmt.paymentChannel === 'ECOCASH' ? '📱 EcoCash' : '💵 Cash'}</span>
                  </p>
                </div>
                {vStatus === 'created' && (
                  <span className="text-xs text-green-600 dark:text-green-400 font-medium shrink-0">✅ Created</span>
                )}
                {vStatus === 'skipped' && (
                  <span className="text-xs text-gray-400 dark:text-gray-500 font-medium shrink-0">Skipped</span>
                )}
                {vStatus === 'pending' && (
                  <div className="flex gap-2 shrink-0">
                    <button
                      onClick={() => setBatchVoucherItem(pmt)}
                      className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded transition-colors"
                    >
                      📄 Voucher
                    </button>
                    <button
                      onClick={() => setBatchVoucherStatuses(prev => ({ ...prev, [pmt.id]: 'skipped' }))}
                      className="px-2.5 py-1 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 text-xs font-medium rounded transition-colors"
                    >
                      Skip
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    )}
    </>
  )
}
