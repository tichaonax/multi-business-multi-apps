/**
 * MBM-384 (B1): an organization's businesses, registered by the system
 * administrator. This is the one place the system administrator writes into
 * an organization's database; every write is in the system audit trail.
 * GET  — every business (active and not)
 * POST — register one: only business types the organization is licensed for
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { runForOrganization } from '@/lib/organization-context'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization, auditFor } from '@/lib/system/organization-routes'
import { organizationLicences, allowedBusinessTypes } from '@/lib/licensing/licences'
import { createBusinessWithAccounts } from '@/lib/businesses/create-business'

type Ctx = { params: Promise<{ orgId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  try {
    const [businesses, licences] = await Promise.all([
      runForOrganization(r.org.id, () => prisma.businesses.findMany({
        select: { id: true, name: true, type: true, shortName: true, isActive: true, isUmbrellaBusiness: true, address: true, phone: true, displayColor: true, createdAt: true },
        orderBy: [{ isUmbrellaBusiness: 'desc' }, { isActive: 'desc' }, { name: 'asc' }],
      })),
      organizationLicences(r.org.id),
    ])
    return NextResponse.json({ businesses, allowedTypes: allowedBusinessTypes(licences) })
  } catch (err) {
    return systemErrorResponse(err, 'Could not list businesses')
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  const { admin, org } = r
  const audit = auditFor(admin, org.id)
  const body = await req.json().catch(() => ({}))
  try {
    const allowed = allowedBusinessTypes(await organizationLicences(org.id))
    if (!allowed.includes(String(body.type))) {
      return NextResponse.json({ error: `${org.name} isn't licensed for "${body.type}" businesses` }, { status: 403 })
    }
    const business = await runForOrganization(org.id, async () => {
      // Recorded as created by the organization's first local admin (the
      // system administrator isn't a user there); the audit trail has who really did it
      const creator = await prisma.users.findFirst({ where: { role: 'admin', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } })
      if (!creator) throw Object.assign(new Error(`${org.name} has no active local admin to own the business`), { status: 409 })
      return createBusinessWithAccounts({
        name: body.name, type: body.type, description: body.description, address: body.address,
        phone: body.phone, displayColor: body.displayColor,
      }, creator.id)
    })
    await audit({
      action: 'BUSINESS_CREATE', targetType: 'business', targetId: business.id, outcome: 'SUCCESS',
      details: { name: business.name, type: business.type, shortName: business.shortName },
    })
    return NextResponse.json({ business }, { status: 201 })
  } catch (err: any) {
    await audit({
      action: 'BUSINESS_CREATE', targetType: 'business', outcome: 'FAILURE',
      details: { name: body?.name, type: body?.type, error: String(err?.message || err).slice(0, 1000) },
    }).catch(() => {})
    if (err?.status) return NextResponse.json({ error: err.message }, { status: err.status })
    return systemErrorResponse(err, 'Could not register the business')
  }
}
