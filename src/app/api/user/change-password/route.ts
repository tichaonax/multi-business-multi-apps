/**
 * MBM-387: the signed-in user changes their own password.
 * POST { currentPassword, newPassword } → { ok: true }
 * Clears "must change password" (a temporary password set by an administrator).
 */
import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'

export async function POST(req: NextRequest) {
  const me = await getServerUser()
  if (!me?.id) return NextResponse.json({ error: 'Sign in first' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const currentPassword = String(body.currentPassword || '')
  const newPassword = String(body.newPassword || '')
  if (newPassword.length < 8) return NextResponse.json({ error: 'The new password must have at least 8 characters' }, { status: 400 })
  if (newPassword === currentPassword) return NextResponse.json({ error: 'Choose a password different from the current one' }, { status: 400 })

  const user = await prisma.users.findUnique({ where: { id: me.id }, select: { id: true, passwordHash: true } })
  if (!user?.passwordHash || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    return NextResponse.json({ error: 'The current password is not correct' }, { status: 400 })
  }
  await prisma.users.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(newPassword, 12), passwordResetRequired: false },
  })
  return NextResponse.json({ ok: true })
}
