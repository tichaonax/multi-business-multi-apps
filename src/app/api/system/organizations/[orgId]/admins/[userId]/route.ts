/**
 * MBM-384: reset a local admin's password (system administrator only).
 * PATCH { password } — they must change it at their next sign-in.
 */
import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { runForOrganization } from '@/lib/organization-context'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization, auditFor } from '@/lib/system/organization-routes'

type Ctx = { params: Promise<{ orgId: string; userId: string }> }

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  const { admin, org } = r
  const { userId } = await params
  const audit = auditFor(admin, org.id)
  const body = await req.json().catch(() => ({}))
  const password = String(body.password || '')
  if (password.length < 8) return NextResponse.json({ error: 'The password must have at least 8 characters' }, { status: 400 })
  try {
    const found = await runForOrganization(org.id, async () => {
      const user = await prisma.users.findUnique({ where: { id: userId }, select: { id: true, role: true, email: true } })
      if (!user || user.role !== 'admin') return null
      await prisma.users.update({ where: { id: userId }, data: { passwordHash: await bcrypt.hash(password, 12), passwordResetRequired: true } })
      return user
    })
    if (!found) return NextResponse.json({ error: 'Local admin not found' }, { status: 404 })
    await audit({ action: 'LOCAL_ADMIN_PASSWORD_RESET', targetType: 'user', targetId: userId, outcome: 'SUCCESS', details: { email: found.email } })
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    await audit({ action: 'LOCAL_ADMIN_PASSWORD_RESET', targetType: 'user', targetId: userId, outcome: 'FAILURE', details: { error: String(err?.message || err).slice(0, 500) } }).catch(() => {})
    return systemErrorResponse(err, 'Could not reset the password')
  }
}
