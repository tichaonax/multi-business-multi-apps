/**
 * MBM-396: back-entry mode in the browser (see src/lib/back-entry.ts for the server side).
 *
 * While a back-entry day is active on this till (localStorage 'mbm-back-entry'):
 *  - the POS's own sale requests (POST /api/universal/orders, /api/restaurant/orders)
 *    carry backEntryDayId, so the server writes the sale under that date. A sale
 *    for ANOTHER business is stopped here, so it can never become a live sale by mistake;
 *  - the cart is held per date: entering swaps the live cart out and the date's
 *    cart in, exiting swaps them back (cart-<business> and global-cart-<business>).
 */

export interface BackEntryState {
  businessId: string
  businessName: string
  dayId: string
  businessDate: string // YYYY-MM-DD
  posPath: string      // the POS page back entry runs on
  userId?: string
}

const KEY = 'mbm-back-entry'
const CART_KEYS = (b: string) => [`cart-${b}`, `global-cart-${b}`]
const LIVE_HELD = (k: string) => `${k}::live-held`
const DAY_HELD = (k: string, dayId: string) => `${k}::back-entry-${dayId}`

export function getBackEntry(): BackEntryState | null {
  if (typeof window === 'undefined') return null
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null')
    return s && s.dayId && s.businessId ? s : null
  } catch { return null }
}

const move = (from: string, to: string) => {
  const v = localStorage.getItem(from)
  if (v != null) localStorage.setItem(to, v)
  else localStorage.removeItem(to)
  localStorage.removeItem(from)
}

/** Enter: hold the live cart, bring back the date's cart (empty the first time) */
export function enterBackEntry(state: BackEntryState) {
  for (const k of CART_KEYS(state.businessId)) {
    move(k, LIVE_HELD(k))
    move(DAY_HELD(k, state.dayId), k)
  }
  localStorage.setItem(KEY, JSON.stringify(state))
}

/** Exit: hold the date's cart (unless the date is finished), bring the live cart back */
export function exitBackEntry(opts: { dayFinished?: boolean } = {}) {
  const s = getBackEntry()
  if (s) {
    for (const k of CART_KEYS(s.businessId)) {
      if (opts.dayFinished) localStorage.removeItem(k)
      else move(k, DAY_HELD(k, s.dayId))
      move(LIVE_HELD(k), k)
    }
  }
  localStorage.removeItem(KEY)
}

/** Drop the held cart of a finished date that isn't the active one */
export function dropHeldCart(businessId: string, dayId: string) {
  for (const k of CART_KEYS(businessId)) localStorage.removeItem(DAY_HELD(k, dayId))
}

const ORDER_PATHS = new Set(['/api/universal/orders', '/api/restaurant/orders'])

/** Once per page: tag the POS's sale requests with the active back-entry day */
export function installBackEntryFetch() {
  const w = window as any
  if (w.__mbmBackEntryFetch) return
  w.__mbmBackEntryFetch = true
  const original = window.fetch.bind(window)
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const s = getBackEntry()
    if (s && init && typeof init.body === 'string' && (init.method || 'GET').toUpperCase() === 'POST') {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const path = new URL(raw, window.location.origin).pathname
      if (ORDER_PATHS.has(path)) {
        let body: any = null
        try { body = JSON.parse(init.body) } catch { /* not JSON: leave it */ }
        if (body && typeof body === 'object') {
          if (body.businessId && body.businessId !== s.businessId) {
            const error = `Back entry is on for ${s.businessName} (${s.businessDate}). Exit back entry before selling for another business.`
            return new Response(JSON.stringify({ success: false, error }), { status: 409, headers: { 'Content-Type': 'application/json' } })
          }
          init = { ...init, body: JSON.stringify({ ...body, backEntryDayId: s.dayId }) }
        }
      }
    }
    return original(input as any, init)
  }
}

export const POS_PATHS = ['/grocery/pos', '/clothing/pos', '/hardware/pos', '/restaurant/pos', '/universal/pos']
export const isPosPath = (p: string) => POS_PATHS.some(x => p === x || p.startsWith(x + '/'))

/** "Mon 1 Dec 2026" */
export const longDate = (d: string) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
