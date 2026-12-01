/**
 * MBM-384 phase 6: revoke an enrolled device (system administrator).
 * PATCH { revoked: true } → { device }
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization } from '@/lib/system/organization-routes'
import { revokeDevice, EnrolmentError } from '@/lib/system/devices'

type Ctx = { params: Promise<{ orgId: string; deviceId: string }> }

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params)
  if ('response' in r) return r.response
  const body = await req.json().catch(() => ({}))
  if (body.revoked !== true) return NextResponse.json({ error: 'Only { revoked: true } is supported' }, { status: 400 })
  const { deviceId } = await params
  try {
    const d = await revokeDevice(r.org.id, deviceId, r.admin)
    return NextResponse.json({ device: { id: d.id, name: d.name, revokedAt: d.revokedAt } })
  } catch (err: any) {
    if (err instanceof EnrolmentError) return NextResponse.json({ error: err.message }, { status: err.status })
    return systemErrorResponse(err, 'Could not revoke the device')
  }
}
