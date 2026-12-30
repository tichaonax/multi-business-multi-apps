'use client'

// MBM-405: one customer request: who is waiting, status with history, the inventory item it became,
// merging a duplicate, and contacting customers (call / WhatsApp, no SMS provider needed).
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { ContentLayout } from '@/components/layout/content-layout'
import { useToastContext } from '@/components/ui/toast'
import { useConfirm } from '@/components/ui/confirm-modal'
import {
  REQUEST_STATUSES, STATUS_LABELS, STATUS_STYLE, DEMAND_STATUSES, DEMAND_LABELS, expectedLabelOf,
  whatsappLink, arrivedMessage, type RequestStatus, type DemandStatus,
} from '@/lib/customer-requests-shared'

interface Demand {
  id: string; customerName: string | null; customerPhone: string | null; customer: { id: string; name: string; customerNumber: string } | null
  quantity: number; expectedBy: string | null; expectedLabel: string | null; notes: string | null; timesAsked: number
  lastAskedAt: string; createdAt: string; status: DemandStatus; enteredBy: string
}
interface Detail {
  id: string; businessId: string; businessName: string; description: string; details: string | null; status: RequestStatus
  product: { id: string; name: string; sku: string | null } | null; createdAt: string; createdBy: string; expiresAt: string | null
  mergedInto: { id: string; description: string } | null; mergedFrom: { id: string; description: string }[]
  customers: number; totalQuantity: number; timesAsked: number; soonestExpected: string | null; lastRequested: string | null
  demands: Demand[]; history: { id: string; fromStatus: string | null; toStatus: string; note: string | null; at: string; by: string; system: boolean }[]
}

const when = (d: string | null, time = false) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) }) : '—')

export default function CustomerRequestDetailPage() {
  const { requestId } = useParams<{ requestId: string }>()
  const router = useRouter()
  const toast = useToastContext()
  const confirm = useConfirm()
  const [r, setR] = useState<Detail | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [error, setError] = useState('')
  const [newStatus, setNewStatus] = useState<RequestStatus | ''>('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [productQ, setProductQ] = useState('')
  const [products, setProducts] = useState<{ id: string; name: string; sku?: string }[]>([])
  const [others, setOthers] = useState<{ id: string; description: string; customers: number }[]>([])
  const [mergeInto, setMergeInto] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/customer-requests/${requestId}`)
      const j = await res.json()
      if (!res.ok) { setError(j.error || 'Could not load the request'); return }
      setR(j.data); setCanManage(!!j.canManage); setNewStatus('')
    } catch { setError('Could not load the request') }
  }, [requestId])
  useEffect(() => { load() }, [load])

  // other open requests of the business, for merging a duplicate into one of them
  useEffect(() => {
    if (!r || !canManage) return
    fetch(`/api/customer-requests?businessId=${r.businessId}&status=active&sort=customers`).then(x => x.json())
      .then(j => setOthers((j.data || []).filter((o: any) => o.id !== r.id))).catch(() => {})
  }, [r, canManage])

  // inventory search, to link the item it became
  useEffect(() => {
    if (!r || productQ.trim().length < 2) { setProducts([]); return }
    const t = setTimeout(() => {
      fetch(`/api/universal/products?businessId=${r.businessId}&search=${encodeURIComponent(productQ)}&limit=8`).then(x => x.json())
        .then(j => setProducts((j.data || []).slice(0, 8).map((p: any) => ({ id: p.id, name: p.name, sku: p.sku })))).catch(() => setProducts([]))
    }, 300)
    return () => clearTimeout(t)
  }, [productQ, r])

  async function patch(body: any, done: string) {
    setBusy(true)
    try {
      const res = await fetch(`/api/customer-requests/${requestId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json()
      if (!res.ok) { toast.error(j.error || 'Could not save'); return }
      toast.push(done); setNote(''); setProductQ(''); setProducts([]); await load()
    } finally { setBusy(false) }
  }

  async function setDemand(d: Demand, status: DemandStatus) {
    const res = await fetch(`/api/customer-requests/demands/${d.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) })
    const j = await res.json()
    if (!res.ok) { toast.error(j.error || 'Could not save'); return }
    await load()
  }

  async function merge() {
    const target = others.find(o => o.id === mergeInto)
    if (!r || !target) return
    const ok = await confirm({
      title: `Merge into "${target.description}"?`,
      description: `The ${r.demands.length} customer entr${r.demands.length === 1 ? 'y' : 'ies'} move there (a customer already on it gets a repeat instead of a second entry), and this request is closed. This can't be undone.`,
      confirmText: 'Merge',
    })
    if (!ok) return
    setBusy(true)
    try {
      const res = await fetch(`/api/customer-requests/${r.id}/merge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ intoId: target.id }) })
      const j = await res.json()
      if (!res.ok) { toast.error(j.error || 'Could not merge'); return }
      toast.push(j.message); router.push(`/customer-requests/${target.id}`)
    } finally { setBusy(false) }
  }

  if (error) return <ContentLayout title="🙋 Customer Request"><p className="text-red-600 dark:text-red-400">{error}</p></ContentLayout>
  if (!r) return <ContentLayout title="🙋 Customer Request"><p className="text-secondary">Loading…</p></ContentLayout>

  const card = 'rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4'
  const field = 'px-2 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-primary'
  const statusChoices = REQUEST_STATUSES.filter(s => s !== 'EXPIRED' && s !== r.status)
  const closedByMerge = !!r.mergedInto

  return (
    <ContentLayout title={`🙋 ${r.description}`} subtitle={`${r.businessName} · first asked ${when(r.createdAt)} by ${r.createdBy}`}>
      <div className="space-y-4">
        <Link href="/customer-requests" className="text-sm text-blue-600 dark:text-blue-400 hover:underline">← All customer requests</Link>

        <div className={`${card} grid grid-cols-2 sm:grid-cols-5 gap-3`}>
          <div><p className="text-xs text-secondary">Status</p><span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLE[r.status]}`}>{STATUS_LABELS[r.status]}</span></div>
          <div><p className="text-xs text-secondary">Customers</p><p className="text-xl font-bold text-primary">{r.customers}</p></div>
          <div><p className="text-xs text-secondary">Total quantity</p><p className="text-xl font-bold text-primary">{r.totalQuantity}</p></div>
          <div><p className="text-xs text-secondary">Soonest they&apos;d buy</p><p className="text-primary">{when(r.soonestExpected)}</p></div>
          <div><p className="text-xs text-secondary">Last asked</p><p className="text-primary">{when(r.lastRequested)}</p></div>
          {r.details && <p className="col-span-full text-sm text-secondary">Details: {r.details}</p>}
          {r.expiresAt && <p className="col-span-full text-xs text-secondary">⏳ Expires on {when(r.expiresAt)} unless it is ordered or another customer asks for it.</p>}
          {r.mergedInto && <p className="col-span-full text-sm">Merged into <Link className="text-blue-600 dark:text-blue-400 underline" href={`/customer-requests/${r.mergedInto.id}`}>{r.mergedInto.description}</Link>.</p>}
          {r.mergedFrom.length > 0 && <p className="col-span-full text-xs text-secondary">Merged in: {r.mergedFrom.map(m => m.description).join(', ')}</p>}
        </div>

        {canManage && !closedByMerge && (
          <div className={`${card} space-y-3`}>
            <h3 className="font-semibold text-primary">Update</h3>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-sm text-secondary">{r.status === 'EXPIRED' ? 'Reopen as' : 'New status'}
                <select value={newStatus} onChange={e => setNewStatus(e.target.value as RequestStatus)} className={`${field} block mt-1`}>
                  <option value="">—</option>
                  {statusChoices.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
                </select>
              </label>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional), e.g. ordered from supplier X" className={`${field} flex-1 min-w-[12rem]`} />
              <button disabled={busy || (!newStatus && !note.trim())} onClick={() => patch({ status: newStatus || undefined, note: note.trim() || undefined }, newStatus ? `Status: ${STATUS_LABELS[newStatus]}` : 'Note added')}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm">Save</button>
            </div>

            <div>
              <p className="text-sm text-secondary mb-1">📦 Inventory item: {r.product ? <strong className="text-primary">{r.product.name}{r.product.sku ? ` (${r.product.sku})` : ''}</strong> : 'not linked yet'}
                {r.product && <button onClick={() => patch({ productId: null }, 'Inventory link removed')} className="ml-2 text-xs text-red-600 underline">remove</button>}
              </p>
              <input value={productQ} onChange={e => setProductQ(e.target.value)} placeholder="Once stocked: search the inventory item to link" className={`${field} w-full max-w-md`} />
              {products.length > 0 && (
                <div className="mt-1 max-w-md rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700">
                  {products.map(p => (
                    <button key={p.id} onClick={() => patch({ productId: p.id, ...(r.status !== 'IN_STOCK' && r.status !== 'CUSTOMERS_NOTIFIED' ? { status: 'IN_STOCK', note: `Linked to ${p.name}` } : {}) }, `Linked to ${p.name}`)}
                      className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 text-primary">{p.name}{p.sku ? <span className="text-secondary"> · {p.sku}</span> : null}</button>
                  ))}
                </div>
              )}
            </div>

            {others.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-secondary">Same item entered differently? Merge into</span>
                <select value={mergeInto} onChange={e => setMergeInto(e.target.value)} className={field}>
                  <option value="">choose a request…</option>
                  {others.map(o => <option key={o.id} value={o.id}>{o.description} ({o.customers})</option>)}
                </select>
                <button disabled={!mergeInto || busy} onClick={merge} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary disabled:opacity-50">Merge</button>
              </div>
            )}
          </div>
        )}

        <div className={card}>
          <h3 className="font-semibold text-primary mb-2">Customers waiting</h3>
          {r.demands.length === 0 ? <p className="text-sm text-secondary">No customers on this request.</p> : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="text-xs uppercase text-secondary"><tr>
                  <th className="py-1 text-left">Customer</th><th className="text-right">Qty</th><th className="text-left pl-3">Would buy</th>
                  <th className="text-left">Asked</th><th className="text-left">Status</th>{canManage && <th className="text-left">Contact</th>}
                </tr></thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                  {r.demands.map(d => {
                    const wa = canManage ? whatsappLink(d.customerPhone, arrivedMessage(d.customerName, r.description, r.businessName)) : null
                    return (
                      <tr key={d.id} className={d.status === 'NOT_INTERESTED' ? 'opacity-50' : ''}>
                        <td className="py-1.5 pr-2">
                          {canManage ? (
                            <>
                              <span className="text-primary">{d.customerName || 'No name given'}</span>
                              {d.customer && <span className="text-xs text-green-700 dark:text-green-400"> · {d.customer.customerNumber}</span>}
                              {d.customerPhone && <div className="text-xs text-secondary">{d.customerPhone}</div>}
                            </>
                          ) : <span className="text-secondary">A customer</span>}
                          {d.notes && <div className="text-xs text-secondary">“{d.notes}”</div>}
                        </td>
                        <td className="text-right text-primary">{d.quantity}</td>
                        <td className="pl-3 text-primary">{d.expectedLabel ? expectedLabelOf(d.expectedLabel) : '—'}</td>
                        <td className="text-primary">{when(d.lastAskedAt)}{d.timesAsked > 1 && <span className="text-xs text-secondary"> ({d.timesAsked}×)</span>}<div className="text-[11px] text-secondary">by {d.enteredBy}</div></td>
                        <td>
                          {canManage ? (
                            <select value={d.status} onChange={e => setDemand(d, e.target.value as DemandStatus)} className={`${field} text-xs py-1`}>
                              {DEMAND_STATUSES.map(s => <option key={s} value={s}>{DEMAND_LABELS[s]}</option>)}
                            </select>
                          ) : <span className="text-xs text-primary">{DEMAND_LABELS[d.status]}</span>}
                        </td>
                        {canManage && (
                          <td className="whitespace-nowrap space-x-2">
                            {d.customerPhone && <a href={`tel:${d.customerPhone.replace(/[^\d+]/g, '')}`} className="text-xs text-blue-600 dark:text-blue-400 underline">📞 Call</a>}
                            {wa && <a href={wa} target="_blank" rel="noopener noreferrer" onClick={() => d.status === 'WAITING' && setDemand(d, 'NOTIFIED')} className="text-xs text-green-700 dark:text-green-400 underline">💬 WhatsApp</a>}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {canManage && <p className="mt-2 text-xs text-secondary">WhatsApp opens a chat with a ready message and marks that customer Notified.</p>}
            </div>
          )}
        </div>

        <div className={card}>
          <h3 className="font-semibold text-primary mb-2">History</h3>
          <ul className="space-y-1 text-sm">
            {r.history.map(h => (
              <li key={h.id} className="text-primary">
                <span className="text-secondary">{when(h.at, true)}</span> · {h.system ? '🤖 System' : h.by}:{' '}
                {h.fromStatus && h.fromStatus !== h.toStatus ? <>{STATUS_LABELS[h.fromStatus as RequestStatus] || h.fromStatus} → <strong>{STATUS_LABELS[h.toStatus as RequestStatus] || h.toStatus}</strong></> : !h.fromStatus ? <strong>{STATUS_LABELS[h.toStatus as RequestStatus] || h.toStatus}</strong> : null}
                {h.note && <span className="text-secondary">{h.fromStatus && h.fromStatus === h.toStatus ? '' : ' — '}{h.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </ContentLayout>
  )
}
