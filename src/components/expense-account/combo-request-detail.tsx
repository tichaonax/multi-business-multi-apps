'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { payeeLink } from '@/lib/expense-account/payee-link' // MBM-374
import { VEHICLE_EXPENSE_TYPES } from '@/lib/vehicles/vehicle-expense-types'
import { useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { useToastContext } from '@/components/ui/toast'
import { useConfirm } from '@/components/ui/confirm-modal'
import { ComboRequestApproveModal } from './combo-request-approve-modal'
import { ComboMarkPaidModal } from './combo-request-mark-paid-modal'
import { ComboVoucherModal } from './combo-voucher-modal'
import { ViewReceiptsModal } from './view-receipts-modal'
import { ComboItemPaidTo, type ComboItemReceiptPayment } from './combo-item-paid-to'
import { payeeHistoryHref } from '@/lib/expense-account/payee-history-link'
import { ReturnHistory, type ReturnEntry } from './combo-request-return-history'

interface PayeeRef { type: string; id: string; name: string }

// MBM-286: resolves the planned payee a combo item was drafted with, into
// the same PayeeRef shape the receipt-entry payee picker uses — pre-fills
// AddReceiptModal's picker with it, but (like every other receipt) it stays
// independently changeable, never silently forced. Only PERSON/BUSINESS/
// SUPPLIER are representable here — ExpensePaymentReceipts has no
// employee/user payee columns (a receipt's payee is who you actually paid
// at the till, not an internal employee/user), so an item planned against
// one of those opens the picker with no preset instead of a broken guess.

function payeeRefFromItem(item: ComboItem): PayeeRef | null {
  if (item.payeeType === 'PERSON' && item.payeePerson) return { type: 'PERSON', id: item.payeePerson.id, name: item.payeePerson.fullName }
  if (item.payeeType === 'BUSINESS' && item.payeeBusiness) return { type: 'BUSINESS', id: item.payeeBusiness.id, name: item.payeeBusiness.name }
  if (item.payeeType === 'SUPPLIER' && item.payeeSupplier) return { type: 'SUPPLIER', id: item.payeeSupplier.id, name: item.payeeSupplier.name }
  return null
}

interface ComboItem {
  id: string
  description: string
  quantity: number | null
  unit: string | null
  estimatedAmount: number | null
  approvedAmount: number | null
  isPaid: boolean
  paidAt: string | null
  paidAmount: number | null
  receiptNumber: string | null
  notes: string | null
  // MBM-303: server-computed accountability — see combo-item-reconciliation.ts
  noReceiptReason: string | null
  receiptedAmount: number
  targetAmount: number
  accountedFor: boolean
  sortOrder: number
  payeeType: string | null
  payeePersonId?: string | null
  payeeUserId?: string | null
  payeeEmployeeId?: string | null
  payeeBusinessId?: string | null
  payeeSupplierId?: string | null
  payeePerson?: { id: string; fullName: string } | null
  payeeUser?: { id: string; name: string } | null
  payeeEmployee?: { id: string; fullName: string } | null
  payeeBusiness?: { id: string; name: string } | null
  payeeSupplier?: { id: string; name: string } | null
  receiptPayments?: ComboItemReceiptPayment[] // MBM-330
  generatedPayment?: { id: string; status: string; amount: number; paidAt: string | null; expenseAccountId: string } | null // MBM-333
  // MBM-335: classification + cashier flag
  category?: { id: string; name: string; emoji: string | null; domain: { name: string; emoji: string | null } | null } | null
  subcategory?: { id: string; name: string; emoji: string | null } | null
  flagNote?: string | null
  flaggedAt?: string | null
  flagResolvedAt?: string | null
  flagResponse?: string | null
  flaggedByUser?: { name: string } | null
}

interface ComboSection {
  id: string
  sectionType: string
  sectionName: string | null
  payeeType: string | null
  // MBM-335: the section's default payee, shown by name
  payeePerson?: { id: string; fullName: string } | null
  payeeUser?: { id: string; name: string } | null
  payeeEmployee?: { id: string; fullName: string } | null
  payeeBusiness?: { id: string; name: string } | null
  payeeSupplier?: { id: string; name: string } | null
  notes: string | null
  sortOrder: number
  items: ComboItem[]
}

// MBM-335: a payee's display name from whichever relation is set
function payeeName(p: { payeePerson?: { fullName: string } | null; payeeUser?: { name: string } | null; payeeEmployee?: { fullName: string } | null; payeeBusiness?: { name: string } | null; payeeSupplier?: { name: string } | null }): string | null {
  return p.payeePerson?.fullName ?? p.payeeUser?.name ?? p.payeeEmployee?.fullName ?? p.payeeBusiness?.name ?? p.payeeSupplier?.name ?? null
}

interface ComboRequest {
  id: string
  title: string
  status: string
  requestedAmount: number
  overrideAmount: number | null
  approvedAmount: number | null
  approvalNote: string | null
  notes: string | null
  createdBy: string
  submittedAt: string | null
  approvedAt: string | null
  paidAt: string | null
  cancelledAt: string | null
  expiredAt: string | null
  linkedPaymentId: string | null
  creator: { id: string; name: string }
  approver: { id: string; name: string } | null
  returnedByUser: { id: string; name: string } | null
  returnNote: string | null
  returnedAt: string | null
  returns: ReturnEntry[] // MBM-333
  // MBM-333: business-loan combo
  isBusinessLoan: boolean
  loanBusiness: { id: string; name: string } | null
  loanExpenseAccount: { id: string; accountName: string; accountNumber: string } | null
  outgoingLoan: {
    id: string; loanNumber: string; status: string; principalAmount: number; remainingBalance: number
    disbursement_deposits: Array<{ id: string; amount: number; depositDate: string; expenseAccountId: string }>
  } | null
  canApproveLoan: boolean
  sections: ComboSection[]
  // Server-computed action permissions
  canApprove: boolean
  canReturn: boolean
  canRequestSettle: boolean
  canConfirmSettle: boolean
  canEditRequest: boolean
  // MBM-336: cashier corrections before approval
  canCashierCorrect?: boolean
  cashierEditedAt?: string | null
  cashierChanges?: string | null
  cashierEditor?: { id: string; name: string } | null
  remainingBalance: number
  // Settle fields
  settleRequestedAt: string | null
  settleConfirmedAt: string | null
  settler: { id: string; name: string } | null
  settleNote: string | null
}

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  DRAFT:              { label: 'Draft',             className: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  SUBMITTED:          { label: 'Submitted',         className: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300' },
  APPROVED:           { label: 'Approved',          className: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' },
  PARTIALLY_APPROVED: { label: 'Partially Approved',className: 'bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300' },
  PARTIALLY_PAID:     { label: 'Partially Paid',    className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
  PAID:               { label: 'Paid',              className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300' },
  CANCELLED:          { label: 'Cancelled',         className: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
  SETTLE_REQUESTED:   { label: 'Awaiting Settlement', className: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300' },
  SETTLED:            { label: 'Settled',           className: 'bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300' },
  EXPIRED:            { label: '⏰ Expired',        className: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300' },
}

const SECTION_ICONS: Record<string, string> = {
  GROCERY: '🛒',
  MONTHLY_CONTRIBUTION: '📅',
  SCHOOL_FEES: '🎓',
  CUSTOM: '📋',
}

const SECTION_LABELS: Record<string, string> = {
  GROCERY: 'Grocery / Supplies',
  MONTHLY_CONTRIBUTION: 'Monthly Contribution',
  SCHOOL_FEES: 'School Fees',
  CUSTOM: 'Custom',
}

function fmt(n: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(n)
}

function fmtDate(d: string | null) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

interface ComboRequestDetailProps {
  accountId: string
  requestId: string
}

export function ComboRequestDetail({ accountId, requestId }: ComboRequestDetailProps) {
  const router = useRouter()
  const { data: session } = useSession()
  const toast = useToastContext()
  const confirm = useConfirm()

  const [request, setRequest] = useState<ComboRequest | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingBalance, setLoadingBalance] = useState(true)
  const [loadingAccountInfo, setLoadingAccountInfo] = useState(true)
  const [availableBalance, setAvailableBalance] = useState(0)
  const [showApproveModal, setShowApproveModal] = useState(false)
  const [markPaidItem, setMarkPaidItem] = useState<ComboItem | null>(null)
  const [receiptItem, setReceiptItem] = useState<ComboItem | null>(null) // MBM-286: item-level "Add Receipt"
  const [noReceiptItem, setNoReceiptItem] = useState<ComboItem | null>(null) // MBM-303: item-level "No Receipt" explanation
  const [noReceiptText, setNoReceiptText] = useState('')
  const [noReceiptSubmitting, setNoReceiptSubmitting] = useState(false)
  const [noReceiptReasons, setNoReceiptReasons] = useState<string[]>([]) // MBM-323: reasons used before
  const [showReceipts, setShowReceipts] = useState(false) // MBM-286: request-level "Manage Receipts"
  const [loanReceiptItem, setLoanReceiptItem] = useState<ComboItem | null>(null) // MBM-336: loan item's own payment
  const [showVoucherModal, setShowVoucherModal] = useState(false)
  const [accountInfo, setAccountInfo] = useState<{ accountName: string; accountNumber: string } | null>(null)
  const [showSubmitPanel, setShowSubmitPanel] = useState(false)
  const [overrideAmountStr, setOverrideAmountStr] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [resubmitting, setResubmitting] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const [showReturnPanel, setShowReturnPanel] = useState(false)
  const [returnNoteInput, setReturnNoteInput] = useState('')
  const [returning, setReturning] = useState(false)
  // MBM-335: cashier flagging an item
  const [flagEditId, setFlagEditId] = useState<string | null>(null)
  const [flagText, setFlagText] = useState('')
  const [flagSaving, setFlagSaving] = useState(false)
  const [showSettlePanel, setShowSettlePanel] = useState(false)
  const [settleConfirmPanel, setSettleConfirmPanel] = useState(false)
  const [settleConfirmNote, setSettleConfirmNote] = useState('')
  const [settleSubmitting, setSettleSubmitting] = useState(false)

  const loadRequest = useCallback(async () => {
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}`, {
        credentials: 'include',
      })
      const data = await res.json()
      if (res.ok && data.data) {
        // Normalise Decimal fields to numbers
        const req = data.data
        setRequest({
          ...req,
          requestedAmount: Number(req.requestedAmount),
          overrideAmount: req.overrideAmount !== null ? Number(req.overrideAmount) : null,
          approvedAmount: req.approvedAmount !== null ? Number(req.approvedAmount) : null,
          returnNote: req.returnNote ?? null,
          returnedAt: req.returnedAt ?? null,
          returnedByUser: req.returnedByUser ?? null,
          returns: req.returns ?? [],
          isBusinessLoan: !!req.isBusinessLoan,
          loanBusiness: req.loanBusiness ?? null,
          loanExpenseAccount: req.loanExpenseAccount ?? null,
          outgoingLoan: req.outgoingLoan
            ? {
                ...req.outgoingLoan,
                principalAmount: Number(req.outgoingLoan.principalAmount),
                remainingBalance: Number(req.outgoingLoan.remainingBalance),
                disbursement_deposits: (req.outgoingLoan.disbursement_deposits ?? []).map((d: any) => ({ ...d, amount: Number(d.amount) })),
              }
            : null,
          canApproveLoan: req.canApproveLoan ?? true,
          settleRequestedAt: req.settleRequestedAt ?? null,
          settleConfirmedAt: req.settleConfirmedAt ?? null,
          settler: req.settler ?? null,
          settleNote: req.settleNote ?? null,
          canRequestSettle: req.canRequestSettle ?? false,
          canConfirmSettle: req.canConfirmSettle ?? false,
          canEditRequest: req.canEditRequest ?? false,
          remainingBalance: Number(req.remainingBalance ?? 0),
          sections: req.sections.map((s: any) => ({
            ...s,
            items: s.items.map((i: any) => ({
              ...i,
              estimatedAmount: i.estimatedAmount !== null ? Number(i.estimatedAmount) : null,
              approvedAmount: i.approvedAmount !== null ? Number(i.approvedAmount) : null,
              paidAmount: i.paidAmount !== null ? Number(i.paidAmount) : null,
            })),
          })),
        })
      }
    } catch {
      toast.error('Failed to load request')
    } finally {
      setLoading(false)
    }
  }, [accountId, requestId])

  const loadBalance = useCallback(async () => {
    try {
      const res = await fetch(`/api/expense-account/${accountId}/balance`, { credentials: 'include' })
      if (res.ok) {
        const data = await res.json()
        setAvailableBalance(Number(data.data?.balance ?? 0))
      }
    } catch {
      // non-critical
    } finally {
      setLoadingBalance(false)
    }
  }, [accountId])

  // Poll every 10s when awaiting settlement so requester sees cashier confirmation automatically
  useEffect(() => {
    if (!request || request.status !== 'SETTLE_REQUESTED') return
    const interval = setInterval(() => { loadRequest() }, 10000)
    return () => clearInterval(interval)
  }, [request?.status, loadRequest])

  useEffect(() => {
    loadRequest()
    loadBalance()
    // Fetch account name/number for the voucher
    fetch(`/api/expense-account/${accountId}`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        const acct = data?.data?.account
        if (acct) setAccountInfo({ accountName: acct.accountName, accountNumber: acct.accountNumber })
      })
      .catch(() => {})
      .finally(() => setLoadingAccountInfo(false))
  }, [loadRequest, loadBalance, accountId])

  async function handleSubmit() {
    setSubmitting(true)
    try {
      const body: Record<string, unknown> = {}
      const override = parseFloat(overrideAmountStr)
      if (!isNaN(override) && override > 0) body.overrideAmount = override

      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to submit'); return }
      toast.push('Request submitted successfully')
      setShowSubmitPanel(false)
      loadRequest()
    } catch {
      toast.error('Failed to submit request')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleResubmit() {
    setResubmitting(true)
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/duplicate`, {
        method: 'POST',
        credentials: 'include',
      })
      const data = await res.json()
      if (!res.ok || !data.newRequestId) { toast.error(data.error || 'Failed to resubmit'); return }
      router.push(`/expense-accounts/${accountId}/combo-requests/${data.newRequestId}/edit`)
    } catch {
      toast.error('Failed to resubmit request')
    } finally {
      setResubmitting(false)
    }
  }

  async function handleCancel() {
    const confirmed = await confirm({
      title: 'Cancel Request',
      description: 'Are you sure you want to cancel this combo request? This action cannot be undone.',
      confirmText: 'Cancel Request',
      cancelText: 'Keep Request',
    })
    if (!confirmed) return
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/cancel`, {
        method: 'POST',
        credentials: 'include',
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to cancel'); return }
      toast.push('Request cancelled')
      loadRequest()
    } catch {
      toast.error('Failed to cancel request')
    }
  }

  async function saveFlag(itemId: string, body: { note: string } | { clear: true }) {
    setFlagSaving(true)
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/items/${itemId}/flag`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || 'Failed to save the flag'); return }
      setFlagEditId(null)
      setFlagText('')
      loadRequest()
    } catch {
      toast.error('Failed to save the flag')
    } finally {
      setFlagSaving(false)
    }
  }

  async function handleReturn() {
    setReturning(true)
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/return`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ note: returnNoteInput.trim() }),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to return request'); return }
      toast.push('Request returned to requester for edits')
      setShowReturnPanel(false)
      setReturnNoteInput('')
      loadRequest()
    } catch {
      toast.error('Failed to return request')
    } finally {
      setReturning(false)
    }
  }

  async function handleSettleRequest() {
    setSettleSubmitting(true)
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/settle-request`, {
        method: 'POST',
        credentials: 'include',
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to send settle request'); return }
      toast.push('Settlement request sent to cashier')
      setShowSettlePanel(false)
      loadRequest()
    } catch {
      toast.error('Failed to send settle request')
    } finally {
      setSettleSubmitting(false)
    }
  }

  async function handleSettleConfirm() {
    setSettleSubmitting(true)
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/settle-confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ note: settleConfirmNote.trim() || null }),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to confirm settlement'); return }
      toast.push('Settlement confirmed')
      setSettleConfirmPanel(false)
      setSettleConfirmNote('')
      loadRequest()
    } catch {
      toast.error('Failed to confirm settlement')
    } finally {
      setSettleSubmitting(false)
    }
  }

  // MBM-323: reload previously used reasons each time the box opens, so a
  // reason typed a moment ago is offered for the next item.
  const noReceiptItemId = noReceiptItem?.id
  useEffect(() => {
    if (!noReceiptItemId) return
    let current = true
    fetch(`/api/expense-account/${accountId}/combo-requests/no-receipt-reasons`, { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (current && j?.data) setNoReceiptReasons(j.data) })
      .catch(() => {})
    return () => { current = false }
  }, [noReceiptItemId, accountId])

  // MBM-303: mark/clear an item's "no receipt" explanation — item accounts
  // for itself without a matching receipt total once this is set.
  async function submitNoReceipt(itemId: string, reason: string | null) {
    setNoReceiptSubmitting(true)
    try {
      const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/items/${itemId}/no-receipt`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ reason }),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error || 'Failed to update item'); return }
      setNoReceiptItem(null)
      setNoReceiptText('')
      loadRequest()
    } catch {
      toast.error('Failed to update item')
    } finally {
      setNoReceiptSubmitting(false)
    }
  }

  if (!request) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="text-red-500 text-sm">Request not found</div>
      </div>
    )
  }

  const userId = session?.user?.id
  const isCreator = request.createdBy === userId

  const dataReady = !loading && !loadingBalance && !loadingAccountInfo
  const effectiveRequested = request.overrideAmount ?? request.requestedAmount
  const canEdit = request.canEditRequest
  const canSubmit = isCreator && request.status === 'DRAFT'
  const canApprove = request.canApprove
  const canCancel = isCreator && ['DRAFT', 'SUBMITTED'].includes(request.status)
  // MBM-333: a loan combo's items are paid as their own payments at the loan business
  const canMarkPaid = isCreator && !request.isBusinessLoan && ['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_PAID'].includes(request.status)
  const canReturn = request.canReturn
  const canRequestSettle = request.canRequestSettle
  const canConfirmSettle = request.canConfirmSettle
  const overrideAmountValid = !isNaN(parseFloat(overrideAmountStr)) && parseFloat(overrideAmountStr) > 0
  // MBM-335: open flags make the overall note optional
  const flaggedItems = request.sections.flatMap(s => s.items).filter(i => i.flagNote && !i.flagResolvedAt)
  const returnNoteValid = returnNoteInput.trim().length >= 10 || (flaggedItems.length > 0 && returnNoteInput.trim().length === 0)
  const canFlag = canReturn && request.status === 'SUBMITTED'
  const showReceiptBadges = !['DRAFT', 'SUBMITTED'].includes(request.status)

  const badge = STATUS_BADGE[request.status] ?? { label: request.status, className: 'bg-gray-100 text-gray-700' }

  const allItems = request.sections.flatMap(s => s.items)
  const totalPaid = allItems.reduce((sum, i) => sum + (i.paidAmount ?? 0), 0)
  const fundedItems = allItems.filter(i => !(i.approvedAmount !== null && i.approvedAmount === 0))

  return (
    <div className="space-y-6">
      {/* Back link */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <button
          onClick={() => router.push(`/expense-accounts/${accountId}`)}
          className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          Back to Account
        </button>
        {['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_PAID', 'PAID', 'SETTLE_REQUESTED', 'SETTLED'].includes(request.status) && accountInfo && (
          <a
            href={`/expense-accounts/${accountId}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-lg hover:bg-green-100 dark:hover:bg-green-900/40 transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
            </svg>
            {accountInfo.accountName} · {accountInfo.accountNumber}
          </a>
        )}
      </div>

      {/* Header card */}
      <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm p-6 space-y-4">
        {/* MBM-333: every return for changes, kept after resubmitting */}
        {request.returns.length > 0 ? (
          <ReturnHistory returns={request.returns} />
        ) : request.returnNote && request.status === 'DRAFT' && (
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg px-4 py-3 text-sm">
            <p className="font-medium text-yellow-800 dark:text-yellow-300">
              ↩ Returned for edits{request.returnedByUser ? ` by ${request.returnedByUser.name}` : ''}
            </p>
            <p className="mt-1 text-yellow-700 dark:text-yellow-400 italic">&ldquo;{request.returnNote}&rdquo;</p>
          </div>
        )}

        {/* MBM-333: business loan */}
        {request.isBusinessLoan && <BusinessLoanPanel request={request} />}

        {/* Expired banner */}
        {request.status === 'EXPIRED' && (
          <div className="bg-slate-50 dark:bg-slate-900/20 border border-slate-200 dark:border-slate-700 rounded-lg px-4 py-3 text-sm">
            <p className="font-medium text-slate-700 dark:text-slate-300">
              ⏰ Expired{request.expiredAt ? ` on ${fmtDate(request.expiredAt)}` : ''} — not paid within 30 days of submission
            </p>
            <p className="mt-1 text-slate-600 dark:text-slate-400 text-xs">
              Any funds that were approved for this request have been returned to the account. Resubmit it to try again.
            </p>
            {isCreator && (
              <button
                onClick={handleResubmit}
                disabled={resubmitting}
                className="mt-2 px-3 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-700 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50"
              >
                {resubmitting ? 'Resubmitting…' : '↻ Resubmit as New Request'}
              </button>
            )}
          </div>
        )}

        {/* Settle requested banner */}
        {request.status === 'SETTLE_REQUESTED' && (
          <div className="bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg px-4 py-3 text-sm">
            <p className="font-medium text-purple-800 dark:text-purple-300">
              💰 Awaiting settlement — <span className="font-bold">${request.remainingBalance.toFixed(2)}</span> to be returned to the cashier
            </p>
            <p className="mt-1 text-purple-700 dark:text-purple-400 text-xs">
              The requester has notified the cashier that they are returning the remaining change.
            </p>
          </div>
        )}

        {/* Settled banner */}
        {request.status === 'SETTLED' && (
          <div className="bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 rounded-lg px-4 py-3 text-sm">
            <p className="font-medium text-teal-800 dark:text-teal-300">
              ✓ Settled{request.settler ? ` by ${request.settler.name}` : ''}{request.settleConfirmedAt ? ` on ${fmtDate(request.settleConfirmedAt)}` : ''}
            </p>
            {request.settleNote && (
              <p className="mt-1 text-teal-700 dark:text-teal-400 italic">&ldquo;{request.settleNote}&rdquo;</p>
            )}
          </div>
        )}

        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 leading-tight">{request.title}</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
              Submitted by {request.creator.name} · {fmtDate(request.submittedAt ?? null)}
            </p>
          </div>
          <span className={`shrink-0 px-3 py-1 rounded-full text-sm font-medium ${badge.className}`}>
            {badge.label}
          </span>
        </div>

        {/* Amounts row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
            <div className="text-xs text-gray-500 dark:text-gray-400">Requested</div>
            <div className="text-lg font-bold text-gray-900 dark:text-gray-100">{fmt(effectiveRequested)}</div>
          </div>
          {request.approvedAmount !== null && (
            <div className={`rounded-lg p-3 ${request.status === 'PARTIALLY_APPROVED' || request.status === 'PARTIALLY_PAID' ? 'bg-orange-50 dark:bg-orange-900/20' : 'bg-green-50 dark:bg-green-900/20'}`}>
              <div className="text-xs text-gray-500 dark:text-gray-400">Approved</div>
              <div className={`text-lg font-bold ${request.status.startsWith('PARTIALLY') ? 'text-orange-700 dark:text-orange-400' : 'text-green-700 dark:text-green-400'}`}>
                {fmt(request.approvedAmount)}
              </div>
            </div>
          )}
          {request.paidAt && (
            <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-lg p-3">
              <div className="text-xs text-gray-500 dark:text-gray-400">Total Paid</div>
              <div className="text-lg font-bold text-emerald-700 dark:text-emerald-400">{fmt(totalPaid)}</div>
            </div>
          )}
        </div>

        {/* Approval details */}
        {request.approver && (
          <div className="text-sm text-gray-600 dark:text-gray-300">
            <span className="font-medium">{request.status.startsWith('PARTIALLY') ? 'Partially approved' : 'Approved'}</span>
            {' '}by {request.approver.name} on {fmtDate(request.approvedAt)}.
            {request.approvalNote && (
              <span className="block mt-1 text-gray-500 dark:text-gray-400 italic">"{request.approvalNote}"</span>
            )}
          </div>
        )}

        {request.notes && (
          <p className="text-sm text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-gray-700/50 rounded-lg px-4 py-2">{request.notes}</p>
        )}

        {/* MBM-336: what the cashier corrected before approving */}
        {request.cashierChanges && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
            <p className="font-semibold">
              ✏️ Changed by {request.cashierEditor?.name ?? 'the cashier'} before approval
              {request.cashierEditedAt && <span className="font-normal text-xs"> · {fmtDate(request.cashierEditedAt)}</span>}
            </p>
            <pre className="mt-1 whitespace-pre-wrap font-sans text-xs">{request.cashierChanges}</pre>
            {request.approvalNote && request.approver && (
              <p className="mt-1.5 text-xs"><span className="font-medium">Cashier&apos;s note:</span> <span className="italic">&ldquo;{request.approvalNote}&rdquo;</span></p>
            )}
          </div>
        )}

        {/* Action buttons */}
        <div className="flex gap-3 pt-2 flex-wrap">
          {canEdit && (
            <button
              onClick={() => router.push(`/expense-accounts/${accountId}/combo-requests/${requestId}/edit`)}
              className="px-4 py-2 text-sm font-medium text-blue-700 dark:text-blue-400 border border-blue-300 dark:border-blue-700 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
            >
              Edit Request
            </button>
          )}
          {/* MBM-336: the cashier fixes small things here instead of returning it */}
          {request.canCashierCorrect && (
            <button
              onClick={() => router.push(`/expense-accounts/${accountId}/combo-requests/${requestId}/edit`)}
              title="Change the request yourself (payee, description, amount…). You'll need to add an approval note so the requester knows what changed."
              className="px-4 py-2 text-sm font-medium text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-700 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-900/20 transition-colors"
            >
              ✎ Correct before approving
            </button>
          )}
          <button
            onClick={async () => {
              setDuplicating(true)
              try {
                const res = await fetch(`/api/expense-account/${accountId}/combo-requests/${requestId}/duplicate`, {
                  method: 'POST', credentials: 'include',
                })
                const json = await res.json()
                if (!res.ok) throw new Error(json.error || 'Failed to duplicate')
                router.push(`/expense-accounts/${accountId}/combo-requests/${json.newRequestId}/edit`)
              } catch (err: any) {
                toast.error(err.message || 'Could not duplicate request')
              } finally {
                setDuplicating(false)
              }
            }}
            disabled={duplicating}
            className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 transition-colors"
            title="Create a new draft pre-filled from this request"
          >
            {duplicating ? 'Duplicating...' : 'Duplicate'}
          </button>
          {canSubmit && (
            <button
              onClick={() => {
                setOverrideAmountStr(effectiveRequested.toFixed(2))
                setShowSubmitPanel(v => !v)
              }}
              disabled={!dataReady || submitting || flaggedItems.length > 0}
              title={flaggedItems.length > 0 ? `Fix the flagged item${flaggedItems.length === 1 ? '' : 's'} first: ${flaggedItems.map(i => i.description).join(', ')}` : undefined}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-blue-600 transition-colors"
            >
              {!dataReady ? 'Loading...' : 'Submit Request'}
            </button>
          )}
          {/* MBM-336: open flags block resubmitting — fix them in Edit Request */}
          {canSubmit && flaggedItems.length > 0 && (
            <span className="self-center text-xs text-red-600 dark:text-red-400">
              🚩 {flaggedItems.length} flagged item{flaggedItems.length === 1 ? '' : 's'} to fix: click <span className="font-semibold">Edit Request</span>, open {flaggedItems.length === 1 ? 'it' : 'each one'} and tick <span className="font-semibold">✓ Mark as fixed</span>
            </span>
          )}
          {canApprove && !request.canApproveLoan && (
            <span className="px-3 py-2 text-xs text-gray-500 dark:text-gray-400" title="Business loans also need the lending permission">
              🤝 Approving this loan needs the lending permission
            </span>
          )}
          {canApprove && request.canApproveLoan && (
            <button
              onClick={() => setShowApproveModal(true)}
              disabled={flaggedItems.length > 0}
              title={flaggedItems.length > 0 ? `${flaggedItems.length} flagged item${flaggedItems.length === 1 ? '' : 's'} not resolved — clear the flag, correct the item, or return the request for edits` : undefined}
              className="px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-green-600"
            >
              Approve Request
            </button>
          )}
          {/* MBM-336: open flags block approval */}
          {canApprove && request.canApproveLoan && flaggedItems.length > 0 && (
            <span className="self-center text-xs text-red-600 dark:text-red-400">
              🚩 {flaggedItems.length} flagged item{flaggedItems.length === 1 ? '' : 's'} open: clear {flaggedItems.length === 1 ? 'it' : 'them'} or return for edits to approve
            </span>
          )}
          {canReturn && (
            <button
              onClick={() => setShowReturnPanel(v => !v)}
              className="px-4 py-2 text-sm font-medium text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-700 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-900/20 transition-colors"
            >
              ↩ Return for Edits
            </button>
          )}
          {canRequestSettle && (
            <button
              onClick={() => setShowSettlePanel(v => !v)}
              className="px-4 py-2 text-sm font-medium text-purple-700 dark:text-purple-400 border border-purple-300 dark:border-purple-700 rounded-lg hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors"
            >
              💰 Request Settlement
            </button>
          )}
          {/* Requester status indicator when awaiting cashier confirmation */}
          {isCreator && request.status === 'SETTLE_REQUESTED' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 text-sm text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-700 rounded-lg">
              <span className="w-2 h-2 rounded-full bg-purple-400 animate-pulse" />
              Awaiting cashier confirmation
            </span>
          )}
          {/* Cashier-only confirm button — never shown to the request creator */}
          {canConfirmSettle && !isCreator && (
            <button
              onClick={() => setSettleConfirmPanel(v => !v)}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 transition-colors"
            >
              ✓ Confirm Change Received
            </button>
          )}
          {canCancel && (
            <button
              onClick={handleCancel}
              className="px-4 py-2 text-sm font-medium text-red-700 dark:text-red-400 border border-red-300 dark:border-red-700 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
            >
              Cancel Request
            </button>
          )}
          {!['DRAFT', 'CANCELLED'].includes(request.status) && (
            <button
              onClick={() => setShowVoucherModal(true)}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
              </svg>
              Print Voucher
            </button>
          )}
          {/* MBM-286: full receipt list, balance/status, submit-to-cashier,
              approve — everything ViewReceiptsModal already does, for the
              whole request rather than one item. */}
          {request.linkedPaymentId && (
            <button
              onClick={() => setShowReceipts(true)}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-teal-700 dark:text-teal-400 border border-teal-300 dark:border-teal-700 rounded-lg hover:bg-teal-50 dark:hover:bg-teal-900/20 transition-colors"
            >
              🧾 Manage Receipts
            </button>
          )}
          {/* MBM-336: after approval, one click to the account where the work
              continues — the loan's receiving account for a business loan */}
          {['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_PAID', 'PAID', 'SETTLE_REQUESTED'].includes(request.status) && (() => {
            const target = request.isBusinessLoan && request.loanExpenseAccount
              ? { id: request.loanExpenseAccount.id, name: request.loanExpenseAccount.accountName }
              : { id: accountId, name: accountInfo?.accountName ?? 'the expense account' }
            return (
              <button
                onClick={() => router.push(`/expense-accounts/${target.id}`)}
                title={request.isBusinessLoan ? 'The items were set up as payments there: pay them and add receipts' : 'Open the expense account'}
                className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
              >
                🏦 Go to {target.name} →
              </button>
            )
          })()}
        </div>

        {/* Inline return panel */}
        {showReturnPanel && (
          <div className="mt-2 p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg space-y-3">
            <p className="text-sm text-amber-800 dark:text-amber-300 font-medium">↩ Return this request for edits</p>
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Explain what the requester needs to change before they can resubmit. This note will be sent to them as a notification.
            </p>
            <div>
              <textarea
                rows={3}
                value={returnNoteInput}
                onChange={e => setReturnNoteInput(e.target.value)}
                placeholder='e.g. "Please add the payee for the school fees item and confirm the quantity for sugar."'
                className="w-full border border-amber-300 dark:border-amber-700 rounded-md px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-amber-400 resize-none"
              />
              <p className="text-xs text-amber-600 dark:text-amber-500 mt-1">
                {flaggedItems.length > 0 ? 'Optional — the flagged items say what to fix · or at least 10 characters' : 'Required · minimum 10 characters (or 🚩 flag the items that need fixing)'}
              </p>
            </div>
            {flaggedItems.length > 0 && (
              <div className="text-xs text-amber-800 dark:text-amber-300">
                <p className="font-medium">🚩 {flaggedItems.length} flagged item{flaggedItems.length === 1 ? '' : 's'} — the requester must fix each before resubmitting:</p>
                <ul className="mt-1 space-y-0.5 list-disc list-inside">
                  {flaggedItems.map(i => <li key={i.id}><span className="font-medium">{i.description}</span> — {i.flagNote}</li>)}
                </ul>
              </div>
            )}
            <div className="flex gap-2">
              <button
                onClick={handleReturn}
                disabled={!returnNoteValid || returning}
                className="px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {returning ? 'Returning...' : 'Confirm Return'}
              </button>
              <button
                onClick={() => { setShowReturnPanel(false); setReturnNoteInput('') }}
                className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Settle request panel — shown to requester */}
        {showSettlePanel && canRequestSettle && (
          <div className="mt-2 p-4 bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg space-y-3">
            <p className="text-sm text-purple-800 dark:text-purple-300 font-medium">💰 Request Settlement</p>
            <p className="text-xs text-purple-700 dark:text-purple-400">
              You spent less than the approved amount. Notify the cashier that you are returning the remaining change of{' '}
              <span className="font-semibold">${request.remainingBalance.toFixed(2)}</span>.
            </p>
            <div className="flex gap-2">
              <button
                onClick={handleSettleRequest}
                disabled={settleSubmitting}
                className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {settleSubmitting ? 'Sending…' : 'Notify Cashier'}
              </button>
              <button
                onClick={() => setShowSettlePanel(false)}
                className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Settle confirm panel — shown to cashier only, never the creator */}
        {settleConfirmPanel && canConfirmSettle && !isCreator && (
          <div className="mt-2 p-4 bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 rounded-lg space-y-3">
            <p className="text-sm text-teal-800 dark:text-teal-300 font-medium">✓ Confirm Change Received</p>
            <div className="flex items-center justify-between bg-teal-100 dark:bg-teal-900/40 border border-teal-300 dark:border-teal-700 rounded-lg px-4 py-3">
              <span className="text-xs text-teal-700 dark:text-teal-400 font-medium">Change to collect from requester</span>
              <span className="text-2xl font-bold text-teal-700 dark:text-teal-300 tracking-tight">
                ${request.remainingBalance.toFixed(2)}
              </span>
            </div>
            <p className="text-xs text-teal-700 dark:text-teal-400">
              Confirm that you have received the remaining change from the requester.
            </p>
            <div>
              <label className="block text-xs font-medium text-teal-700 dark:text-teal-400 mb-1">Note (optional)</label>
              <textarea
                rows={2}
                value={settleConfirmNote}
                onChange={e => setSettleConfirmNote(e.target.value)}
                placeholder="e.g. Received in cash."
                className="w-full border border-teal-300 dark:border-teal-700 rounded-md px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-400 resize-none"
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleSettleConfirm}
                disabled={settleSubmitting}
                className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {settleSubmitting ? 'Confirming…' : 'Confirm Receipt'}
              </button>
              <button
                onClick={() => { setSettleConfirmPanel(false); setSettleConfirmNote('') }}
                className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Inline submit panel */}
        {showSubmitPanel && (
          <div className="mt-2 p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg space-y-3">
            <p className="text-sm text-blue-800 dark:text-blue-300 font-medium">Submit this request</p>
            <p className="text-xs text-blue-700 dark:text-blue-400">
              You can adjust the amount below if the exact costs weren&apos;t known when the items were added.
            </p>
            <div>
              <label className="block text-xs font-medium text-blue-700 dark:text-blue-400 mb-1">Requested Amount ($)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={overrideAmountStr}
                onChange={e => setOverrideAmountStr(e.target.value)}
                className="w-48 border border-blue-300 dark:border-blue-700 rounded-md px-3 py-1.5 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleSubmit}
                disabled={submitting || !overrideAmountValid}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {submitting ? 'Submitting...' : 'Confirm Submit'}
              </button>
              <button
                onClick={() => setShowSubmitPanel(false)}
                className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* MBM-335: tell the cashier what to do with the items below */}
      {canFlag && (
        <div className="rounded-xl border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/20 px-5 py-3 text-sm text-blue-900 dark:text-blue-200">
          <p className="font-semibold">🔍 Review each item before approving</p>
          <p className="mt-0.5 text-blue-800 dark:text-blue-300">
            Check the description, payee, classification and amount below. If anything is wrong, click{' '}
            <span className="font-semibold text-red-600 dark:text-red-400">🚩 Flag item</span> and say what to fix. Then click{' '}
            <span className="font-semibold">Return for Edits</span>; the requester can&apos;t resubmit until every flagged item is fixed.
            {' '}Small mistakes you can fix yourself with <span className="font-semibold">✎ Correct before approving</span>; you&apos;ll then add a note when approving.
            {flaggedItems.length > 0 && <span className="font-semibold"> · {flaggedItems.length} item{flaggedItems.length === 1 ? '' : 's'} flagged so far</span>}
          </p>
        </div>
      )}

      {/* Sections */}
      {request.sections.map(section => {
        const sectionTotal = section.items.reduce((sum, i) => sum + Number(i.estimatedAmount || 0), 0)
        const sectionApproved = section.items.reduce((sum, i) => {
          if (i.approvedAmount !== null) return sum + i.approvedAmount
          return sum + Number(i.estimatedAmount || 0)
        }, 0)

        return (
          <div key={section.id} className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm overflow-hidden">
            {/* Section header */}
            <div className="flex items-center gap-3 px-5 py-3 bg-gray-50 dark:bg-gray-700/50 border-b border-gray-200 dark:border-gray-700">
              <span className="text-lg">{SECTION_ICONS[section.sectionType] ?? '📋'}</span>
              <div className="flex-1 min-w-0">
                <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                  {section.sectionName || SECTION_LABELS[section.sectionType] || section.sectionType}
                </span>
                {section.payeeType && (
                  <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                    👤 {payeeName(section) ?? section.payeeType}
                  </span>
                )}
                {section.notes && (
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{section.notes}</p>
                )}
              </div>
              <div className="text-sm font-semibold text-gray-700 dark:text-gray-300 shrink-0">{fmt(sectionTotal)}</div>
            </div>

            {/* Items */}
            <div className="divide-y divide-gray-100 dark:divide-gray-700">
              {section.items.map(item => {
                const isNotFunded = item.approvedAmount !== null && item.approvedAmount === 0
                const isFundedAndPaid = item.isPaid
                const canMarkThisItem = canMarkPaid && !item.isPaid && !isNotFunded

                return (
                  <div
                    key={item.id}
                    className={`px-5 py-3 flex items-start gap-4 ${isNotFunded ? 'opacity-60 bg-red-50 dark:bg-red-900/20' : ''}`}
                  >
                    {/* Status indicator */}
                    <div className="shrink-0 mt-0.5 flex flex-col items-start gap-1">
                      {isNotFunded ? (
                        <span className="text-xs bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 px-1.5 py-0.5 rounded">Not Funded</span>
                      ) : isFundedAndPaid ? (
                        <span className="text-xs bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 px-1.5 py-0.5 rounded">Paid</span>
                      ) : (
                        <span className="text-xs bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400 px-1.5 py-0.5 rounded">Pending</span>
                      )}
                      {/* MBM-303: whether this item has a matching receipt
                          total or a "no receipt" explanation — the gate the
                          cashier's final receipt approval enforces. */}
                      {!isNotFunded && showReceiptBadges && (
                        item.accountedFor ? (
                          <span className="text-xs bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400 px-1.5 py-0.5 rounded" title={item.noReceiptReason ?? undefined}>
                            ✅ Accounted
                          </span>
                        ) : (
                          (() => {
                            // MBM-336: click to add the receipt — on the item's own
                            // payment for a business loan, else on the request's payment
                            const loanPaymentId = request.isBusinessLoan ? (item as any).generatedPayment?.id as string | undefined : undefined
                            const canOpen = isCreator && (loanPaymentId || (request.linkedPaymentId && !request.isBusinessLoan))
                            if (!canOpen) return (
                              <span className="text-xs bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400 px-1.5 py-0.5 rounded">
                                ⚠️ Needs receipt
                              </span>
                            )
                            return (
                              <button
                                type="button"
                                onClick={() => loanPaymentId ? setLoanReceiptItem(item) : setReceiptItem(item)}
                                title="Add the receipt for this item"
                                className="text-xs bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400 px-1.5 py-0.5 rounded border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/40 underline-offset-2 hover:underline"
                              >
                                ⚠️ Needs receipt →
                              </button>
                            )
                          })()
                        )
                      )}
                    </div>

                    {/* Description + meta */}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 dark:text-gray-100">{item.description}</p>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                        {(item as any).vehicle && ( // MBM-344: a vehicle cost — in Fleet Management once approved
                          <span className="text-teal-700 dark:text-teal-300">🚗 {(item as any).vehicle.licensePlate} · {VEHICLE_EXPENSE_TYPES.find(t => t.value === (item as any).vehicleExpenseType)?.label ?? (item as any).vehicleExpenseType}</span>
                        )}
                        {(item.quantity !== null || item.unit) && (
                          <span><span className="font-medium text-gray-600 dark:text-gray-300">Qty:</span> {[item.quantity, item.unit].filter(Boolean).join(' ')}</span>
                        )}
                        {item.payeeType && (() => {
                          // MBM-330: show the payee's name, linked to their payee history
                          const ref = payeeRefFromItem(item)
                          const href = ref ? payeeHistoryHref(ref.type, ref.id, ref.name) : null
                          return (
                            <span>Payee:{' '}
                              {ref && href
                                ? <a href={href} className="text-teal-600 dark:text-teal-400 underline decoration-dotted hover:decoration-solid" title={`Open ${ref.name}'s payee history`}>{ref.name}</a>
                                : (item.payeePerson?.fullName ?? item.payeeUser?.name ?? item.payeeEmployee?.fullName ?? item.payeeBusiness?.name ?? item.payeeSupplier?.name ?? item.payeeType)}
                            </span>
                          )
                        })()}
                        {!item.payeeType && section.payeeType && (
                          <span title="This item uses the section's payee"><span className="font-medium text-gray-600 dark:text-gray-300">Payee:</span> ↳ {payeeName(section) ?? section.payeeType} <span className="italic">(section payee)</span></span>
                        )}
                        {item.category && (
                          <span title="Domain › Category › Sub-category">
                            <span className="font-medium text-gray-600 dark:text-gray-300">Category:</span>{' '}
                            {item.category.domain && <>{item.category.domain.emoji} {item.category.domain.name} › </>}
                            {item.category.emoji} {item.category.name}
                            {item.subcategory && <> › {item.subcategory.emoji} {item.subcategory.name}</>}
                          </span>
                        )}
                        {item.receiptNumber && <span>Receipt: {item.receiptNumber}</span>}
                        {item.paidAt && <span>Paid {fmtDate(item.paidAt)}</span>}
                        {item.notes && <span><span className="font-medium text-gray-600 dark:text-gray-300">Notes:</span> <span className="italic">{item.notes}</span></span>}
                      </div>
                      {item.noReceiptReason && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5 italic">🚫 No receipt — {item.noReceiptReason}</p>
                      )}
                      {/* MBM-335: cashier's flag on this item */}
                      {item.flagNote && (
                        <div className={`mt-1.5 text-xs rounded px-2 py-1 border ${item.flagResolvedAt ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-800 dark:text-green-300' : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'}`}>
                          <span className="font-medium">🚩 {item.flaggedByUser?.name ?? 'Cashier'}:</span> {item.flagNote}
                          {item.flagResolvedAt && (
                            <div className="mt-0.5">✅ Fixed by the requester{item.flagResponse ? <> — &ldquo;{item.flagResponse}&rdquo;</> : ''}</div>
                          )}
                        </div>
                      )}
                      {canFlag && flagEditId === item.id && (
                        <div className="mt-1.5 flex gap-1.5 items-start">
                          <input
                            autoFocus
                            value={flagText}
                            onChange={e => setFlagText(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter' && flagText.trim().length >= 3) saveFlag(item.id, { note: flagText }) }}
                            placeholder='What needs fixing? e.g. "Wrong payee — should be Mr Moyo"'
                            className="flex-1 min-w-0 border border-red-300 dark:border-red-700 rounded px-2 py-1 text-xs bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-red-400"
                          />
                          <button type="button" disabled={flagSaving || flagText.trim().length < 3} onClick={() => saveFlag(item.id, { note: flagText })} className="text-xs px-2 py-1 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">Save</button>
                          <button type="button" onClick={() => { setFlagEditId(null); setFlagText('') }} className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300">Cancel</button>
                        </div>
                      )}

                      <ComboItemPaidTo payments={item.receiptPayments} />
                    </div>

                    {/* Amounts */}
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                        {item.estimatedAmount !== null ? fmt(item.estimatedAmount) : '—'}
                      </div>
                      {item.approvedAmount !== null && item.approvedAmount !== 0 && item.approvedAmount !== item.estimatedAmount && (
                        <div className="text-xs text-green-600 dark:text-green-400">Approved: {fmt(item.approvedAmount)}</div>
                      )}
                      {item.paidAmount !== null && (
                        <div className="text-xs text-emerald-600 dark:text-emerald-400">Paid: {fmt(item.paidAmount)}</div>
                      )}
                      {item.receiptedAmount > 0 && (
                        <div className="text-xs text-teal-600 dark:text-teal-400">Receipted: {fmt(item.receiptedAmount)}</div>
                      )}
                    </div>

                    {/* Actions — Mark Paid (funded flag) and Add Receipt (actual
                        supplier + amount capture, MBM-286) are independent:
                        an item can get several receipts over time, from
                        different suppliers than it was originally planned
                        for, whether or not it's been flagged Mark Paid. */}
                    <div className="shrink-0 flex flex-col items-end gap-1">
                      {/* MBM-335: cashier flags this item for the requester to fix */}
                      {canFlag && flagEditId !== item.id && (
                        <>
                          <button
                            type="button"
                            onClick={() => { setFlagEditId(item.id); setFlagText(item.flagResolvedAt ? '' : (item.flagNote ?? '')) }}
                            className="text-xs font-medium text-red-600 dark:text-red-400 border border-red-300 dark:border-red-700 hover:bg-red-50 dark:hover:bg-red-900/20 px-2.5 py-1 rounded transition-colors"
                          >
                            {!item.flagNote ? '🚩 Flag item' : item.flagResolvedAt ? '🚩 Flag again' : '✎ Edit flag'}
                          </button>
                          {item.flagNote && (
                            <button type="button" disabled={flagSaving} onClick={() => saveFlag(item.id, { clear: true })} className="text-xs text-gray-500 dark:text-gray-400 hover:underline">
                              Clear flag
                            </button>
                          )}
                        </>
                      )}
                      {canMarkThisItem && (
                        <button
                          onClick={() => setMarkPaidItem(item)}
                          className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 border border-blue-200 dark:border-blue-700 hover:border-blue-400 dark:hover:border-blue-500 px-2 py-1 rounded transition-colors"
                        >
                          Mark Paid
                        </button>
                      )}
                      {canMarkPaid && !isNotFunded && request.linkedPaymentId && (
                        <button
                          onClick={() => setReceiptItem(item)}
                          className="text-xs text-teal-600 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 border border-teal-200 dark:border-teal-700 hover:border-teal-400 dark:hover:border-teal-500 px-2 py-1 rounded transition-colors"
                        >
                          🧾 Add Receipt
                        </button>
                      )}
                      {/* MBM-303: only the requester (or admin) marks/clears
                          a "no receipt" explanation — same authority as who
                          can submit receipts for this request. */}
                      {canMarkPaid && !isNotFunded && (
                        <button
                          onClick={() => { setNoReceiptItem(item); setNoReceiptText(item.noReceiptReason ?? '') }}
                          className="text-xs text-amber-600 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 border border-amber-200 dark:border-amber-700 hover:border-amber-400 dark:hover:border-amber-500 px-2 py-1 rounded transition-colors"
                        >
                          {item.noReceiptReason ? '🚫 Edit No-Receipt' : '🚫 No Receipt'}
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}

      {/* Totals footer */}
      <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm px-6 py-4">
        <div className="flex flex-col gap-1 items-end text-sm">
          <div className="flex justify-between w-full max-w-xs">
            <span className="text-gray-600 dark:text-gray-400">Requested Total</span>
            <span className="font-medium text-gray-900 dark:text-gray-100">{fmt(effectiveRequested)}</span>
          </div>
          {request.approvedAmount !== null && (
            <div className="flex justify-between w-full max-w-xs">
              <span className="text-gray-600 dark:text-gray-400">Approved Total</span>
              <span className="font-medium text-green-700 dark:text-green-400">{fmt(request.approvedAmount)}</span>
            </div>
          )}
          {totalPaid > 0 && (
            <div className="flex justify-between w-full max-w-xs border-t border-gray-200 dark:border-gray-700 pt-1 mt-1">
              <span className="font-semibold text-gray-800 dark:text-gray-200">Total Paid Out</span>
              <span className="font-bold text-emerald-700 dark:text-emerald-400">{fmt(totalPaid)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Approve modal */}
      {showApproveModal && (
        <ComboRequestApproveModal
          isOpen={showApproveModal}
          onClose={() => setShowApproveModal(false)}
          onSuccess={() => { setShowApproveModal(false); loadRequest(); loadBalance() }}
          accountId={accountId}
          requestId={requestId}
          requestTitle={request.title}
          requestedAmount={request.requestedAmount}
          overrideAmount={request.overrideAmount}
          sections={request.sections}
          availableBalance={availableBalance}
          loanBusinessName={request.isBusinessLoan ? (request.loanBusiness?.name ?? 'the business') : undefined}
          loanAccountName={request.loanExpenseAccount?.accountName ?? null}
          cashierChanges={request.cashierEditedAt ? request.cashierChanges ?? null : null}
        />
      )}

      {/* MBM-303: "No Receipt" explanation prompt — inline rather than a
          separate modal file, since it's a single required text field. */}
      {noReceiptItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">No Receipt</h2>
              <button onClick={() => { setNoReceiptItem(null); setNoReceiptText('') }} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors">×</button>
            </div>
            <div className="px-6 py-4 space-y-3">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{noReceiptItem.description}</p>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Why isn't there a receipt for this? <span className="text-red-500">*</span></label>
                {noReceiptReasons.length > 0 && (
                  <div className="mb-2">
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Pick a reason used before, or type a new one:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {noReceiptReasons.map(r => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setNoReceiptText(r)}
                          className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${noReceiptText.trim().toLowerCase() === r.toLowerCase()
                            ? 'bg-amber-100 dark:bg-amber-900/40 border-amber-400 dark:border-amber-600 text-amber-800 dark:text-amber-200'
                            : 'bg-gray-50 dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600'}`}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <textarea
                  value={noReceiptText}
                  onChange={e => setNoReceiptText(e.target.value)}
                  placeholder="e.g. Informal vendor, no receipt given"
                  rows={3}
                  autoFocus
                  className="w-full border border-gray-300 dark:border-gray-600 rounded-lg px-4 py-2 text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-amber-500 resize-none"
                />
              </div>
            </div>
            <div className="flex justify-between gap-3 px-6 py-4 border-t border-gray-200 dark:border-gray-700">
              {noReceiptItem.noReceiptReason && (
                <button
                  onClick={() => submitNoReceipt(noReceiptItem.id, null)}
                  disabled={noReceiptSubmitting}
                  className="px-4 py-2 text-sm text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 disabled:opacity-50 transition-colors"
                >
                  Clear mark
                </button>
              )}
              <div className="flex gap-3 ml-auto">
                <button
                  onClick={() => { setNoReceiptItem(null); setNoReceiptText('') }}
                  className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => submitNoReceipt(noReceiptItem.id, noReceiptText.trim())}
                  disabled={noReceiptSubmitting || noReceiptText.trim().length === 0}
                  className="px-4 py-2 text-sm font-medium text-amber-700 dark:text-amber-300 border border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40 disabled:opacity-50 transition-colors"
                >
                  {noReceiptSubmitting ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mark paid modal */}
      {markPaidItem && (
        <ComboMarkPaidModal
          isOpen={!!markPaidItem}
          onClose={() => setMarkPaidItem(null)}
          onSuccess={() => { setMarkPaidItem(null); loadRequest() }}
          accountId={accountId}
          requestId={requestId}
          itemId={markPaidItem.id}
          itemDescription={markPaidItem.description}
          approvedAmount={markPaidItem.approvedAmount}
          estimatedAmount={markPaidItem.estimatedAmount}
        />
      )}

      {/* Voucher modal */}
      {showVoucherModal && (
        <ComboVoucherModal
          isOpen={showVoucherModal}
          onClose={() => setShowVoucherModal(false)}
          request={request}
          accountName={accountInfo?.accountName ?? ''}
          accountNumber={accountInfo?.accountNumber ?? ''}
        />
      )}

      {/* MBM-286: item-level "Add Receipt" — opens straight into the add
          form, tagged to this planned item, pre-filled with (but not locked
          to) its planned payee. */}
      {receiptItem && request.linkedPaymentId && (
        <ViewReceiptsModal
          paymentId={request.linkedPaymentId}
          paymentAmount={Number(request.approvedAmount ?? request.requestedAmount)}
          paymentDescription={request.title}
          presetComboItemId={receiptItem.id}
          presetPayee={payeeRefFromItem(receiptItem)}
          onClose={() => setReceiptItem(null)}
          onReceiptsChanged={loadRequest}
        />
      )}

      {/* MBM-336: a business-loan item — receipts go on its own payment at the loan business */}
      {loanReceiptItem && (loanReceiptItem as any).generatedPayment?.id && (
        <ViewReceiptsModal
          paymentId={(loanReceiptItem as any).generatedPayment.id}
          paymentAmount={Number((loanReceiptItem as any).generatedPayment.amount ?? loanReceiptItem.estimatedAmount ?? 0)}
          paymentDescription={loanReceiptItem.description}
          presetPayee={payeeRefFromItem(loanReceiptItem)}
          onClose={() => setLoanReceiptItem(null)}
          onReceiptsChanged={loadRequest}
        />
      )}

      {/* MBM-286: request-level receipts — full list, balance/status,
          submit-to-cashier, approve. */}
      {showReceipts && request.linkedPaymentId && (
        <ViewReceiptsModal
          paymentId={request.linkedPaymentId}
          paymentAmount={Number(request.approvedAmount ?? request.requestedAmount)}
          paymentDescription={request.title}
          onClose={() => setShowReceipts(false)}
          onReceiptsChanged={loadRequest}
        />
      )}
    </div>
  )
}

// MBM-333: business-loan combo — where the money goes, and (once approved)
// the loan, the deposit and each item's payment at the loan business
function BusinessLoanPanel({ request }: { request: ComboRequest }) {
  const business = request.loanBusiness?.name ?? 'the business'
  const account = request.loanExpenseAccount
  const loan = request.outgoingLoan
  // MBM-373: each item with who it's paid to (its own payee, else the section's)
  // MBM-374: with a link to that payee's payment history
  const items = request.sections.flatMap(s => s.items.map(i => ({ ...i, paidTo: payeeLink(i as any) ?? payeeLink(s as any) })))
  const deposit = loan?.disbursement_deposits[0]
  const paid = items.filter(i => i.generatedPayment?.status === 'PAID').length

  return (
    <div className="bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg px-4 py-3 text-sm space-y-2">
      <p className="font-medium text-indigo-900 dark:text-indigo-200">
        🤝 Business loan to {business}
        {account && <span className="font-normal text-indigo-700 dark:text-indigo-300"> · into {account.accountName} ({account.accountNumber})</span>}
      </p>
      {!loan ? (
        <p className="text-xs text-indigo-800 dark:text-indigo-300">
          When approved, the full total is lent to {business}, deposited into {account?.accountName ?? 'its expense account'}, and set up
          there as one approved payment per item. {business} then owes it back to this account.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <div className="bg-white dark:bg-gray-800 rounded-md px-3 py-2">
              <div className="text-gray-500 dark:text-gray-400">Loan</div>
              <div className="font-semibold text-gray-900 dark:text-gray-100">{loan.loanNumber} · {loan.status.replace(/_/g, ' ').toLowerCase()}</div>
              <div className="text-gray-600 dark:text-gray-300">{fmt(loan.remainingBalance)} of {fmt(loan.principalAmount)} still owed</div>
            </div>
            <div className="bg-white dark:bg-gray-800 rounded-md px-3 py-2">
              <div className="text-gray-500 dark:text-gray-400">Deposited at {business}</div>
              <div className="font-semibold text-gray-900 dark:text-gray-100">{deposit ? fmt(deposit.amount) : '—'}</div>
              <div className="text-gray-600 dark:text-gray-300">{deposit ? fmtDate(deposit.depositDate) : ''}</div>
            </div>
            <div className="bg-white dark:bg-gray-800 rounded-md px-3 py-2">
              <div className="text-gray-500 dark:text-gray-400">Item payments</div>
              <div className="font-semibold text-gray-900 dark:text-gray-100">{paid} of {items.length} paid</div>
              {account && (
                <a href={`/expense-accounts/${account.id}`} className="text-indigo-700 dark:text-indigo-300 hover:underline">Open {account.accountName} →</a>
              )}
            </div>
          </div>
          <ul className="text-sm divide-y divide-indigo-100 dark:divide-indigo-800">
            {items.map(i => (
              <li key={i.id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 truncate">
                  <span className="font-medium text-gray-900 dark:text-gray-100">{i.description}</span>
                  {i.paidTo && (
                    <span className="text-gray-700 dark:text-gray-200">
                      {' · 👤 '}
                      <Link
                        href={i.paidTo.href}
                        title={`Payments to ${i.paidTo.name}`}
                        className="text-indigo-700 dark:text-indigo-300 underline decoration-dotted underline-offset-2 hover:decoration-solid"
                      >
                        {i.paidTo.name}
                      </Link>
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-gray-800 dark:text-gray-100">
                  {i.generatedPayment ? `${fmt(Number(i.generatedPayment.amount))} · ${i.generatedPayment.status.toLowerCase()}` : '—'}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-indigo-800 dark:text-indigo-300">
            Pay these items and add their receipts from {account?.accountName ?? `${business}'s account`}. Repayments are recorded on the loan, under this account&apos;s Lent out tab.
          </p>
        </>
      )}
    </div>
  )
}
