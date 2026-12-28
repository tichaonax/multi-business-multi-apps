/** MBM-403 Phase 2: the business's drawer float (cash always left in the drawer when loans are repaid). */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { getEffectivePermissions } from '@/lib/permission-utils'
import { createAuditLog } from '@/lib/audit'

export async function PATCH(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  const businessId: string = body.businessId
  const drawerFloat = Math.round(Number(body.drawerFloat) * 100) / 100
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  if (body.drawerFloat === '' || body.drawerFloat == null || !Number.isFinite(drawerFloat) || drawerFloat < 0 || drawerFloat > 1000000) {
    return NextResponse.json({ error: 'Float must be an amount of 0 or more' }, { status: 400 })
  }
  const perms = getEffectivePermissions(user, businessId)
  if (user.role !== 'admin' && !perms.canApproveInternalBorrowing) {
    return NextResponse.json({ error: 'You need "Approve Borrowing Between Accounts" to change the float' }, { status: 403 })
  }
  const before = await prisma.businesses.findUnique({ where: { id: businessId }, select: { drawerFloat: true } })
  if (!before) return NextResponse.json({ error: 'Business not found' }, { status: 404 })
  await prisma.businesses.update({ where: { id: businessId }, data: { drawerFloat } })
  await createAuditLog({
    userId: user.id,
    action: 'BUSINESS_UPDATED',
    entityType: 'Business',
    entityId: businessId,
    businessId,
    oldValues: { drawerFloat: Number(before.drawerFloat) },
    newValues: { drawerFloat },
  }).catch(e => console.error('MBM-403 audit (float):', e))
  return NextResponse.json({ success: true, data: { drawerFloat } })
}
