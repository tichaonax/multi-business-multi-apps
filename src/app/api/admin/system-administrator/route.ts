/**
 * MBM-389: the first system administrator, created in the app (no script on the server).
 *
 * Only while there is NO system administrator, and only by an admin of the
 * default organization (already trusted with all of its data).
 *   GET  → { needed: boolean }   (false for everyone else, so the dashboard just hides the note)
 *   POST { email, name, password } → { ok: true, email }
 * Later system administrators / a forgotten password: scripts/create-system-admin.js.
 */
import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { systemDb, writeSystemAudit } from '@/lib/system-db'
import { organizationMode, listOrganizations, fallbackOrganization } from '@/lib/organizations'
import { currentOrganizationId } from '@/lib/organization-context'

/** The default organization, when the signed-in user is its admin and no system administrator exists */
async function allowed() {
  const me = await getServerUser()
  if (!me) return { me: null, org: null, reason: 'Sign in first', status: 401 }
  const org = listOrganizations().find(o => o.isDefault)
  const mine = currentOrganizationId() ?? fallbackOrganization()?.id
  if (organizationMode() === 'legacy' || !org || me.role !== 'admin' || mine !== org.id) {
    return { me, org: null, reason: `Only an admin of the default organization can do this`, status: 403 }
  }
  if ((await systemDb().systemAdmins.count()) > 0) {
    return { me, org: null, reason: 'A system administrator exists already: sign in with that account', status: 409 }
  }
  return { me, org, reason: '', status: 200 }
}

export async function GET() {
  const a = await allowed()
  if (a.status === 401) return NextResponse.json({ error: a.reason }, { status: 401 })
  return NextResponse.json({ needed: !!a.org })
}

export async function POST(req: NextRequest) {
  const a = await allowed()
  if (!a.org || !a.me) return NextResponse.json({ error: a.reason }, { status: a.status })
  const body = await req.json().catch(() => ({}))
  const email = String(body.email || '').trim().toLowerCase()
  const name = String(body.name || '').trim()
  const password = String(body.password || '')
  if (!/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: 'That is not an email address' }, { status: 400 })
  if (!name) return NextResponse.json({ error: 'A name is required' }, { status: 400 })
  if (password.length < 12) return NextResponse.json({ error: 'The password must have at least 12 characters' }, { status: 400 })

  // Signing in checks system administrators first, so the email must not be anyone's sign-in
  const db = systemDb()
  const taken = (await db.userDirectory.findFirst({ where: { OR: [{ email: { equals: email, mode: 'insensitive' } }, { username: email }] } }))
    || (await prisma.users.findFirst({ where: { OR: [{ email: { equals: email, mode: 'insensitive' } }, { username: email }] }, select: { id: true } }))
  if (taken) return NextResponse.json({ error: 'That email is already a user\'s sign-in. Use a different one (e.g. you+system@…)' }, { status: 400 })

  const admin = await db.systemAdmins.create({
    data: { email, name, passwordHash: await bcrypt.hash(password, 12), createdBy: `${a.me.email} (first system administrator, MBM-389)` },
  })
  await writeSystemAudit({
    actorType: 'LOCAL_ADMIN', actorId: a.me.id, actorEmail: a.me.email, organizationId: a.org.id,
    action: 'SYSTEM_ADMIN_CREATE', targetType: 'system-admin', targetId: admin.id, outcome: 'SUCCESS',
    details: { email, via: 'first-run screen (/admin/system-administrator)' },
  })
  return NextResponse.json({ ok: true, email })
}
