/**
 * MBM-384: who may call /api/system — the overall system administrator only.
 * server.ts already keeps everyone else out of /api/system; this checks again
 * in every route, and that the account is still active.
 */
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { systemDb } from '@/lib/system-db'
import { LicenceError } from '@/lib/licensing/licences'
import { CreateBusinessError } from '@/lib/businesses/create-business'
import { DirectoryConflictError } from '@/lib/user-directory'
import { OrganizationSetupError } from './organization-setup'

export interface SystemAdminActor { id: string; email: string; name: string }

export async function requireSystemAdmin(): Promise<{ admin: SystemAdminActor } | { response: NextResponse }> {
  const session: any = await getServerSession(authOptions)
  const u = session?.user
  if (u?.kind !== 'SYSTEM_ADMIN' || !u?.id) {
    return { response: NextResponse.json({ error: 'Only the system administrator can do this' }, { status: 403 }) }
  }
  const admin = await systemDb().systemAdmins.findUnique({ where: { id: u.id }, select: { id: true, email: true, name: true, isActive: true } })
  if (!admin?.isActive) {
    return { response: NextResponse.json({ error: 'This system administrator account is not active' }, { status: 403 }) }
  }
  return { admin: { id: admin.id, email: admin.email, name: admin.name } }
}

/** A route's error as JSON: known errors keep their status, anything else is 500 */
export function systemErrorResponse(err: any, fallback: string): NextResponse {
  const known = err instanceof LicenceError || err instanceof CreateBusinessError || err instanceof DirectoryConflictError
  const status = err instanceof OrganizationSetupError ? err.status : known ? 400 : 500
  if (status >= 500) console.error(`[system] ${fallback}:`, err)
  return NextResponse.json({ error: status >= 500 ? `${fallback}: ${err?.message || err}` : err.message }, { status })
}
