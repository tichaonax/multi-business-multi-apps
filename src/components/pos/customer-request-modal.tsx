'use client'

// MBM-405: record an item a customer asked for that the business doesn't stock, from any POS, without
// touching the sale in progress. Similar open requests show while typing, so the customer can be added
// to one instead of starting a duplicate; a phone number is matched to the existing customer record.
import { useEffect, useRef, useState } from 'react'
import { ModalPortal } from '@/components/ui/modal-portal'
import { useToastContext } from '@/components/ui/toast'

const EXPECTED = [
  { value: 'TODAY', label: 'Today' },
  { value: 'THIS_WEEK', label: 'This week' },
  { value: 'THIS_MONTH', label: 'This month' },
  { value: 'WITHIN_3_MONTHS', label: 'Within 3 months' },
  { value: 'NOT_SURE', label: 'Not sure' },
]

interface Suggestion { id: string; description: string; details: string | null; status: string; customers: number }
interface Match { id: string; name: string; customerNumber: string; otherBusiness: string | null }

export function CustomerRequestModal({ businessId, onClose }: { businessId: string; onClose: () => void }) {
  const toast = useToastContext()
  const [description, setDescription] = useState('')
  const [details, setDetails] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [expected, setExpected] = useState('')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [chosen, setChosen] = useState<Suggestion | null>(null)
  const [match, setMatch] = useState<Match | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const first = useRef<HTMLInputElement>(null)

  useEffect(() => { first.current?.focus() }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // similar open requests while typing
  useEffect(() => {
    if (chosen || description.trim().length < 2) { setSuggestions([]); return }
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/customer-requests/suggest?businessId=${businessId}&q=${encodeURIComponent(description)}`)
        const j = await r.json()
        setSuggestions(j.data || [])
      } catch { setSuggestions([]) }
    }, 300)
    return () => clearTimeout(t)
  }, [description, chosen, businessId])

  // the existing customer with this phone number
  useEffect(() => {
    const digits = phone.replace(/\D/g, '')
    if (digits.length < 9) { setMatch(null); return }
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/customer-requests/customer-lookup?businessId=${businessId}&phone=${encodeURIComponent(phone)}`)
        const j = await r.json()
        setMatch(j.data || null)
      } catch { setMatch(null) }
    }, 400)
    return () => clearTimeout(t)
  }, [phone, businessId])

  async function save() {
    setError('')
    if (!chosen && !description.trim()) { setError('Type the item the customer asked for'); return }
    setSaving(true)
    try {
      const r = await fetch('/api/customer-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId,
          requestId: chosen?.id,
          description: chosen ? undefined : description.trim(),
          details: chosen ? undefined : details.trim() || undefined,
          notes: chosen && details.trim() ? details.trim() : undefined,
          quantity: Number(quantity) || 1,
          customerPhone: phone.trim() || undefined,
          customerName: name.trim() || undefined,
          expectedLabel: expected || undefined,
        }),
      })
      const j = await r.json()
      if (!r.ok) { setError(j.error || 'Could not save the request'); return }
      toast.push(`🙋 ${j.message}`)
      onClose()
    } catch {
      setError('Could not save the request (connection problem)')
    } finally {
      setSaving(false)
    }
  }

  const input = 'w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-primary text-sm focus:outline-none focus:ring-2 focus:ring-blue-500'
  const label = 'block text-xs font-medium text-secondary mb-1'

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[1000] flex items-start sm:items-center justify-center bg-black/50 p-3 overflow-y-auto" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
        <div className="w-full max-w-lg rounded-xl bg-white dark:bg-gray-800 shadow-2xl border border-gray-200 dark:border-gray-700" role="dialog" aria-label="Customer request">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-primary">🙋 Customer Request</h2>
            <button onClick={onClose} className="text-secondary hover:text-primary text-xl leading-none" aria-label="Close">×</button>
          </div>
          <p className="px-4 pt-3 text-xs text-secondary">An item the customer asked for that we don&apos;t have. The sale on screen is not affected.</p>

          <div className="p-4 space-y-3">
            <div>
              <label className={label} htmlFor="cr-item">Item asked for *</label>
              {chosen ? (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/30 text-sm">
                  <span className="text-primary">➕ Adding to <strong>{chosen.description}</strong> <span className="text-secondary">({chosen.customers} asked before)</span></span>
                  <button onClick={() => setChosen(null)} className="text-blue-700 dark:text-blue-300 text-xs underline">New request instead</button>
                </div>
              ) : (
                <>
                  <input id="cr-item" ref={first} value={description} onChange={e => setDescription(e.target.value)} maxLength={200}
                    placeholder="e.g. Size 8 school shoes, black" className={input} />
                  {suggestions.length > 0 && (
                    <div className="mt-1 rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700">
                      <p className="px-3 py-1 text-[11px] text-secondary">Already asked for? Tap one to add this customer to it:</p>
                      {suggestions.map(s => (
                        <button key={s.id} onClick={() => { setChosen(s); setSuggestions([]) }}
                          className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700">
                          <span className="text-primary">{s.description}</span>
                          {s.details && <span className="text-secondary"> · {s.details}</span>}
                          <span className="float-right text-xs text-secondary">{s.customers} customer{s.customers === 1 ? '' : 's'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className={label} htmlFor="cr-details">{chosen ? 'Note (optional)' : 'Brand, size, notes (optional)'}</label>
                <input id="cr-details" value={details} onChange={e => setDetails(e.target.value)} maxLength={300} className={input} />
              </div>
              <div>
                <label className={label} htmlFor="cr-qty">Quantity</label>
                <input id="cr-qty" type="number" min={1} value={quantity} onChange={e => setQuantity(e.target.value)} className={input} />
              </div>
            </div>

            <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 space-y-2">
              <p className="text-xs text-amber-800 dark:text-amber-300">📞 Ask for a phone number, so we can call them when it arrives.</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={label} htmlFor="cr-phone">Phone</label>
                  <input id="cr-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="077 123 4567" className={input} />
                </div>
                <div>
                  <label className={label} htmlFor="cr-name">Name</label>
                  <input id="cr-name" value={name} onChange={e => setName(e.target.value)} placeholder={match?.name || ''} className={input} />
                </div>
              </div>
              {match && (
                <p className="text-xs text-green-700 dark:text-green-400">
                  ✓ Existing customer: <strong>{match.name}</strong> ({match.customerNumber}){match.otherBusiness ? ` — from ${match.otherBusiness}` : ''}. Linked to this request; their details are not changed.
                </p>
              )}
            </div>

            <div>
              <p className={label}>When would they buy?</p>
              <div className="flex flex-wrap gap-1.5">
                {EXPECTED.map(o => (
                  <button key={o.value} onClick={() => setExpected(expected === o.value ? '' : o.value)}
                    className={`px-2.5 py-1 rounded-full text-xs border ${expected === o.value ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 dark:border-gray-600 text-primary hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          </div>

          <div className="flex justify-end gap-2 px-4 py-3 border-t border-gray-200 dark:border-gray-700">
            <button onClick={onClose} className="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary">Cancel</button>
            <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium">
              {saving ? 'Saving…' : chosen ? 'Add customer' : 'Save request'}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  )
}
