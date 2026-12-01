/**
 * MBM-384 phase 6: which organization an agent (R710 agent, workstation
 * agent) belongs to.
 *
 * Agents pair with a token that is stored (hashed) in one organization's own
 * database, so the token itself says which organization: the hub runs its
 * usual token check in each switched-on organization in turn (optionally
 * only those licensed for a module) and keeps the one where it matched.
 * Everything the hub then does for that agent runs inside that organization.
 * With no organizations, the check runs once, as before.
 */
import { runForOrganization } from './organization-context'
import { organizationMode, listOrganizations } from './organizations'
import { isModuleOn } from './licensing/licence-cache'

export async function findInOrganizations<T>(
  find: () => Promise<T | null>,
  opts: { module?: string } = {},
): Promise<{ organizationId: string | null; found: T } | { organizationId: null; found: null; unlicensed?: boolean }> {
  if (organizationMode() === 'legacy') {
    const found = await find()
    return found ? { organizationId: null, found } : { organizationId: null, found: null }
  }
  let unlicensed = false
  for (const org of listOrganizations().filter(o => o.isActive)) {
    const found = await runForOrganization(org.id, find)
    if (!found) continue
    if (opts.module && !(await isModuleOn(org.id, opts.module))) { unlicensed = true; continue }
    return { organizationId: org.id, found }
  }
  return { organizationId: null, found: null, unlicensed }
}

/** Run agent work inside its organization (as is, with no organizations) */
export const withinOrganization = <T>(organizationId: string | null | undefined, fn: () => T): T =>
  organizationId ? runForOrganization(organizationId, fn) : fn()
