/**
 * MBM-405: customer item request constants and phone formatting, shared by the server and the pages
 * (no database here, so the browser can load it).
 */
export const REQUEST_STATUSES = ['NEW', 'UNDER_REVIEW', 'ORDERED', 'IN_STOCK', 'CUSTOMERS_NOTIFIED', 'DECLINED', 'CLOSED', 'EXPIRED'] as const
export type RequestStatus = typeof REQUEST_STATUSES[number]
export const STATUS_LABELS: Record<RequestStatus, string> = {
  NEW: 'New', UNDER_REVIEW: 'Under review', ORDERED: 'Ordered', IN_STOCK: 'In stock',
  CUSTOMERS_NOTIFIED: 'Customers notified', DECLINED: 'Will not stock', CLOSED: 'Closed', EXPIRED: 'Expired',
}
/** Still waiting for a decision: these can expire and take new customers. */
export const OPEN_STATUSES: RequestStatus[] = ['NEW', 'UNDER_REVIEW']
/** Finished: new customers start a new request instead of joining these. */
export const FINISHED_STATUSES: RequestStatus[] = ['DECLINED', 'CLOSED', 'EXPIRED']

export const DEMAND_STATUSES = ['WAITING', 'NOTIFIED', 'PURCHASED', 'NOT_INTERESTED'] as const
export type DemandStatus = typeof DEMAND_STATUSES[number]

export const EXPECTED_OPTIONS = [
  { value: 'TODAY', label: 'Today', days: 0 },
  { value: 'THIS_WEEK', label: 'This week', days: 7 },
  { value: 'THIS_MONTH', label: 'This month', days: 30 },
  { value: 'WITHIN_3_MONTHS', label: 'Within 3 months', days: 90 },
  { value: 'NOT_SURE', label: 'Not sure', days: null },
] as const

export const EXPIRY_MONTHS = 3

export function expectedByFor(label: string | null | undefined, from = new Date()): Date | null {
  const o = EXPECTED_OPTIONS.find(x => x.value === label)
  if (!o || o.days === null) return null
  const d = new Date(from)
  d.setDate(d.getDate() + o.days)
  d.setHours(23, 59, 59, 0)
  return d
}

/** The date an open request expires: 3 months after the latest customer asked. */
export function expiresAt(lastDemandAt: Date): Date {
  const d = new Date(lastDemandAt)
  d.setMonth(d.getMonth() + EXPIRY_MONTHS)
  return d
}

/**
 * A phone number reduced to digits with the country code, so formatting doesn't stop a match:
 * "+263 77 123 4567", "0771234567" and "263771234567" all give "263771234567".
 * The app's default country is Zimbabwe (263).
 */
export function phoneKey(raw: string | null | undefined): string | null {
  if (!raw) return null
  let d = String(raw).replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.startsWith('0')) d = '263' + d.slice(1)
  else if (d.length === 9) d = '263' + d
  return d.length >= 9 ? d : null
}

export const DEMAND_LABELS: Record<DemandStatus, string> = {
  WAITING: 'Waiting', NOTIFIED: 'Notified', PURCHASED: 'Bought', NOT_INTERESTED: 'No longer interested',
}

export const expectedLabelOf = (v: string | null | undefined) => EXPECTED_OPTIONS.find(o => o.value === v)?.label || ''

/** A WhatsApp chat with a ready message (no SMS provider needed); null without a usable number. */
export function whatsappLink(phone: string | null | undefined, text: string): string | null {
  const k = phoneKey(phone)
  return k ? `https://wa.me/${k}?text=${encodeURIComponent(text)}` : null
}

export function arrivedMessage(customerName: string | null | undefined, item: string, businessName: string) {
  return `Hi${customerName ? ' ' + customerName.split(' ')[0] : ''}, the ${item} you asked for is now in stock at ${businessName}. We can keep one for you.`
}

export const STATUS_STYLE: Record<string, string> = {
  NEW: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  UNDER_REVIEW: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  ORDERED: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300',
  IN_STOCK: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  CUSTOMERS_NOTIFIED: 'bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300',
  DECLINED: 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
  CLOSED: 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
  EXPIRED: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
}
