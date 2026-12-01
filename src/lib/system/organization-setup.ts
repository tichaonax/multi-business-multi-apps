/**
 * MBM-384: registering an organization (system administrator, /system).
 *
 *  1. create its database on this PostgreSQL server (re-used if a previous
 *     attempt with the same short code stopped part-way);
 *  2. apply every migration (`prisma migrate deploy`);
 *  3. its first local admin, then the reference data (job titles, expense
 *     categories, templates, payroll account — never the default
 *     admin@business.local account or test expense accounts);
 *  4. its umbrella business (one per organization);
 *  5. the organization row in the system database, then the sign-in directory.
 *
 * Steps 1–4 can be repeated safely, so a failed registration is simply
 * submitted again. The organization only becomes visible at step 5.
 */
import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { join } from 'path'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { systemDb } from '@/lib/system-db'
import { loadOrganizations, listOrganizations } from '@/lib/organizations'
import { assertDirectoryFree, syncDirectoryUser } from '@/lib/user-directory'

export class OrganizationSetupError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

export const SLUG_PATTERN = /^[a-z][a-z0-9-]{1,30}$/

/** mbm_org_<slug> (hyphens become underscores) */
export const databaseNameForSlug = (slug: string) => `mbm_org_${slug.replace(/-/g, '_')}`

export function organizationDatabaseUrl(databaseName: string): string {
  const main = process.env.DATABASE_URL
  if (!main) throw new OrganizationSetupError('DATABASE_URL is not set', 500)
  const u = new URL(main)
  u.pathname = '/' + encodeURIComponent(databaseName)
  return u.toString()
}

/** Run a command with DATABASE_URL pointing at the organization's database; output kept for the error message */
function run(args: string[], databaseName: string, extraEnv: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: organizationDatabaseUrl(databaseName), ...extraEnv },
    })
    let tail = ''
    const keep = (d: Buffer) => { tail = (tail + d.toString()).slice(-4000) }
    proc.stdout.on('data', keep)
    proc.stderr.on('data', keep)
    proc.on('error', reject)
    proc.on('close', code => {
      if (code === 0) return resolve()
      // never echo the address (it holds the password)
      reject(new OrganizationSetupError(`${args[1] || args[0]} failed (exit ${code}): ${tail.replace(/postgres(ql)?:\/\/[^\s"']+/g, '<database>').slice(-1500)}`, 500))
    })
  })
}

async function createDatabaseIfMissing(databaseName: string): Promise<boolean> {
  const db = systemDb()
  const rows = await db.$queryRawUnsafe<{ n: number }[]>('SELECT 1 AS n FROM pg_database WHERE datname = $1', databaseName)
  if (rows.length) return false
  // The name is checked against SLUG_PATTERN → only [a-z0-9_]
  await db.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`)
  return true
}

const SEED_SCRIPT = "require('./scripts/seed-migration-data.js').seedMigrationData().then(() => process.exit(0), e => { console.error(e && e.message); process.exit(1) })"

export interface RegisterOrganizationInput {
  name: string
  slug: string
  admin: { name: string; email: string; username?: string | null; password: string }
}

export interface RegisterOrganizationResult {
  organizationId: string
  databaseName: string
  databaseCreated: boolean
  adminUserId: string
  umbrellaBusinessId: string
  steps: string[]
}

export async function registerOrganization(input: RegisterOrganizationInput, actor: { id: string; email: string }): Promise<RegisterOrganizationResult> {
  const name = input.name?.trim()
  const slug = input.slug?.trim().toLowerCase()
  const admin = { ...input.admin, name: input.admin?.name?.trim(), email: input.admin?.email?.trim(), username: input.admin?.username?.trim() || null }
  if (!name) throw new OrganizationSetupError('Organization name is required')
  if (!SLUG_PATTERN.test(slug || '')) throw new OrganizationSetupError('Short code: 2–31 characters, lower-case letters, digits and hyphens, starting with a letter')
  if (!admin.name || !admin.email || !/^\S+@\S+\.\S+$/.test(admin.email)) throw new OrganizationSetupError('The first local admin needs a name and a valid email')
  if (!admin.password || admin.password.length < 8) throw new OrganizationSetupError('The first local admin\'s password must have at least 8 characters')

  await loadOrganizations()
  const existing = listOrganizations()
  // Without the default organization (today's data, HXI) registered first, a
  // new organization would become "the only one" and receive everyone's traffic
  if (!existing.some(o => o.isDefault)) {
    throw new OrganizationSetupError('Register today\'s organization (HXI) first: it is set up by the migration, before any new organization', 409)
  }
  if (existing.some(o => o.slug === slug)) throw new OrganizationSetupError(`An organization with short code "${slug}" already exists`, 409)
  const databaseName = databaseNameForSlug(slug)
  if (existing.some(o => o.databaseName === databaseName)) throw new OrganizationSetupError(`Database ${databaseName} already belongs to an organization`, 409)

  // The organization id is chosen now so the directory check knows who asks
  const organizationId = randomUUID()
  await assertDirectoryFree(organizationId, admin.email, admin.username)

  const steps: string[] = []
  const databaseCreated = await createDatabaseIfMissing(databaseName)
  steps.push(databaseCreated ? `database ${databaseName} created` : `database ${databaseName} already there (earlier attempt), re-used`)

  const prismaCli = join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js')
  await run([prismaCli, 'migrate', 'deploy', '--schema', join(process.cwd(), 'prisma', 'schema.prisma')], databaseName)
  steps.push('migrations applied')

  // First local admin + umbrella business, straight into the new database
  // (the organization isn't registered yet, so not through `@/lib/prisma`)
  const orgDb = new PrismaClient({ datasources: { db: { url: organizationDatabaseUrl(databaseName) } } })
  let adminUserId: string
  let umbrellaBusinessId: string
  try {
    const clash = await orgDb.users.findFirst({ where: { OR: [{ email: admin.email }, ...(admin.username ? [{ username: admin.username }] : [])] } })
    if (clash && clash.email !== admin.email) throw new OrganizationSetupError('That username is already taken in this organization')
    const passwordHash = await bcrypt.hash(admin.password, 12)
    const user = clash
      ? await orgDb.users.update({ where: { id: clash.id }, data: { name: admin.name, username: admin.username, passwordHash, role: 'admin', isActive: true, passwordResetRequired: true } })
      : await orgDb.users.create({ data: { name: admin.name, email: admin.email, username: admin.username, passwordHash, role: 'admin', isActive: true, passwordResetRequired: true } })
    adminUserId = user.id
    steps.push(clash ? 'first local admin updated (earlier attempt)' : 'first local admin created')

    // (not post-migration-seed.js: it reports success even when seeding fails)
    await run(['-e', SEED_SCRIPT], databaseName, { MBM_ORGANIZATION_SEED: '1' })
    steps.push('reference data seeded')

    const umbrella = await orgDb.businesses.findFirst({ where: { isUmbrellaBusiness: true } })
    umbrellaBusinessId = umbrella?.id ?? (await orgDb.businesses.create({
      data: ({
        name: 'Umbrella Business Settings',
        type: 'umbrella',
        isUmbrellaBusiness: true,
        umbrellaBusinessName: name,
        isActive: true,
        shortName: 'umbrella',
        createdBy: adminUserId,
      } as any),
    })).id
    steps.push(umbrella ? 'umbrella business already there' : 'umbrella business created')
  } finally {
    await orgDb.$disconnect()
  }

  await systemDb().organizations.create({
    data: { id: organizationId, slug, name, databaseName, isActive: true, isDefault: false, createdBy: actor.email },
  })
  await loadOrganizations()
  await syncDirectoryUser(organizationId, { id: adminUserId, email: admin.email, username: admin.username })
  steps.push('organization registered; first local admin can sign in')

  return { organizationId, databaseName, databaseCreated, adminUserId, umbrellaBusinessId, steps }
}
