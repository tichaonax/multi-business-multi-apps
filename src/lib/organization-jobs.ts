/**
 * MBM-384 phase 7: background work per organization.
 *
 * A scheduler tick (sweep, poller, print worker) does its work once for every
 * switched-on organization, inside it (its own database), and only for
 * organizations licensed for the job's module. One organization failing
 * doesn't stop the others. With no organizations the work runs once, exactly
 * as before (errors reach the caller as before).
 *
 * Jobs that call the app's own API over HTTP (they have no sign-in) send
 * jobHeaders(org): a secret that exists only inside this server process, plus
 * the organization — server.ts (request-organization.ts) accepts it in place
 * of a sign-in for that one organization.
 */
import { randomBytes, timingSafeEqual } from 'crypto'
import { runForOrganization } from './organization-context'
import { organizationMode, listOrganizations, findOrganization, type OrganizationInfo } from './organizations'
import { isModuleOn } from './licensing/licence-cache'

export async function forEachOrganization(
  job: string,
  module: string | null,
  fn: (org: OrganizationInfo | null) => Promise<unknown>,
): Promise<void> {
  if (organizationMode() === 'legacy') { await fn(null); return }
  for (const org of listOrganizations().filter(o => o.isActive)) {
    try {
      if (module && !(await isModuleOn(org.id, module))) continue
      await runForOrganization(org.id, () => fn(org))
    } catch (err) {
      console.error(`[${job}] ${org.slug}: failed:`, err)
    }
  }
}

/** " (slug)" for log lines; empty with no organizations */
export const orgLabel = (org: OrganizationInfo | null) => (org ? ` (${org.slug})` : '')

// ─── Internal HTTP calls from jobs ──────────────────────────────────────────
const JOB_HEADER = 'x-mbm-job'
const JOB_ORG_HEADER = 'x-mbm-job-organization'
// Shared through globalThis: server.ts and the bundled app code load separate copies
const g = globalThis as unknown as { __mbmJobSecret?: string }
const secret = (): string => (g.__mbmJobSecret ??= randomBytes(32).toString('hex'))

/** Headers for a job's call to this server's own API, for this organization */
export function jobHeaders(org: OrganizationInfo | null): Record<string, string> {
  return org ? { [JOB_HEADER]: secret(), [JOB_ORG_HEADER]: org.id } : {}
}

/** server.ts: the organization a job call is for, or null when it isn't one (or the secret is wrong) */
export function organizationOfJobCall(headers: Record<string, string | string[] | undefined>): string | null {
  const given = headers[JOB_HEADER], orgId = headers[JOB_ORG_HEADER]
  if (typeof given !== 'string' || typeof orgId !== 'string') return null
  const a = Buffer.from(given), b = Buffer.from(secret())
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  const org = findOrganization(orgId)
  return org?.isActive ? org.id : null
}
