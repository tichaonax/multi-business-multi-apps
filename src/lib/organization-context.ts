/**
 * MBM-384: which organization the current work belongs to.
 *
 * server.ts wraps every HTTP request in a store holding the organization taken
 * from the session cookie; background work uses runForOrganization(). The store
 * lives on globalThis because server.ts and the Next.js bundle load separate
 * copies of this module (proven in the phase 0 spike).
 *
 * `@/lib/prisma` reads it on every use to pick the organization's database.
 */
import * as asyncHooks from 'async_hooks'
import type { AsyncLocalStorage } from 'async_hooks'

export interface OrganizationStore {
  /** The organization this work runs for; null = not known (yet) */
  organizationId: string | null
}

// Created on first use: this module also reaches the browser bundle through
// shared helpers (next.config.js gives it an empty async_hooks there), where
// none of these functions is ever called
const g = globalThis as unknown as { __mbmOrgStore?: AsyncLocalStorage<OrganizationStore> }
const store = (): AsyncLocalStorage<OrganizationStore> =>
  g.__mbmOrgStore ?? (g.__mbmOrgStore = new asyncHooks.AsyncLocalStorage<OrganizationStore>())
const als = {
  run: <T>(s: OrganizationStore, fn: () => T): T => store().run(s, fn),
  getStore: (): OrganizationStore | undefined => store().getStore(),
}

/** Run one HTTP request (server.ts) with its organization, or none */
export function runWithRequestOrganization<T>(organizationId: string | null, fn: () => T): T {
  return als.run({ organizationId }, fn)
}

/** Background work (schedulers, jobs, device sockets) for one organization */
export function runForOrganization<T>(organizationId: string, fn: () => T): T {
  return als.run({ organizationId }, fn)
}

/**
 * Sign-in only: once the email / username tells us the organization, the rest
 * of the sign-in request (password check, session record) uses it. It replaces
 * whatever an older cookie on the same browser said.
 */
export function enterOrganizationForSignIn(organizationId: string): void {
  const store = als.getStore()
  if (!store) throw new Error('enterOrganizationForSignIn called outside a request')
  store.organizationId = organizationId
}

/** The organization of the current request / job; null when there is none */
export function currentOrganizationId(): string | null {
  return als.getStore()?.organizationId ?? null
}
