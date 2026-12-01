/**
 * MBM-384: an organization's module licences (system database).
 * On/off per module (decision 5); after expiry or suspension, 14 days' grace
 * with a warning, then off — data kept (decision 4). Enforcement is phase 4;
 * here: reading, changing (system administrator, audited) and which business
 * types may be registered.
 */
import { systemDb, writeSystemAudit } from '@/lib/system-db'
import { MODULES, type ModuleDef } from './modules'

export const GRACE_DAYS = 14
export const LICENSABLE_MODULES: ModuleDef[] = MODULES.filter(m => m.category === 'businessType' || m.category === 'feature')
const byKey = new Map(MODULES.map(m => [m.key, m]))

export type LicenceStatus = 'ACTIVE' | 'TRIAL' | 'SUSPENDED'
export interface LicenceRow { moduleKey: string; status: string; startsAt: Date; expiresAt: Date | null; notes: string | null; issuedBy: string; updatedAt: Date }

/** ON (incl. trial), GRACE (expired / suspended, still working for 14 days), OFF */
export function licenceState(row: LicenceRow | undefined, now = new Date()): { state: 'ON' | 'GRACE' | 'OFF'; graceEndsAt: Date | null } {
  if (!row) return { state: 'OFF', graceEndsAt: null }
  const endedAt = row.status === 'SUSPENDED' ? row.updatedAt : row.expiresAt && row.expiresAt <= now ? row.expiresAt : null
  if (!endedAt) return { state: row.startsAt <= now ? 'ON' : 'OFF', graceEndsAt: null }
  const graceEndsAt = new Date(endedAt.getTime() + GRACE_DAYS * 86_400_000)
  return { state: graceEndsAt > now ? 'GRACE' : 'OFF', graceEndsAt }
}

export async function organizationLicences(organizationId: string): Promise<Map<string, LicenceRow>> {
  const rows = await systemDb().organizationLicenses.findMany({ where: { organizationId } })
  return new Map(rows.map(r => [r.moduleKey, r]))
}

const isOn = (row: LicenceRow | undefined) => licenceState(row).state !== 'OFF'

/** Business types the organization may register (its business-type modules that are on) */
export function allowedBusinessTypes(licences: Map<string, LicenceRow>): string[] {
  return LICENSABLE_MODULES.filter(m => m.category === 'businessType' && isOn(licences.get(m.key))).flatMap(m => m.businessTypes ?? [])
}

export class LicenceError extends Error {}

export interface LicenceChange {
  moduleKey: string
  /** NONE removes the licence (module off at once, no grace) */
  status: LicenceStatus | 'NONE'
  expiresAt?: string | null
  notes?: string | null
}

export async function setLicence(organizationId: string, change: LicenceChange, actor: { id: string; email: string }) {
  const mod = byKey.get(change.moduleKey)
  if (!mod || !LICENSABLE_MODULES.includes(mod)) throw new LicenceError(`"${change.moduleKey}" is not a licensable module`)
  if (!['ACTIVE', 'TRIAL', 'SUSPENDED', 'NONE'].includes(change.status)) throw new LicenceError('Status must be ACTIVE, TRIAL, SUSPENDED or NONE')
  const expiresAt = change.expiresAt ? new Date(change.expiresAt) : null
  if (expiresAt && isNaN(expiresAt.getTime())) throw new LicenceError('Expiry date is not a date')
  if (change.status === 'TRIAL' && !expiresAt) throw new LicenceError('A trial needs an expiry date')

  const licences = await organizationLicences(organizationId)
  const before = licences.get(mod.key) ?? null
  const turningOn = change.status === 'ACTIVE' || change.status === 'TRIAL'
  if (turningOn) {
    const missing = (mod.requires ?? []).filter(k => !isOn(licences.get(k)))
    if (missing.length) throw new LicenceError(`${mod.name} needs ${missing.map(k => byKey.get(k)?.name ?? k).join(', ')} licensed first`)
  } else {
    const dependants = LICENSABLE_MODULES.filter(m => m.requires?.includes(mod.key) && isOn(licences.get(m.key)) && licences.get(m.key)?.status !== 'SUSPENDED')
    if (dependants.length) throw new LicenceError(`${dependants.map(m => m.name).join(', ')} needs ${mod.name}: change ${dependants.length === 1 ? 'it' : 'them'} first`)
  }

  const db = systemDb()
  let after: unknown = null
  if (change.status === 'NONE') {
    await db.organizationLicenses.deleteMany({ where: { organizationId, moduleKey: mod.key } })
  } else {
    after = await db.organizationLicenses.upsert({
      where: { organizationId_moduleKey: { organizationId, moduleKey: mod.key } },
      create: { organizationId, moduleKey: mod.key, status: change.status, expiresAt, notes: change.notes ?? null, issuedBy: actor.email },
      update: { status: change.status, expiresAt, notes: change.notes ?? null, issuedBy: actor.email },
    })
  }
  // The per-request check (server.ts) sees it at once
  const { forgetLicences } = await import('./licence-cache')
  forgetLicences(organizationId)
  await writeSystemAudit({
    actorType: 'SYSTEM_ADMIN', actorId: actor.id, actorEmail: actor.email, organizationId,
    action: 'LICENSE_CHANGE', targetType: 'module', targetId: mod.key, outcome: 'SUCCESS',
    details: { module: mod.name, before, after: after ?? 'removed' },
  })
  return after
}
