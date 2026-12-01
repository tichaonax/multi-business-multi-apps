/**
 * MBM-384: an organization's local administrators (users with role "admin"
 * in its own database), managed by the system administrator.
 * GET  — the local admins
 * POST — { name, email, username?, password } a new local admin (must change
 *        the password at first sign-in). Email / username must be free system-wide.
 */
import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { runForOrganization } from '@/lib/organization-context'
import { systemErrorResponse } from '@/lib/system/system-auth'
import { systemAdminAndOrganization, auditFor } from '@/lib/system/organization-routes'
import { assertDirectoryFree } from '@/lib/user-directory'

type Ctx = { params: Promise<{ orgId: string }> }

export async function GET(_req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  try {
    const admins = await runForOrganization(r.org.id, () => prisma.users.findMany({
      where: { role: 'admin' },
      select: { id: true, name: true, email: true, username: true, isActive: true, isSuspended: true, passwordResetRequired: true, lastAccessedAt: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }))
    return NextResponse.json({ admins })
  } catch (err) {
    return systemErrorResponse(err, 'Could not list local admins')
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const r = await systemAdminAndOrganization(params, { mustBeActive: true })
  if ('response' in r) return r.response
  const { admin, org } = r
  const audit = auditFor(admin, org.id)
  const body = await req.json().catch(() => ({}))
  const name = String(body.name || '').trim()
  const email = String(body.email || '').trim()
  const username = String(body.username || '').trim() || null
  const password = String(body.password || '')
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: 'A name and a valid email are required' }, { status: 400 })
  if (password.length < 8) return NextResponse.json({ error: 'The password must have at least 8 characters' }, { status: 400 })
  try {
    // Email / username must be free across MBM (checked again inside the create)
    await assertDirectoryFree(org.id, email, username)
    const user = await runForOrganization(org.id, async () => {
      const clash = await prisma.users.findFirst({ where: { OR: [{ email }, ...(username ? [{ username }] : [])] }, select: { id: true } })
      if (clash) throw Object.assign(new Error('That email or username is already used in this organization'), { status: 409 })
      return prisma.users.create({
        data: { name, email, username, passwordHash: await bcrypt.hash(password, 12), role: 'admin', isActive: true, passwordResetRequired: true },
        select: { id: true, name: true, email: true, username: true },
      })
    })
    await audit({ action: 'LOCAL_ADMIN_CREATE', targetType: 'user', targetId: user.id, outcome: 'SUCCESS', details: { email, username } })
    return NextResponse.json({ admin: user }, { status: 201 })
  } catch (err: any) {
    await audit({ action: 'LOCAL_ADMIN_CREATE', targetType: 'user', outcome: 'FAILURE', details: { email, error: String(err?.message || err).slice(0, 500) } }).catch(() => {})
    if (err?.status) return NextResponse.json({ error: err.message }, { status: err.status })
    return systemErrorResponse(err, 'Could not create the local admin')
  }
}
