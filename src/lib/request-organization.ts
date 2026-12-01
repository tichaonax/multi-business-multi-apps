/**
 * MBM-384: used by server.ts before a request reaches Next.js. Reads the
 * session cookie (a next-auth JWT, so it can't be forged) to find:
 *  - the organization the request runs for (`@/lib/prisma` uses it);
 *  - whether a system administrator is signed in: they only reach /system,
 *    /api/system and sign-in; organization users never reach /system.
 * With two or more organizations, an API call with no organization (not
 * signed in, no device key) is refused here unless it is on the public list.
 */
import type { IncomingMessage } from 'http'
import { getToken } from 'next-auth/jwt'
import { organizationMode, findOrganization, fallbackOrganization } from './organizations'
import { licenceStatesFor } from './licensing/licence-cache'
import { missingModuleForPath, MODULES } from './licensing/modules'

export const SESSION_COOKIE = 'multi-business.session-token'

/** Reachable with no organization once there are several (sign-in, health, app updates) */
const PUBLIC_API = ['/api/auth/', '/api/health', '/api/version', '/api/public/electron/', '/api/public/build-version', '/api/public/root-ca']
/** Where a system administrator may go */
const SYSTEM_AREA = ['/system', '/api/system', '/api/auth/', '/auth/']

/** 'a/' = everything under a/; 'a' = a itself and everything under it */
const startsWithAny = (path: string, list: string[]) =>
  list.some(p => (p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(p + '/')))
const isAsset = (path: string) => path.startsWith('/_next/') || path === '/favicon.ico' || /\.[a-z0-9]{2,5}$/i.test(path)

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) {
      const k = part.slice(0, i).trim()
      try { out[k] = decodeURIComponent(part.slice(i + 1).trim()) } catch { out[k] = part.slice(i + 1).trim() }
    }
  }
  return out
}

export type RequestDecision =
  | { action: 'continue'; organizationId: string | null }
  | { action: 'reply'; status: number; json?: Record<string, unknown>; location?: string }

export async function decideRequest(req: IncomingMessage, path: string): Promise<RequestDecision> {
  if (isAsset(path)) return { action: 'continue', organizationId: null }

  const token: any = await getToken({
    req: { headers: req.headers, cookies: parseCookies(req.headers.cookie) } as any,
    secret: process.env.NEXTAUTH_SECRET,
    cookieName: SESSION_COOKIE,
  }).catch(() => null)
  const isApi = path.startsWith('/api/')
  const refuse = (status: number, error: string, location: string): RequestDecision =>
    isApi ? { action: 'reply', status, json: { error } } : { action: 'reply', status: 302, location }

  // System administrators: /system only
  if (token?.kind === 'SYSTEM_ADMIN') {
    if (startsWithAny(path, SYSTEM_AREA)) return { action: 'continue', organizationId: null }
    return refuse(403, 'System administrators manage organizations from /system', '/system')
  }
  // Everyone else: never /system
  if (startsWithAny(path, ['/system', '/api/system'])) {
    return refuse(403, 'Only the system administrator can open this', token ? '/' : '/auth/signin')
  }

  const organizationId: string | null = token?.organizationId ?? null
  const mode = organizationMode()
  if (mode === 'legacy') return { action: 'continue', organizationId }

  if (mode === 'multi') {
    // Several organizations: the session's organization must exist and be on
    if (organizationId) {
      const org = findOrganization(organizationId)
      if (!org || !org.isActive) return refuse(401, 'Your organization is not available. Please sign in again.', '/auth/signin')
    } else {
      if (isApi && !startsWithAny(path, PUBLIC_API)) return { action: 'reply', status: 401, json: { error: 'Sign in required' } }
      return { action: 'continue', organizationId: null }
    }
  }

  // Phase 4: the organization must be licensed for the module(s) the path belongs to
  // (with one organization, requests without one are checked against it)
  const licensedFor = organizationId ?? fallbackOrganization()?.id ?? null
  if (licensedFor && !isAsset(path)) {
    const { states } = await licenceStatesFor(licensedFor)
    const missing = missingModuleForPath(path, states)
    if (missing && !(missing === 'system' && process.env.MBM_DEMO_TOOLS === 'on')) {
      const name = MODULES.find(m => m.key === missing)?.name ?? missing
      if (isApi) {
        return { action: 'reply', status: 403, json: {
          error: missing === 'system' ? 'This is for the system administrator only' : `${name} isn't licensed for your organization`,
          code: 'MODULE_NOT_LICENSED', module: missing,
        } }
      }
      return { action: 'reply', status: 302, location: `/unlicensed?module=${encodeURIComponent(missing)}` }
    }
  }
  return { action: 'continue', organizationId }
}
