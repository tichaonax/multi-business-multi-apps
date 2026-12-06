/**
 * MBM-384: one organization (system administrator only).
 * GET   — the organization
 * PATCH — { name?, isActive? }. The default organization (today's data) can't be switched off.
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemDb } from '@/lib/system-db'
import { loadOrganizations } from '@/lib/organizations'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization, auditFor } from '@/lib/system/organization-routes'

type Ctx = { params: Promise<{ orgId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params)
  if ('response' in r) return r.response
  return NextResponse.json({ organization: r.org })
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params)
  if ('response' in r) return r.response
  const { admin, org } = r
  const body = await req.json().catch(() => ({}))
  const data: { name?: string; isActive?: boolean } = {}
  if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim()
  if (typeof body.isActive === 'boolean') data.isActive = body.isActive
  if (!Object.keys(data).length) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  if (data.isActive === false && org.isDefault) {
    return NextResponse.json({ error: 'The default organization can\'t be switched off' }, { status: 409 })
  }
  try {
    const updated = await systemDb().organizations.update({ where: { id: org.id }, data, omit: { backupSealKey: true } }) // MBM-393: never to a browser
    await loadOrganizations()
    await auditFor(admin, org.id)({
      action: 'ORGANIZATION_UPDATE', targetType: 'organization', targetId: org.id, outcome: 'SUCCESS',
      details: { before: { name: org.name, isActive: org.isActive }, after: data },
    })
    return NextResponse.json({ organization: updated })
  } catch (err) {
    return systemErrorResponse(err, 'Could not update the organization')
  }
}
