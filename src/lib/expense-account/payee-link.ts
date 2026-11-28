// MBM-374: a payee's name and the link to its payment history
// (/expense-accounts/reports/payee-history, which accepts these in the address).
type Named = { id: string; fullName?: string | null; name?: string | null } | null | undefined

export interface PayeeRefs {
  payeePerson?: Named
  payeeEmployee?: Named
  payeeUser?: Named
  payeeBusiness?: Named
  payeeSupplier?: Named
}

const TYPES: [keyof PayeeRefs, string][] = [
  ['payeeEmployee', 'EMPLOYEE'],
  ['payeePerson', 'PERSON'],
  ['payeeSupplier', 'SUPPLIER'],
  ['payeeUser', 'USER'],
  ['payeeBusiness', 'BUSINESS'],
]

export function payeeHistoryHref(type: string, id: string, name: string) {
  return `/expense-accounts/reports/payee-history?payeeType=${type}&payeeId=${encodeURIComponent(id)}&payeeName=${encodeURIComponent(name)}&allTime=true`
}

/** The payee set on an item/section: its name and payment-history link, or null */
export function payeeLink(p: PayeeRefs): { name: string; href: string } | null {
  for (const [key, type] of TYPES) {
    const x = p[key]
    const name = x?.fullName || x?.name
    if (x?.id && name) return { name, href: payeeHistoryHref(type, x.id, name) }
  }
  return null
}
