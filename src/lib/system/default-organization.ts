/**
 * MBM-384 (section F): today's database becomes the default organization
 * (HXI). No data moves: the organization simply points at the DATABASE_URL
 * database. Every module is licensed (perpetual) so nothing disappears, and
 * the sign-in directory is filled from its users.
 *
 * Used by the one-time migration (phase 8, after its backup) — not by any
 * screen. Refuses when any organization already exists.
 */
import { prisma } from '@/lib/prisma'
import { systemDb, writeSystemAudit } from '@/lib/system-db'
import { loadOrganizations, listOrganizations } from '@/lib/organizations'
import { runForOrganization } from '@/lib/organization-context'
import { syncDirectoryForOrganization } from '@/lib/user-directory'
import { LICENSABLE_MODULES } from '@/lib/licensing/licences'

export async function adoptDefaultOrganization(opts: { name: string; slug: string; actorEmail: string }) {
  await loadOrganizations()
  if (listOrganizations().length) throw new Error('Organizations already exist; the default organization is set up only once')
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  const databaseName = decodeURIComponent(new URL(url).pathname.slice(1))

  // MBM-389: together or not at all (also run at server start: a half-made
  // organization would not be retried, and missing licences hide modules)
  const org = await systemDb().$transaction(async tx => {
    const o = await tx.organizations.create({
      data: { slug: opts.slug, name: opts.name, databaseName, isDefault: true, isActive: true, createdBy: opts.actorEmail },
    })
    await tx.organizationLicenses.createMany({
      data: LICENSABLE_MODULES.map(m => ({ organizationId: o.id, moduleKey: m.key, status: 'ACTIVE', issuedBy: opts.actorEmail, notes: 'Default organization: every module, perpetual' })),
    })
    return o
  })
  await loadOrganizations()
  const directory = await syncDirectoryForOrganization(org.id, () =>
    runForOrganization(org.id, () => prisma.users.findMany({ select: { id: true, email: true, username: true } })))

  await writeSystemAudit({
    actorType: 'SYSTEM', actorEmail: opts.actorEmail, organizationId: org.id, action: 'MIGRATION',
    targetType: 'organization', targetId: org.id, outcome: 'SUCCESS',
    details: { step: 'default organization', databaseName, licences: LICENSABLE_MODULES.length, directory },
  })
  return { organization: org, licences: LICENSABLE_MODULES.length, directory }
}
