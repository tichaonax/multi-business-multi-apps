/**
 * MBM-384 phase 6: device keys.
 *
 * A till (or other device) enrols once with a one-time code from /system and
 * gets its own key, shown once. Only the key's first characters (for lookup)
 * and its SHA-256 are kept. The device sends the key as `X-MBM-Device` on
 * every request; server.ts (request-organization.ts) turns it into the
 * device's organization. Keys can be revoked; a revoked key stops working
 * within a minute (the lookup cache).
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { systemDb, writeSystemAudit } from '@/lib/system-db'
import { findOrganization, loadOrganizations } from '@/lib/organizations'
import { hashCode } from './enrolment-codes'

export const DEVICE_HEADER = 'x-mbm-device'
const KEY_PREFIX = 'mbmd_'
const LOOKUP_CHARS = 12
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export class EnrolmentError extends Error {
  constructor(message: string, public status = 400) { super(message); this.name = 'EnrolmentError' }
}

/** Use a one-time code: create the device and return its key (shown once) */
export async function enrolDevice(input: { code: string; name: string }): Promise<{ key: string; deviceId: string; deviceType: string; organization: { id: string; name: string } }> {
  const raw = String(input.code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase()
  const name = String(input.name || '').trim().slice(0, 100)
  if (raw.length !== 12) throw new EnrolmentError('Enter the 12-character enrolment code (e.g. ABCD-EFGH-JKMN)')
  if (!name) throw new EnrolmentError('Give the device a name (e.g. "Till 1")')
  const db = systemDb()
  const code = await db.deviceEnrolmentCodes.findUnique({ where: { codePrefix: raw.slice(0, 4) } })
  const same = code && timingSafeEqual(Buffer.from(code.codeHash, 'hex'), Buffer.from(hashCode(raw), 'hex'))
  if (!code || !same) throw new EnrolmentError('That enrolment code is not recognised', 404)
  if (code.usedAt) throw new EnrolmentError('That enrolment code has already been used; ask for a new one', 409)
  if (code.expiresAt < new Date()) throw new EnrolmentError('That enrolment code has expired; ask for a new one', 410)
  await loadOrganizations().catch(() => {})
  const org = findOrganization(code.organizationId)
  if (!org || !org.isActive) throw new EnrolmentError('That organization is switched off', 409)

  const key = KEY_PREFIX + randomBytes(30).toString('base64url')
  const device = await db.$transaction(async tx => {
    // Mark the code used first; a second device racing with the same code loses
    const used = await tx.deviceEnrolmentCodes.updateMany({ where: { id: code.id, usedAt: null }, data: { usedAt: new Date() } })
    if (used.count !== 1) throw new EnrolmentError('That enrolment code has already been used; ask for a new one', 409)
    const d = await tx.devices.create({
      data: {
        organizationId: org.id, deviceType: code.deviceType, name,
        keyPrefix: key.slice(KEY_PREFIX.length, KEY_PREFIX.length + LOOKUP_CHARS), keyHash: sha256(key),
        enrolledBy: `code ${code.codePrefix}… (${code.createdBy})`,
      },
    })
    await tx.deviceEnrolmentCodes.update({ where: { id: code.id }, data: { usedByDeviceId: d.id } })
    return d
  })
  await writeSystemAudit({
    actorType: 'DEVICE', actorId: device.id, organizationId: org.id, action: 'DEVICE_ENROL',
    targetType: 'Device', targetId: device.id, outcome: 'SUCCESS', details: { name, deviceType: device.deviceType, code: `${code.codePrefix}…` },
  }).catch(err => console.error('[devices] audit failed:', err))
  return { key, deviceId: device.id, deviceType: device.deviceType, organization: { id: org.id, name: org.name } }
}

export interface DeviceIdentity { deviceId: string; organizationId: string; deviceType: string; name: string }

type CacheEntry = { at: number; identity: DeviceIdentity | null }
const TTL_MS = 60_000
const g = globalThis as unknown as { __mbmDeviceCache?: Map<string, CacheEntry>; __mbmDeviceSeen?: Map<string, number> }
const cache: Map<string, CacheEntry> = g.__mbmDeviceCache ?? (g.__mbmDeviceCache = new Map())
const seen: Map<string, number> = g.__mbmDeviceSeen ?? (g.__mbmDeviceSeen = new Map())

/** The device a key belongs to; null for an unknown or revoked key */
export async function deviceFromKey(key: string): Promise<DeviceIdentity | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length < KEY_PREFIX.length + LOOKUP_CHARS + 8 || key.length > 200) return null
  const hash = sha256(key)
  const hit = cache.get(hash)
  let identity: DeviceIdentity | null
  if (hit && Date.now() - hit.at < TTL_MS) {
    identity = hit.identity
  } else {
    const d = await systemDb().devices.findUnique({ where: { keyPrefix: key.slice(KEY_PREFIX.length, KEY_PREFIX.length + LOOKUP_CHARS) } })
    const ok = d && !d.revokedAt && timingSafeEqual(Buffer.from(d.keyHash, 'hex'), Buffer.from(hash, 'hex'))
    identity = ok ? { deviceId: d!.id, organizationId: d!.organizationId, deviceType: d!.deviceType, name: d!.name } : null
    cache.set(hash, { at: Date.now(), identity })
  }
  // "last seen", at most every 5 minutes per device
  if (identity && Date.now() - (seen.get(identity.deviceId) ?? 0) > 5 * 60_000) {
    seen.set(identity.deviceId, Date.now())
    systemDb().devices.update({ where: { id: identity.deviceId }, data: { lastSeenAt: new Date() } }).catch(() => {})
  }
  return identity
}

/** System admin: revoke a device (its key stops working within a minute) */
export async function revokeDevice(organizationId: string, deviceId: string, actor: { id: string; email: string }) {
  const db = systemDb()
  const d = await db.devices.findFirst({ where: { id: deviceId, organizationId } })
  if (!d) throw new EnrolmentError('Device not found', 404)
  if (d.revokedAt) return d
  const updated = await db.devices.update({ where: { id: d.id }, data: { revokedAt: new Date(), revokedBy: actor.email } })
  cache.clear()
  await writeSystemAudit({
    actorType: 'SYSTEM_ADMIN', actorId: actor.id, actorEmail: actor.email, organizationId, action: 'DEVICE_REVOKE',
    targetType: 'Device', targetId: d.id, outcome: 'SUCCESS', details: { name: d.name, deviceType: d.deviceType },
  }).catch(err => console.error('[devices] audit failed:', err))
  return updated
}
