/**
 * The database client. `import { prisma } from '@/lib/prisma'` works as it
 * always has; since MBM-384 it goes to the database of the current
 * organization (the signed-in user's, or the one a background job runs for —
 * see organization-context.ts and organizations.ts):
 *  - no organizations yet ('legacy'): the DATABASE_URL database, as before;
 *  - one organization: work without an organization goes to it;
 *  - two or more: work without an organization is refused (NO_ORGANIZATION).
 * One client per database, shared on globalThis; the organization that became
 * of today's data (HXI) keeps today's database, so it uses the same client.
 */
import { PrismaClient } from '@prisma/client'
import { toTitleCase } from '@/utils/titleCase'
import { currentOrganizationId } from './organization-context'
import { organizationMode, findOrganization, fallbackOrganization, listOrganizations } from './organizations'
import { assertDirectoryFree, syncDirectoryUser, removeDirectoryUser, syncDirectoryForOrganization } from './user-directory'

const TITLE_CASE_MODELS = ['BusinessProducts', 'BusinessCategories', 'BarcodeInventoryItems']
const USER_BULK_WRITES = new Set(['createMany', 'createManyAndReturn', 'updateMany', 'updateManyAndReturn', 'deleteMany'])

/** The database named in DATABASE_URL (today's database) */
function defaultDatabaseName(): string {
  const url = process.env.DATABASE_URL
  return url ? decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) : ''
}

function databaseUrl(databaseName: string): string | undefined {
  const url = process.env.DATABASE_URL
  if (!url || databaseName === defaultDatabaseName()) return undefined // the schema's own env("DATABASE_URL")
  const u = new URL(url)
  u.pathname = '/' + encodeURIComponent(databaseName)
  return u.toString()
}

/** The organization whose database this is (none in 'legacy' mode) */
const organizationOfDatabase = (databaseName: string) =>
  organizationMode() === 'legacy' ? null : listOrganizations().find(o => o.databaseName === databaseName) ?? null

// Bulk writes to Users: rebuild that organization's directory a moment later
// (after any surrounding transaction has committed)
const resyncTimers = new Map<string, NodeJS.Timeout>()
function scheduleDirectoryResync(organizationId: string, client: { users: any }) {
  clearTimeout(resyncTimers.get(organizationId))
  resyncTimers.set(organizationId, setTimeout(() => {
    resyncTimers.delete(organizationId)
    syncDirectoryForOrganization(organizationId, () => client.users.findMany({ select: { id: true, email: true, username: true } }))
      .then(r => { if (r.conflicts.length) console.error(`[user-directory] ${r.conflicts.length} user(s) clash with another organization:`, r.conflicts) })
      .catch(err => console.error('[user-directory] resync failed:', err?.message || err))
  }, 2000))
}

function createPrismaClient(databaseName: string) {
  const url = databaseUrl(databaseName)
  const base = new PrismaClient({
    ...(url ? { datasources: { db: { url } } } : {}),
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  })

  return base.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const a = args as any
          // Ensure name fields on product/category/inventory models are always Title Case.
          if (TITLE_CASE_MODELS.includes(model ?? '')) {
            if ((operation === 'create' || operation === 'update') && typeof a?.data?.name === 'string') {
              a.data.name = toTitleCase(a.data.name)
            }
            if (operation === 'upsert') {
              if (typeof a?.create?.name === 'string') a.create.name = toTitleCase(a.create.name)
              if (typeof a?.update?.name === 'string') a.update.name = toTitleCase(a.update.name)
            }
          }
          if (model !== 'Users' || operation.startsWith('find') || ['count', 'aggregate', 'groupBy'].includes(operation)) {
            return query(args)
          }

          // MBM-384: writes to Users keep the sign-in directory in step
          const org = organizationOfDatabase(databaseName)
          if (!org) return query(args)
          if (operation === 'create') await assertDirectoryFree(org.id, a?.data?.email, a?.data?.username)
          if (operation === 'update') await assertDirectoryFree(org.id, a?.data?.email, a?.data?.username)
          if (operation === 'upsert') {
            await assertDirectoryFree(org.id, a?.create?.email, a?.create?.username)
            await assertDirectoryFree(org.id, a?.update?.email, a?.update?.username)
          }
          const result: any = await query(args)
          try {
            if (USER_BULK_WRITES.has(operation)) {
              scheduleDirectoryResync(org.id, base)
            } else if (operation === 'delete' && result?.id) {
              await removeDirectoryUser(org.id, result.id)
            } else if (result?.id && 'email' in result) {
              await syncDirectoryUser(org.id, { id: result.id, email: result.email, username: result.username ?? null })
              scheduleDirectoryResync(org.id, base) // also catches a transaction that rolls back
            } else {
              scheduleDirectoryResync(org.id, base)
            }
          } catch (err: any) {
            // The user row is already written; the resync repairs the directory
            console.error('[user-directory] update failed, resyncing:', err?.message || err)
            scheduleDirectoryResync(org.id, base)
          }
          return result
        },
      },
    },
  })
}

type ExtendedPrismaClient = ReturnType<typeof createPrismaClient>

const g = globalThis as unknown as { __mbmPrismaClients?: Map<string, ExtendedPrismaClient> }
const clients: Map<string, ExtendedPrismaClient> = g.__mbmPrismaClients ?? (g.__mbmPrismaClients = new Map())

function clientFor(databaseName: string): ExtendedPrismaClient {
  let c = clients.get(databaseName)
  if (!c) {
    c = createPrismaClient(databaseName)
    clients.set(databaseName, c)
  }
  return c
}

export class OrganizationRequiredError extends Error {
  constructor(public code: 'NO_ORGANIZATION' | 'UNKNOWN_ORGANIZATION' | 'ORGANIZATION_INACTIVE') {
    super(code === 'NO_ORGANIZATION'
      ? 'NO_ORGANIZATION: this work has no organization (sign in, or run it with runForOrganization)'
      : code === 'UNKNOWN_ORGANIZATION' ? 'UNKNOWN_ORGANIZATION: the organization in this session no longer exists'
      : 'ORGANIZATION_INACTIVE: this organization is switched off')
  }
}

/** The client for the current organization (throws when there is none in 'multi' mode) */
export function organizationClient(): ExtendedPrismaClient {
  if (organizationMode() === 'legacy') return clientFor(defaultDatabaseName())
  const id = currentOrganizationId()
  const org = id ? findOrganization(id) : fallbackOrganization()
  if (!org) throw new OrganizationRequiredError(id ? 'UNKNOWN_ORGANIZATION' : 'NO_ORGANIZATION')
  if (!org.isActive) throw new OrganizationRequiredError('ORGANIZATION_INACTIVE')
  return clientFor(org.databaseName)
}

/** Every property is looked up on the current organization's client at the moment of use */
export const prisma: ExtendedPrismaClient = new Proxy({} as ExtendedPrismaClient, {
  get(_target, prop) {
    const c = organizationClient() as any
    const v = c[prop]
    return typeof v === 'function' ? v.bind(c) : v
  },
  has(_target, prop) {
    return prop in (organizationClient() as any)
  },
})
