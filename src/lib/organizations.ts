/**
 * MBM-384: the organizations, read from the system database and kept in memory
 * so `@/lib/prisma` can pick a database without waiting.
 *
 * Modes:
 *  - 'legacy': no organizations yet (or no system database, or the list was
 *    never loaded, as in scripts) → one database from DATABASE_URL, as before.
 *  - 'single': exactly one organization (HXI after the migration) → work with
 *    no organization goes to it, so old cookies, devices not yet enrolled and
 *    background jobs keep working during the rollout.
 *  - 'multi': two or more → work with no organization is refused.
 *
 * The list lives on globalThis, shared by server.ts and the Next.js bundle.
 */
import { systemDb } from './system-db'

export interface OrganizationInfo {
  id: string
  slug: string
  name: string
  databaseName: string
  isActive: boolean
  isDefault: boolean
}

type State = { status: 'unloaded' | 'legacy' | 'loaded'; organizations: OrganizationInfo[]; loadedAt: number }
const g = globalThis as unknown as { __mbmOrganizations?: State; __mbmOrganizationsTimer?: NodeJS.Timeout }
const state = (): State => g.__mbmOrganizations ?? (g.__mbmOrganizations = { status: 'unloaded', organizations: [], loadedAt: 0 })

export type OrganizationMode = 'legacy' | 'single' | 'multi'

export function organizationMode(): OrganizationMode {
  const s = state()
  if (s.status !== 'loaded' || s.organizations.length === 0) return 'legacy'
  // Deactivated organizations still count: the fallback must not come back
  // because a second organization was switched off
  return s.organizations.length === 1 ? 'single' : 'multi'
}

export function findOrganization(id: string | null | undefined): OrganizationInfo | null {
  if (!id) return null
  return state().organizations.find(o => o.id === id) ?? null
}

/** In 'single' mode, the one organization (where work with no organization goes) */
export function fallbackOrganization(): OrganizationInfo | null {
  return organizationMode() === 'single' ? state().organizations[0] : null
}

/** MBM-389: the system database was read (it exists and has its tables), even if it lists no organization */
export function systemDatabaseReady(): boolean {
  return state().status === 'loaded'
}

export function listOrganizations(): OrganizationInfo[] {
  return [...state().organizations]
}

/** Prisma codes meaning "the system database / its tables aren't there yet" */
const NOT_SET_UP = new Set(['P1003', 'P2021'])

/**
 * Read the organizations from the system database. A missing system database
 * means 'legacy' mode; any other failure is thrown (the previous list is kept).
 */
export async function loadOrganizations(): Promise<OrganizationMode> {
  try {
    const rows = await systemDb().organizations.findMany({
      select: { id: true, slug: true, name: true, databaseName: true, isActive: true, isDefault: true },
      orderBy: { createdAt: 'asc' },
    })
    g.__mbmOrganizations = { status: 'loaded', organizations: rows, loadedAt: Date.now() }
  } catch (err: any) {
    const code = err?.code || err?.errorCode
    if (!NOT_SET_UP.has(code) && !/does not exist/i.test(String(err?.message))) throw err
    g.__mbmOrganizations = { status: 'legacy', organizations: [], loadedAt: Date.now() }
  }
  return organizationMode()
}

/** Re-read the list every minute (and call loadOrganizations() after changing it) */
export function startOrganizationRefresh(everyMs = 60_000): void {
  if (g.__mbmOrganizationsTimer) return
  g.__mbmOrganizationsTimer = setInterval(() => {
    const before = organizationMode()
    loadOrganizations()
      .then(after => { if (after !== before) console.log(`[organizations] mode ${before} → ${after}`) })
      .catch(err => console.error('[organizations] could not refresh the list (keeping the last one):', err?.message || err))
  }, everyMs)
  g.__mbmOrganizationsTimer.unref?.()
}
