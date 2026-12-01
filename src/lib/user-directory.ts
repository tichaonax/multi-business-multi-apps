/**
 * MBM-384: keep the sign-in directory (system database) in step with each
 * organization's Users table, so sign-in can find a person's organization
 * from their email or username.
 *
 * Called by `@/lib/prisma` around writes to Users. Only active once
 * organizations exist (not in 'legacy' mode).
 */
import { systemDb } from './system-db'
import { fallbackOrganization, findOrganization } from './organizations'

/**
 * Sign-in: the organization of an email or username. With one organization,
 * anyone not in the directory (yet) is looked for there.
 */
export async function findSignInOrganization(identifier: string): Promise<string | null> {
  const db = systemDb()
  const hit = (await db.userDirectory.findUnique({ where: { email: identifier }, select: { organizationId: true } }))
    ?? (await db.userDirectory.findUnique({ where: { username: identifier }, select: { organizationId: true } }))
  if (hit) return findOrganization(hit.organizationId)?.isActive ? hit.organizationId : null
  return fallbackOrganization()?.id ?? null
}

export class DirectoryConflictError extends Error {
  code = 'DIRECTORY_CONFLICT'
  constructor(what: 'email' | 'username') {
    super(`That ${what} is already used by another account in MBM. Choose a different ${what}.`)
  }
}

/**
 * Before a user is created or renamed: the email / username must not belong to
 * someone in another organization, or to a system administrator.
 */
export async function assertDirectoryFree(organizationId: string, email?: unknown, username?: unknown): Promise<void> {
  const db = systemDb()
  if (typeof email === 'string' && email) {
    const hit = await db.userDirectory.findUnique({ where: { email }, select: { organizationId: true } })
    if (hit && hit.organizationId !== organizationId) throw new DirectoryConflictError('email')
    if (await db.systemAdmins.findUnique({ where: { email }, select: { id: true } })) throw new DirectoryConflictError('email')
  }
  if (typeof username === 'string' && username) {
    const hit = await db.userDirectory.findUnique({ where: { username }, select: { organizationId: true } })
    if (hit && hit.organizationId !== organizationId) throw new DirectoryConflictError('username')
  }
}

type UserRow = { id: string; email: string | null; username: string | null }

/** One user's entry (after a create or update) */
export async function syncDirectoryUser(organizationId: string, user: UserRow): Promise<void> {
  const db = systemDb()
  if (!user.email) {
    await db.userDirectory.deleteMany({ where: { organizationId, userId: user.id } })
    return
  }
  await db.userDirectory.upsert({
    where: { organizationId_userId: { organizationId, userId: user.id } },
    create: { organizationId, userId: user.id, email: user.email, username: user.username || null },
    update: { email: user.email, username: user.username || null },
  })
}

export async function removeDirectoryUser(organizationId: string, userId: string): Promise<void> {
  await systemDb().userDirectory.deleteMany({ where: { organizationId, userId } })
}

/**
 * Rebuild one organization's entries from its Users table (after bulk writes,
 * a restore, or the migration). Entries clashing with another organization are
 * skipped and reported, never taken over.
 */
export async function syncDirectoryForOrganization(
  organizationId: string,
  readUsers: () => Promise<UserRow[]>,
): Promise<{ synced: number; removed: number; conflicts: string[] }> {
  const db = systemDb()
  const users = await readUsers()
  const ids = new Set(users.map(u => u.id))
  const existing = await db.userDirectory.findMany({ where: { organizationId }, select: { userId: true } })
  const stale = existing.filter(e => !ids.has(e.userId)).map(e => e.userId)
  if (stale.length) await db.userDirectory.deleteMany({ where: { organizationId, userId: { in: stale } } })
  let synced = 0
  const conflicts: string[] = []
  for (const u of users) {
    if (!u.email) continue
    try {
      await syncDirectoryUser(organizationId, u)
      synced++
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err
      conflicts.push(u.id) // email / username taken by another organization
    }
  }
  return { synced, removed: stale.length, conflicts }
}
