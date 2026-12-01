/**
 * MBM-384: an organization's module licences (system administrator only).
 * GET — every licensable module with its licence and state (ON / GRACE / OFF)
 * PUT — { moduleKey, status: ACTIVE | TRIAL | SUSPENDED | NONE, expiresAt?, notes? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization } from '@/lib/system/organization-routes'
import { LICENSABLE_MODULES, organizationLicences, licenceState, setLicence, GRACE_DAYS } from '@/lib/licensing/licences'

type Ctx = { params: Promise<{ orgId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params)
  if ('response' in r) return r.response
  try {
    const licences = await organizationLicences(r.org.id)
    return NextResponse.json({
      graceDays: GRACE_DAYS,
      modules: LICENSABLE_MODULES.map(m => {
        const row = licences.get(m.key)
        return { key: m.key, name: m.name, category: m.category, description: m.description, requires: m.requires ?? [], businessTypes: m.businessTypes ?? [], licence: row ?? null, ...licenceState(row) }
      }),
    })
  } catch (err) {
    return systemErrorResponse(err, 'Could not read the licences')
  }
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params)
  if ('response' in r) return r.response
  const body = await req.json().catch(() => ({}))
  try {
    const licence = await setLicence(r.org.id, { moduleKey: body.moduleKey, status: body.status, expiresAt: body.expiresAt, notes: body.notes }, r.admin)
    return NextResponse.json({ licence })
  } catch (err) {
    return systemErrorResponse(err, 'Could not change the licence')
  }
}
