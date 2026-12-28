/** MBM-403 Phase 2: "Repay now" — same rule as the EOD repayment (spare money only, oldest first). */
import { NextRequest, NextResponse } from 'next/server'
import { getServerUser } from '@/lib/get-server-user'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { repayLoansForBusiness } from '@/lib/internal-loans'

export async function POST(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { businessId } = await request.json().catch(() => ({}))
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  const perms = getEffectivePermissions(user, businessId)
  if (user.role !== 'admin' && !perms.canApproveInternalBorrowing) {
    return NextResponse.json({ error: 'You need "Approve Borrowing Between Accounts" to repay loans' }, { status: 403 })
  }
  try {
    const repaid = await repayLoansForBusiness(businessId, user.id, 'MANUAL')
    const total = Math.round(repaid.reduce((s, r) => s + r.amount, 0) * 100) / 100
    return NextResponse.json({
      success: true,
      message: repaid.length
        ? `Repaid $${total.toFixed(2)}: ` + repaid.map(r => `$${r.amount.toFixed(2)} to "${r.lenderName}" from ${r.fromLabel}`).join('; ')
        : 'Nothing repaid — no spare money yet (cash waiting to be paid out and the drawer float are kept).',
      data: { repaid, total },
    })
  } catch (e: any) {
    console.error('[internal-loans/repay]', e)
    return NextResponse.json({ error: 'Repayment failed' }, { status: 500 })
  }
}
