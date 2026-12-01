/**
 * MBM-384 (B1): deactivate / reactivate a business — system administrator only.
 * PATCH { isActive: false } — as Business Management's deactivation did
 *   (memberships switched off, data kept); { isActive: true } — switched back on.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { runForOrganization } from '@/lib/organization-context'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization, auditFor } from '@/lib/system/organization-routes'
import { deleteBusinessSoft } from '@/lib/business-deletion-service'

type Ctx = { params: Promise<{ orgId: string; businessId: string }> }

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  const { admin, org } = r
  const { businessId } = await params
  const audit = auditFor(admin, org.id)
  const body = await req.json().catch(() => ({}))
  if (typeof body.isActive !== 'boolean') return NextResponse.json({ error: 'isActive (true / false) is required' }, { status: 400 })
  const action = body.isActive ? 'BUSINESS_REACTIVATE' : 'BUSINESS_DEACTIVATE'
  try {
    const result = await runForOrganization(org.id, async () => {
      const business = await prisma.businesses.findUnique({ where: { id: businessId }, select: { id: true, name: true, isActive: true, isUmbrellaBusiness: true } })
      if (!business) return { status: 404, error: 'Business not found' }
      if (business.isUmbrellaBusiness) return { status: 409, error: 'The umbrella business is always on' }
      if (business.isActive === body.isActive) return { status: 200, business, note: 'No change' }
      if (!body.isActive) {
        const res = await deleteBusinessSoft(businessId, null)
        if (!res.success) return { status: 400, error: res.error }
        return { status: 200, business: { ...business, isActive: false }, note: res.warning }
      }
      const updated = await prisma.businesses.update({ where: { id: businessId }, data: { isActive: true, updatedAt: new Date() } })
      await prisma.auditLogs.create({
        data: {
          action: 'BUSINESS_REACTIVATED', entityType: 'Business', entityId: businessId,
          details: { by: 'system administrator', email: admin.email },
        } as any,
      }).catch(e => console.warn('[system] business audit log failed', e))
      return { status: 200, business: { ...business, isActive: updated.isActive } }
    })
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
    if (result.note !== 'No change') {
      await audit({ action, targetType: 'business', targetId: businessId, outcome: 'SUCCESS', details: { name: result.business.name, note: result.note ?? null } })
    }
    return NextResponse.json(result)
  } catch (err: any) {
    await audit({ action, targetType: 'business', targetId: businessId, outcome: 'FAILURE', details: { error: String(err?.message || err).slice(0, 1000) } }).catch(() => {})
    return systemErrorResponse(err, 'Could not change the business')
  }
}
