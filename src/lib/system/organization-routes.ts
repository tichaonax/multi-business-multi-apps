/**
 * MBM-384: shared by the /api/system/organizations/[orgId]/… routes — the
 * system administrator check plus the organization, in one call.
 */
import { NextResponse } from 'next/server'
import { systemDb, writeSystemAudit, type AuditEntry } from '@/lib/system-db'
import { requireSystemAdmin, type SystemAdminActor } from './system-auth'

type Org = Omit<NonNullable<Awaited<ReturnType<ReturnType<typeof systemDb>['organizations']['findUnique']>>>, 'backupSealKey'>

export async function systemAdminAndOrganization(
  params: Promise<{ orgId: string }>,
  opts: { mustBeActive?: boolean } = {},
): Promise<{ admin: SystemAdminActor; org: Org } | { response: NextResponse }> {
  const auth = await requireSystemAdmin()
  if ('response' in auth) return auth
  const { orgId } = await params
  const org = await systemDb().organizations.findUnique({ where: { id: orgId }, omit: { backupSealKey: true } }) // MBM-393: never to a browser
  if (!org) return { response: NextResponse.json({ error: 'Organization not found' }, { status: 404 }) }
  if (opts.mustBeActive && !org.isActive) {
    return { response: NextResponse.json({ error: `${org.name} is switched off; switch it on first` }, { status: 409 }) }
  }
  return { admin: auth.admin, org }
}

/** Audit as the system administrator, for this organization */
export function auditFor(admin: SystemAdminActor, organizationId: string) {
  return (entry: Omit<AuditEntry, 'actorType' | 'actorId' | 'actorEmail' | 'organizationId'>) =>
    writeSystemAudit({ actorType: 'SYSTEM_ADMIN', actorId: admin.id, actorEmail: admin.email, organizationId, ...entry })
}
