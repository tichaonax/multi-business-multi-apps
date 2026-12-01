/**
 * MBM-384 phase 4: each organization's licence states (ON / GRACE / OFF per
 * module), kept in memory for a minute so the per-request check in server.ts
 * doesn't read the system database every time. A licence change from /system
 * clears that organization's entry at once (same process).
 */
import { organizationLicences, licenceState, LICENSABLE_MODULES } from './licences'

export type LicenceStates = Record<string, 'ON' | 'GRACE' | 'OFF'>
export interface GraceNotice { key: string; name: string; graceEndsAt: string }

type Entry = { at: number; states: LicenceStates; grace: GraceNotice[]; pending?: Promise<Entry> }
const TTL_MS = 60_000
const g = globalThis as unknown as { __mbmLicenceCache?: Map<string, Entry> }
const cache: Map<string, Entry> = g.__mbmLicenceCache ?? (g.__mbmLicenceCache = new Map())

async function read(organizationId: string): Promise<Entry> {
  const rows = await organizationLicences(organizationId)
  const now = new Date()
  const states: LicenceStates = {}
  const grace: GraceNotice[] = []
  for (const m of LICENSABLE_MODULES) {
    const s = licenceState(rows.get(m.key), now)
    states[m.key] = s.state
    if (s.state === 'GRACE' && s.graceEndsAt) grace.push({ key: m.key, name: m.name, graceEndsAt: s.graceEndsAt.toISOString() })
  }
  return { at: Date.now(), states, grace }
}

/** The organization's licence states, at most a minute old */
export async function licenceStatesFor(organizationId: string): Promise<{ states: LicenceStates; grace: GraceNotice[] }> {
  const hit = cache.get(organizationId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit
  // One read at a time per organization; on failure keep the last answer if there is one
  const pending = hit?.pending ?? read(organizationId)
  if (!hit?.pending) cache.set(organizationId, { ...(hit ?? { at: 0, states: {}, grace: [] }), pending })
  try {
    const fresh = await pending
    cache.set(organizationId, fresh)
    return fresh
  } catch (err) {
    cache.set(organizationId, { ...(hit ?? { at: 0, states: {}, grace: [] }), pending: undefined })
    if (hit && hit.at) return hit
    throw err
  }
}

/** After a licence change */
export function forgetLicences(organizationId: string): void {
  cache.delete(organizationId)
}

/** For background jobs (phase 7): is this module on (or in grace) for the organization? */
export async function isModuleOn(organizationId: string, moduleKey: string): Promise<boolean> {
  const { states } = await licenceStatesFor(organizationId)
  return states[moduleKey] === 'ON' || states[moduleKey] === 'GRACE'
}
