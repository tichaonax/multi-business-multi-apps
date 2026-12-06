/**
 * MBM-384: organizations (system administrator only).
 * GET  — every organization, with its user and licence counts
 * POST — register one: its own database, migrations, reference data, first
 *        local admin, umbrella business (src/lib/system/organization-setup.ts)
 */
import { NextRequest, NextResponse } from 'next/server'
import { systemDb, writeSystemAudit } from '@/lib/system-db'
import { requireSystemAdmin, systemErrorResponse } from '@/lib/system/system-auth'
import { registerOrganization } from '@/lib/system/organization-setup'
import { organizationMode } from '@/lib/organizations'
import { getMigrationStatus } from '@/lib/migration-status'

export async function GET() {
  const auth = await requireSystemAdmin()
  if ('response' in auth) return auth.response
  try {
    const db = systemDb()
    const [organizations, users, licences] = await Promise.all([
      db.organizations.findMany({ orderBy: { createdAt: 'asc' }, omit: { backupSealKey: true } }), // MBM-393: never to a browser
      db.userDirectory.groupBy({ by: ['organizationId'], _count: { _all: true } }),
      db.organizationLicenses.groupBy({ by: ['organizationId'], _count: { _all: true } }),
    ])
    const count = (rows: { organizationId: string; _count: { _all: number } }[], id: string) => rows.find(r => r.organizationId === id)?._count._all ?? 0
    return NextResponse.json({
      mode: organizationMode(),
      migrations: getMigrationStatus(), // MBM-390: every database's migrations, checked at start
      organizations: organizations.map(o => ({ ...o, userCount: count(users, o.id), licenceCount: count(licences, o.id) })),
    })
  } catch (err) {
    return systemErrorResponse(err, 'Could not list organizations')
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireSystemAdmin()
  if ('response' in auth) return auth.response
  const { admin } = auth
  const body = await req.json().catch(() => ({}))
  try {
    const result = await registerOrganization(
      { name: body.name, slug: body.slug, admin: { name: body.adminName, email: body.adminEmail, username: body.adminUsername, password: body.adminPassword } },
      admin,
    )
    await writeSystemAudit({
      actorType: 'SYSTEM_ADMIN', actorId: admin.id, actorEmail: admin.email, organizationId: result.organizationId,
      action: 'ORGANIZATION_CREATE', targetType: 'organization', targetId: result.organizationId, outcome: 'SUCCESS',
      details: { name: body.name, slug: body.slug, databaseName: result.databaseName, steps: result.steps },
    })
    await writeSystemAudit({
      actorType: 'SYSTEM_ADMIN', actorId: admin.id, actorEmail: admin.email, organizationId: result.organizationId,
      action: 'LOCAL_ADMIN_CREATE', targetType: 'user', targetId: result.adminUserId, outcome: 'SUCCESS',
      details: { email: body.adminEmail, first: true },
    })
    return NextResponse.json(result, { status: 201 })
  } catch (err: any) {
    await writeSystemAudit({
      actorType: 'SYSTEM_ADMIN', actorId: admin.id, actorEmail: admin.email,
      action: 'ORGANIZATION_CREATE', targetType: 'organization', targetId: body?.slug ?? null, outcome: 'FAILURE',
      details: { name: body?.name, slug: body?.slug, error: String(err?.message || err).slice(0, 1000) },
    }).catch(() => {})
    return systemErrorResponse(err, 'Could not register the organization')
  }
}
