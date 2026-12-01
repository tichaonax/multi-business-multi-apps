/**
 * MBM-384: device enrolment codes and enrolled devices (system administrator).
 * GET  — codes (never the code itself) and the organization's devices
 * POST — { deviceType, hours? (1–168, default 24) } → the code, shown once
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemDb } from '@/lib/system-db'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization, auditFor } from '@/lib/system/organization-routes'
import { createEnrolmentCode, DEVICE_TYPES } from '@/lib/system/enrolment-codes'

type Ctx = { params: Promise<{ orgId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params)
  if ('response' in r) return r.response
  try {
    const db = systemDb()
    const [codes, devices] = await Promise.all([
      db.deviceEnrolmentCodes.findMany({
        where: { organizationId: r.org.id },
        select: { id: true, deviceType: true, codePrefix: true, expiresAt: true, usedAt: true, usedByDeviceId: true, createdBy: true, createdAt: true },
        orderBy: { createdAt: 'desc' }, take: 50,
      }),
      db.devices.findMany({
        where: { organizationId: r.org.id },
        select: { id: true, deviceType: true, name: true, keyPrefix: true, enrolledAt: true, lastSeenAt: true, revokedAt: true },
        orderBy: { enrolledAt: 'desc' },
      }),
    ])
    return NextResponse.json({ deviceTypes: DEVICE_TYPES, codes, devices })
  } catch (err) {
    return systemErrorResponse(err, 'Could not list enrolment codes')
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  const body = await req.json().catch(() => ({}))
  if (!DEVICE_TYPES.includes(body.deviceType)) {
    return NextResponse.json({ error: `Device type must be one of ${DEVICE_TYPES.join(', ')}` }, { status: 400 })
  }
  try {
    const created = await createEnrolmentCode(r.org.id, body.deviceType, Number(body.hours) || 24, r.admin.email)
    await auditFor(r.admin, r.org.id)({
      action: 'ENROLMENT_CODE_CREATE', targetType: 'enrolment-code', targetId: created.id, outcome: 'SUCCESS',
      details: { deviceType: created.deviceType, codePrefix: created.codePrefix, expiresAt: created.expiresAt },
    })
    return NextResponse.json(created, { status: 201 })
  } catch (err) {
    return systemErrorResponse(err, 'Could not create the code')
  }
}
