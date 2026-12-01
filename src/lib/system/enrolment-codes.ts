/**
 * MBM-384 (D): one-time codes a device uses to enrol into an organization.
 * Only a SHA-256 hash and the first 4 characters (for lookup) are stored;
 * the code itself is shown once, when it is created. Enrolment itself
 * (code → device key) arrives in phase 6.
 */
import { createHash, randomInt } from 'crypto'
import { systemDb } from '@/lib/system-db'

export const DEVICE_TYPES = ['POS_TILL', 'R710_AGENT', 'WORKSTATION_AGENT', 'PRINT_WORKER', 'CUSTOMER_DISPLAY', 'SCALE'] as const
export type DeviceType = typeof DEVICE_TYPES[number]

// No 0/O, 1/I/L: easy to read out and type on a till
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const hashCode = (code: string) => createHash('sha256').update(code.replace(/[^A-Z0-9]/gi, '').toUpperCase()).digest('hex')

export async function createEnrolmentCode(organizationId: string, deviceType: string, hours: number, createdBy: string) {
  if (!DEVICE_TYPES.includes(deviceType as DeviceType)) throw new Error(`Device type must be one of ${DEVICE_TYPES.join(', ')}`)
  const validHours = Math.min(Math.max(Math.round(hours) || 24, 1), 168)
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
    const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`
    try {
      const row = await systemDb().deviceEnrolmentCodes.create({
        data: { organizationId, deviceType, codePrefix: raw.slice(0, 4), codeHash: hashCode(raw), expiresAt: new Date(Date.now() + validHours * 3_600_000), createdBy },
        select: { id: true, deviceType: true, codePrefix: true, expiresAt: true, createdAt: true },
      })
      return { ...row, code }
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err // prefix taken: draw again
    }
  }
  throw new Error('Could not create a unique code; try again')
}
