'use client'

// MBM-405: customer requests report (Manage Customer Requests): this business or all of the organization's
// businesses, with filters, the customers on each request, and PDF / CSV export.
import { Fragment, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'
import {
  REQUEST_STATUSES, STATUS_LABELS, STATUS_STYLE, EXPECTED_OPTIONS, DEMAND_LABELS, expectedLabelOf,
  type RequestStatus, type DemandStatus,
} from '@/lib/customer-requests-shared'

interface Contact { name: string | null; phone: string | null; customerNumber: string | null; quantity: number; expectedLabel: string | null; status: DemandStatus; timesAsked: number }
interface Row {
  id: string; businessName: string; description: string; details: string | null; status: RequestStatus
  customers: number; totalQuantity: number; timesAsked: number; firstRequested: string | null; lastRequested: string | null
  contacts: Contact[]
}

const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const isoDay = (d: string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '')

export default function CustomerRequestsReportPage() {
  const { currentBusiness } = useBusinessPermissionsContext()
  const businessId = currentBusiness?.businessId
  const [scope, setScope] = useState<'this' | 'all'>('this')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [status, setStatus] = useState('all')
  const [expected, setExpected] = useState('')
  const [requestedBy, setRequestedBy] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [users, setUsers] = useState<{ id: string; name: string }[]>([])
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    if (!businessId) return
    setLoading(true); setError('')
    const q = new URLSearchParams({ businessId: scope === 'all' ? 'all' : businessId, status })
    if (from) q.set('from', from)
    if (to) q.set('to', to)
    if (expected) q.set('expected', expected)
    if (requestedBy) q.set('requestedBy', requestedBy)
    try {
      const r = await fetch(`/api/customer-requests/report?${q}`)
      const j = await r.json()
      if (!r.ok) { setError(j.error || 'Could not load the report'); setRows([]); return }
      setRows(j.data); setUsers(j.users || [])
    } catch { setError('Could not load the report') } finally { setLoading(false) }
  }, [businessId, scope, from, to, status, expected, requestedBy])
  useEffect(() => { load() }, [load])

  const title = `Customer Requests — ${scope === 'all' ? 'all businesses' : currentBusiness?.businessName ?? ''}`
  const filterText = [from || to ? `${from || '…'} to ${to || '…'}` : 'all dates', status === 'all' ? 'all statuses' : status === 'active' ? 'still open' : STATUS_LABELS[status as RequestStatus],
    expected ? `would buy: ${expectedLabelOf(expected)}` : '', requestedBy ? `entered by ${users.find(u => u.id === requestedBy)?.name}` : ''].filter(Boolean).join(' · ')
  const contactsText = (r: Row) => r.contacts.map(c => [c.name || 'no name', c.phone, `x${c.quantity}`, DEMAND_LABELS[c.status]].filter(Boolean).join(' ')).join('; ')

  function exportCsv() {
    const esc = (v: any) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const head = ['Business', 'Item', 'Details', 'Customers', 'Total quantity', 'Times asked', 'First requested', 'Last requested', 'Status', 'Customers (name, phone, quantity, status)']
    const lines = rows.map(r => [r.businessName, r.description, r.details, r.customers, r.totalQuantity, r.timesAsked, isoDay(r.firstRequested), isoDay(r.lastRequested), STATUS_LABELS[r.status], contactsText(r)].map(esc).join(','))
    const blob = new Blob(['﻿' + [head.join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `customer-requests-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  async function exportPdf() {
    const { jsPDF } = await import('jspdf')
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 10
    const cols = [
      { h: 'Business', w: 34 }, { h: 'Item', w: 62 }, { h: 'Cust.', w: 13, right: true }, { h: 'Qty', w: 12, right: true },
      { h: 'First', w: 22 }, { h: 'Last', w: 22 }, { h: 'Status', w: 26 }, { h: 'Customers', w: W - 2 * M - 191 },
    ]
    let y = M
    const header = () => {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8)
      let x = M
      for (const c of cols) { doc.text(c.h, c.right ? x + c.w - 4 : x, y, c.right ? { align: 'right' } : undefined); x += c.w }
      doc.line(M, y + 1.5, W - M, y + 1.5); y += 5
      doc.setFont('helvetica', 'normal')
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(title, M, y); y += 5
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.text(`${filterText} · printed ${new Date().toLocaleString('en-GB')}`, M, y); y += 7
    header()
    for (const r of rows) {
      const cells = [r.businessName, r.description + (r.details ? ` (${r.details})` : ''), String(r.customers), String(r.totalQuantity),
        day(r.firstRequested), day(r.lastRequested), STATUS_LABELS[r.status], contactsText(r)]
      const wrapped = cells.map((t, i) => doc.splitTextToSize(t, cols[i].w - 2) as string[])
      const lineCount = Math.max(...wrapped.map(w => w.length))
      const bottom = y + (lineCount - 1) * 3.6 + 1.6 // just under the row's last line of text
      if (bottom > H - M) { doc.addPage(); y = M; header() }
      let x = M
      wrapped.forEach((lines, i) => { doc.text(lines, cols[i].right ? x + cols[i].w - 4 : x, y, cols[i].right ? { align: 'right' } : undefined); x += cols[i].w })
      const rowBottom = y + (lineCount - 1) * 3.6 + 1.6
      doc.setDrawColor(220); doc.line(M, rowBottom, W - M, rowBottom); doc.setDrawColor(0)
      y = rowBottom + 4
    }
    if (!rows.length) doc.text('No requests match these filters.', M, y)
    doc.save(`customer-requests-${new Date().toISOString().slice(0, 10)}.pdf`)
  }

  const field = 'px-2 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-sm text-primary'
  const lab = 'text-xs text-secondary block'

  return (
    <ContentLayout title="📊 Customer Requests Report" subtitle="What customers asked for that we don't stock, with who is waiting">
      <div className="space-y-4">
        <Link href="/customer-requests" className="text-sm text-blue-600 dark:text-blue-400 hover:underline">← Customer requests</Link>

        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3">
          <label className={lab}>Businesses
            <select value={scope} onChange={e => setScope(e.target.value as any)} className={`${field} block mt-1`}>
              <option value="this">{currentBusiness?.businessName ?? 'This business'}</option>
              <option value="all">All businesses</option>
            </select>
          </label>
          <label className={lab}>Asked from<input type="date" value={from} onChange={e => setFrom(e.target.value)} className={`${field} block mt-1`} /></label>
          <label className={lab}>to<input type="date" value={to} onChange={e => setTo(e.target.value)} className={`${field} block mt-1`} /></label>
          <label className={lab}>Status
            <select value={status} onChange={e => setStatus(e.target.value)} className={`${field} block mt-1`}>
              <option value="all">All</option><option value="active">Still open</option>
              {REQUEST_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </select>
          </label>
          <label className={lab}>Would buy
            <select value={expected} onChange={e => setExpected(e.target.value)} className={`${field} block mt-1`}>
              <option value="">Any time</option>
              {EXPECTED_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className={lab}>Entered by
            <select value={requestedBy} onChange={e => setRequestedBy(e.target.value)} className={`${field} block mt-1`}>
              <option value="">Anyone</option>
              {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
          <div className="ml-auto flex gap-2">
            <button onClick={exportPdf} disabled={loading} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary disabled:opacity-50">⬇ PDF</button>
            <button onClick={exportCsv} disabled={loading} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-sm text-primary disabled:opacity-50">⬇ CSV</button>
          </div>
        </div>

        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 dark:bg-gray-900 text-xs uppercase text-secondary"><tr>
              {scope === 'all' && <th className="px-3 py-2 text-left">Business</th>}
              <th className="px-3 py-2 text-left">Item</th><th className="px-3 py-2 text-right">Customers</th><th className="px-3 py-2 text-right">Quantity</th>
              <th className="px-3 py-2 text-left">First asked</th><th className="px-3 py-2 text-left">Last asked</th><th className="px-3 py-2 text-left">Status</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {loading ? <tr><td colSpan={7} className="px-3 py-6 text-center text-secondary">Loading…</td></tr>
                : rows.length === 0 ? <tr><td colSpan={7} className="px-3 py-6 text-center text-secondary">No requests match these filters.</td></tr>
                : rows.map(r => (
                  <Fragment key={r.id}>
                    <tr className="hover:bg-gray-50 dark:hover:bg-gray-700/50 cursor-pointer" onClick={() => setOpen(o => ({ ...o, [r.id]: !o[r.id] }))}>
                      {scope === 'all' && <td className="px-3 py-2 text-primary">{r.businessName}</td>}
                      <td className="px-3 py-2"><span className="text-secondary mr-1">{open[r.id] ? '▼' : '▶'}</span><span className="font-medium text-primary">{r.description}</span>{r.details && <span className="text-secondary"> · {r.details}</span>}</td>
                      <td className="px-3 py-2 text-right font-semibold text-primary">{r.customers}</td>
                      <td className="px-3 py-2 text-right text-primary">{r.totalQuantity}</td>
                      <td className="px-3 py-2 text-primary">{day(r.firstRequested)}</td>
                      <td className="px-3 py-2 text-primary">{day(r.lastRequested)}</td>
                      <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLE[r.status]}`}>{STATUS_LABELS[r.status]}</span></td>
                    </tr>
                    {open[r.id] && (
                      <tr><td colSpan={7} className="px-8 py-2 bg-gray-50 dark:bg-gray-900">
                        <table className="text-xs"><tbody>
                          {r.contacts.map((c, i) => (
                            <tr key={i}><td className="pr-4 text-primary">{c.name || 'No name given'}{c.customerNumber && <span className="text-secondary"> · {c.customerNumber}</span>}</td>
                              <td className="pr-4 text-primary">{c.phone || '—'}</td><td className="pr-4 text-primary">×{c.quantity}</td>
                              <td className="pr-4 text-secondary">{c.expectedLabel ? expectedLabelOf(c.expectedLabel) : ''}</td><td className="text-secondary">{DEMAND_LABELS[c.status]}{c.timesAsked > 1 ? ` · asked ${c.timesAsked}×` : ''}</td></tr>
                          ))}
                        </tbody></table>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </ContentLayout>
  )
}
