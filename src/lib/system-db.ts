/**
 * MBM-384: the SYSTEM database client (organizations, system admins, sign-in
 * directory, devices, licences, audit trail) — separate from each
 * organization's own database (`@/lib/prisma`).
 *
 * Schema: prisma-system/schema.prisma. Address: SYSTEM_DATABASE_URL, or
 * DATABASE_URL with "_system" added to the database name (same rule as
 * scripts/system-db.js).
 */
import { PrismaClient } from '.prisma/system-client'

export function systemDatabaseUrl(): string {
  if (process.env.SYSTEM_DATABASE_URL) return process.env.SYSTEM_DATABASE_URL
  const main = process.env.DATABASE_URL
  if (!main) throw new Error('DATABASE_URL is not set, so the system database address is unknown')
  const u = new URL(main)
  u.pathname = '/' + decodeURIComponent(u.pathname.replace(/^\//, '')) + '_system'
  return u.toString()
}

const g = globalThis as unknown as { __mbmSystemDb?: PrismaClient }

/** Created on first use, so importing this module never needs the database */
export function systemDb(): PrismaClient {
  if (!g.__mbmSystemDb) {
    g.__mbmSystemDb = new PrismaClient({
      datasources: { db: { url: systemDatabaseUrl() } },
      log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
    })
  }
  return g.__mbmSystemDb
}

export type AuditActorType = 'SYSTEM_ADMIN' | 'LOCAL_ADMIN' | 'USER' | 'DEVICE' | 'SYSTEM'
export type AuditAction =
  | 'BACKUP' | 'RESTORE'
  | 'ORGANIZATION_CREATE' | 'ORGANIZATION_UPDATE'
  | 'BUSINESS_CREATE' | 'BUSINESS_DEACTIVATE' | 'BUSINESS_REACTIVATE'
  | 'LICENSE_CHANGE'
  | 'LOCAL_ADMIN_CREATE' | 'LOCAL_ADMIN_PASSWORD_RESET'
  | 'SYSTEM_ADMIN_CREATE' | 'SYSTEM_ADMIN_PASSWORD_RESET'
  | 'DEVICE_ENROL' | 'DEVICE_REVOKE' | 'ENROLMENT_CODE_CREATE'
  | 'MIGRATION'

export interface AuditEntry {
  actorType: AuditActorType
  actorId?: string | null
  actorEmail?: string | null
  organizationId?: string | null
  action: AuditAction
  targetType?: string | null
  targetId?: string | null
  outcome: 'SUCCESS' | 'FAILURE'
  details?: Record<string, unknown> | null
}

/**
 * Append an entry to the audit trail. Entries can never be changed or removed
 * (the database refuses UPDATE / DELETE / TRUNCATE on the table).
 */
export async function writeSystemAudit(entry: AuditEntry): Promise<void> {
  await systemDb().systemAuditLog.create({
    data: {
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      actorEmail: entry.actorEmail ?? null,
      organizationId: entry.organizationId ?? null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      outcome: entry.outcome,
      details: (entry.details ?? undefined) as any,
    },
  })
}
