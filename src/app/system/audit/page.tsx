'use client'

/**
 * MBM-384: the system audit trail — read only (the database refuses changes).
 */
import { Fragment, useEffect, useState } from 'react'

const ACTIONS = ['ORGANIZATION_CREATE', 'ORGANIZATION_UPDATE', 'BUSINESS_CREATE', 'BUSINESS_DEACTIVATE', 'BUSINESS_REACTIVATE', 'LICENSE_CHANGE',
  'LOCAL_ADMIN_CREATE', 'LOCAL_ADMIN_PASSWORD_RESET', 'SYSTEM_ADMIN_CREATE', 'SYSTEM_ADMIN_PASSWORD_RESET', 'ENROLMENT_CODE_CREATE', 'DEVICE_ENROL', 'DEVICE_REVOKE', 'BACKUP', 'RESTORE', 'MIGRATION']
const sel = 'px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-primary text-sm'

export default function AuditPage() {
  const [orgs, setOrgs] = useState<{ id: string; name: string }[]>([])
  const [filter, setFilter] = useState({ organizationId: '', action: '', outcome: '' })
  const [entries, setEntries] = useState<any[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => { fetch('/api/system/organizations').then(r => r.json()).then(d => setOrgs(d.organizations || [])).catch(() => {}) }, [])
  const load = (before?: string) => {
    const q = new URLSearchParams(Object.entries({ ...filter, ...(before ? { before } : {}) }).filter(([, v]) => v) as [string, string][])
    fetch(`/api/system/audit?${q}`).then(async r => {
      const d = await r.json()
      if (!r.ok) throw new Error(d.error)
      setEntries(prev => (before ? [...prev, ...d.entries] : d.entries)); setMore(d.more)
    }).catch(e => setError(e.message))
  }
  useEffect(() => { load() }, [filter]) // eslint-disable-line react-hooks/exhaustive-deps
  const orgName = (id: string | null) => (id ? orgs.find(o => o.id === id)?.name ?? id.slice(0, 8) : '—')

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-primary">Audit trail</h1>
      <p className="text-sm text-secondary">Every organization, business, licence, admin, device, backup and restore change. Entries can never be edited or removed.</p>
      <div className="flex flex-wrap gap-2">
        <select className={sel} value={filter.organizationId} onChange={e => setFilter({ ...filter, organizationId: e.target.value })}>
          <option value="">All organizations</option>{orgs.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select className={sel} value={filter.action} onChange={e => setFilter({ ...filter, action: e.target.value })}>
          <option value="">All actions</option>{ACTIONS.map(a => <option key={a}>{a}</option>)}
        </select>
        <select className={sel} value={filter.outcome} onChange={e => setFilter({ ...filter, outcome: e.target.value })}>
          <option value="">Success and failure</option><option>SUCCESS</option><option>FAILURE</option>
        </select>
      </div>
      {error && <p className="text-red-600">{error}</p>}
      <table className="w-full text-sm">
        <thead><tr className="text-left text-secondary"><th className="py-2">When</th><th>Who</th><th>Organization</th><th>Action</th><th>Outcome</th></tr></thead>
        <tbody>
          {entries.map(e => (
            <Fragment key={e.id}>
              <tr onClick={() => setOpen(open === e.id ? null : e.id)} className="border-t border-gray-200 dark:border-gray-700 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800">
                <td className="py-2 text-secondary whitespace-nowrap">{new Date(e.occurredAt).toLocaleString('en-GB')}</td>
                <td className="text-primary">{e.actorEmail || e.actorType}</td>
                <td className="text-secondary">{orgName(e.organizationId)}</td>
                <td className="text-primary">{e.action}</td>
                <td className={e.outcome === 'SUCCESS' ? 'text-green-700 dark:text-green-400' : 'text-red-600'}>{e.outcome}</td>
              </tr>
              {open === e.id && (
                <tr><td colSpan={5} className="pb-3"><pre className="text-xs whitespace-pre-wrap bg-gray-50 dark:bg-gray-800 p-2 rounded text-primary">{JSON.stringify({ target: [e.targetType, e.targetId].filter(Boolean).join(' '), ...e.details }, null, 2)}</pre></td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {entries.length === 0 && <p className="text-secondary">No entries.</p>}
      {more && <button onClick={() => load(entries[entries.length - 1].occurredAt)} className="px-3 py-2 rounded border border-gray-300 dark:border-gray-600 text-primary text-sm">Older…</button>}
    </div>
  )
}
