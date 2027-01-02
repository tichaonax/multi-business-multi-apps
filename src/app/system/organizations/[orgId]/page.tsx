'use client'

/**
 * MBM-384: one organization — its businesses (register, deactivate,
 * reactivate), local admins, module licences, device enrolment codes and
 * (phase 5) backups and restores.
 */
import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { BackupJobStatus } from '@/components/system/backup-job-status'
import { posAppLink } from '@/components/electron/update-required-gate'
// MBM-387: window.prompt() does nothing in the POS app (Electron); the app's own dialog does
import { usePrompt } from '@/components/ui/confirm-modal'
import { UNSEALED_CONFIRMATION } from '@/lib/backup-seal-phrase' // MBM-388
import { SearchBox, matches } from '@/components/system/search-box' // MBM-409

const input = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-primary'
type Tab = 'businesses' | 'admins' | 'licences' | 'devices' | 'backups'

async function call(url: string, method = 'GET', body?: unknown) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.error || `Failed (${r.status})`)
  return d
}
const when = (s?: string | null) => (s ? new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—')

export default function OrganizationPage() {
  const { orgId } = useParams<{ orgId: string }>()
  const base = `/api/system/organizations/${orgId}`
  const [org, setOrg] = useState<any>(null)
  const [tab, setTab] = useState<Tab>('businesses')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const report = (ok: boolean, text: string) => setMsg({ ok, text })

  const loadOrg = useCallback(() => call(base).then(d => setOrg(d.organization)).catch(e => report(false, e.message)), [base])
  useEffect(() => { loadOrg() }, [loadOrg])

  const toggleOrg = async () => {
    if (!org) return
    if (!confirm(org.isActive ? `Switch ${org.name} off? Its users can't sign in until it is switched on again.` : `Switch ${org.name} on?`)) return
    try { await call(base, 'PATCH', { isActive: !org.isActive }); report(true, `${org.name} switched ${org.isActive ? 'off' : 'on'}`); loadOrg() } catch (e: any) { report(false, e.message) }
  }

  if (!org) return <p className="text-secondary">{msg?.text || 'Loading…'}</p>
  return (
    <div className="space-y-5">
      <Link href="/system" className="text-sm text-blue-600">← Organizations</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold text-primary">{org.name}</h1>
        <span className="text-sm text-secondary">{org.slug} · {org.databaseName}</span>
        {org.isDefault && <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">default</span>}
        {!org.isDefault && (
          <button onClick={toggleOrg} className="ml-auto px-3 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-600 text-primary">
            {org.isActive ? 'Switch organization off' : 'Switch organization on'}
          </button>
        )}
      </div>
      {!org.isActive && <div className="p-3 rounded bg-gray-100 dark:bg-gray-800 text-sm text-primary">Switched off: nobody in it can sign in. Switch it on to manage its businesses and admins.</div>}
      {msg && <div className={`p-3 rounded text-sm ${msg.ok ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-300' : 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'}`}>{msg.text}</div>}

      <div className="flex gap-2 border-b border-gray-200 dark:border-gray-700">
        {(['businesses', 'admins', 'licences', 'devices', 'backups'] as Tab[]).map(t => (
          <button key={t} onClick={() => { setTab(t); setMsg(null) }} className={`px-3 py-2 text-sm -mb-px border-b-2 ${tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-secondary'}`}>
            {{ businesses: 'Businesses', admins: 'Local admins', licences: 'Licences', devices: 'Devices', backups: 'Backups' }[t]}
          </button>
        ))}
      </div>
      {tab === 'businesses' && org.isActive && <Businesses base={base} report={report} />}
      {tab === 'admins' && org.isActive && <Admins base={base} report={report} />}
      {tab === 'licences' && <Licences base={base} report={report} />}
      {tab === 'devices' && <Devices base={base} report={report} active={org.isActive} />}
      {tab === 'backups' && <Backups base={base} report={report} org={org} />}
    </div>
  )
}

type Report = (ok: boolean, text: string) => void

function Businesses({ base, report }: { base: string; report: Report }) {
  const [data, setData] = useState<{ businesses: any[]; allowedTypes: string[] } | null>(null)
  const [form, setForm] = useState({ name: '', type: '', address: '', phone: '', displayColor: '' })
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('') // MBM-409
  const load = useCallback(() => call(`${base}/businesses`).then(setData).catch(e => report(false, e.message)), [base, report])
  useEffect(() => { load() }, [load])

  const register = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try { const d = await call(`${base}/businesses`, 'POST', form); report(true, `${d.business.name} registered`); setForm({ name: '', type: '', address: '', phone: '', displayColor: '' }); load() }
    catch (err: any) { report(false, err.message) } finally { setBusy(false) }
  }
  const toggle = async (b: any) => {
    if (!confirm(b.isActive ? `Deactivate ${b.name}? Its memberships are switched off; its data is kept.` : `Reactivate ${b.name}?`)) return
    try { const d = await call(`${base}/businesses/${b.id}`, 'PATCH', { isActive: !b.isActive }); report(true, d.note || `${b.name} ${b.isActive ? 'deactivated' : 'reactivated'}`); load() }
    catch (err: any) { report(false, err.message) }
  }

  if (!data) return <p className="text-secondary">Loading…</p>
  const shown = data.businesses.filter(b => matches(q, b.isUmbrellaBusiness ? 'All umbrella' : b.name, b.type, b.shortName, b.isActive ? 'active' : 'inactive'))
  return (
    <div className="space-y-4">
      <form onSubmit={register} className="card p-4 grid sm:grid-cols-3 gap-3 items-end">
        <label className="text-sm text-secondary">Business name<input className={input} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label className="text-sm text-secondary">Type
          <select className={input} value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} required>
            <option value="">{data.allowedTypes.length ? 'Choose…' : 'No business type licensed'}</option>
            {data.allowedTypes.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="text-sm text-secondary">Colour<input className={input} type="color" value={form.displayColor || '#2563eb'} onChange={e => setForm({ ...form, displayColor: e.target.value })} /></label>
        <label className="text-sm text-secondary">Address<input className={input} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></label>
        <label className="text-sm text-secondary">Phone<input className={input} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
        <button disabled={busy || !data.allowedTypes.length} className="btn-primary">{busy ? 'Registering…' : 'Register business'}</button>
      </form>
      <SearchBox value={q} onChange={setQ} placeholder="Search businesses: name, type, short name, active" shown={shown.length} total={data.businesses.length} />
      <table className="w-full text-sm">
        <thead><tr className="text-left text-secondary"><th className="py-2">Business</th><th>Type</th><th>Short name</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {shown.map(b => (
            <tr key={b.id} className="border-t border-gray-200 dark:border-gray-700">
              <td className="py-2 text-primary">{b.isUmbrellaBusiness ? 'All (umbrella)' : b.name}</td>
              <td className="text-secondary">{b.type}</td>
              <td className="text-secondary">{b.shortName}</td>
              <td>{b.isActive ? <span className="text-green-700 dark:text-green-400">Active</span> : <span className="text-secondary">Inactive</span>}</td>
              <td className="text-right">{!b.isUmbrellaBusiness && (
                <button onClick={() => toggle(b)} className={`px-3 py-1 rounded text-sm ${b.isActive ? 'border border-red-300 text-red-600' : 'bg-green-600 text-white'}`}>{b.isActive ? 'Deactivate' : 'Reactivate'}</button>
              )}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {q.trim() && !shown.length && <p className="text-sm text-secondary">No business matches “{q}”.</p>}
    </div>
  )
}

function Admins({ base, report }: { base: string; report: Report }) {
  const [admins, setAdmins] = useState<any[] | null>(null)
  const [form, setForm] = useState({ name: '', email: '', username: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('') // MBM-409
  const ask = usePrompt()
  const load = useCallback(() => call(`${base}/admins`).then(d => setAdmins(d.admins)).catch(e => report(false, e.message)), [base, report])
  useEffect(() => { load() }, [load])

  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true)
    try { await call(`${base}/admins`, 'POST', form); report(true, `${form.name} added as a local admin (changes the password at first sign-in)`); setForm({ name: '', email: '', username: '', password: '' }); load() }
    catch (err: any) { report(false, err.message) } finally { setBusy(false) }
  }
  const reset = async (a: any) => {
    const password = await ask({ title: 'Reset password', description: `New temporary password for ${a.name} (8+ characters; changed at next sign-in):`, confirmText: 'Reset password', validator: v => v.length >= 8 ? null : 'At least 8 characters' })
    if (!password) return
    try { await call(`${base}/admins/${a.id}`, 'PATCH', { password }); report(true, `${a.name}'s password reset`); load() } catch (err: any) { report(false, err.message) }
  }

  if (!admins) return <p className="text-secondary">Loading…</p>
  const status = (a: any) => !a.isActive ? 'Inactive' : a.isSuspended ? 'Suspended' : a.passwordResetRequired ? 'Must change password' : 'Active'
  const shown = admins.filter(a => matches(q, a.name, a.email, a.username, status(a)))
  return (
    <div className="space-y-4">
      <form onSubmit={create} className="card p-4 grid sm:grid-cols-4 gap-3 items-end">
        <label className="text-sm text-secondary">Name<input className={input} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
        <label className="text-sm text-secondary">Email<input className={input} type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
        <label className="text-sm text-secondary">Username (optional)<input className={input} value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} /></label>
        <label className="text-sm text-secondary">Temporary password<input className={input} type="password" autoComplete="new-password" minLength={8} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
        <button disabled={busy} className="btn-primary sm:col-span-4 justify-self-start">{busy ? 'Adding…' : 'Add local admin'}</button>
      </form>
      <SearchBox value={q} onChange={setQ} placeholder="Search admins: name, email, username, status" shown={shown.length} total={admins.length} />
      <table className="w-full text-sm">
        <thead><tr className="text-left text-secondary"><th className="py-2">Name</th><th>Email</th><th>Username</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {shown.map(a => (
            <tr key={a.id} className="border-t border-gray-200 dark:border-gray-700">
              <td className="py-2 text-primary">{a.name}</td>
              <td className="text-secondary">{a.email}</td>
              <td className="text-secondary">{a.username || '—'}</td>
              <td className="text-secondary">{status(a)}</td>
              <td className="text-right"><button onClick={() => reset(a)} className="px-3 py-1 rounded text-sm border border-gray-300 dark:border-gray-600 text-primary">Reset password</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {q.trim() && !shown.length && <p className="text-sm text-secondary">No admin matches “{q}”.</p>}
    </div>
  )
}

function Licences({ base, report }: { base: string; report: Report }) {
  const [data, setData] = useState<{ modules: any[]; graceDays: number } | null>(null)
  const [q, setQ] = useState('') // MBM-409
  const ask = usePrompt()
  const load = useCallback(() => call(`${base}/licences`).then(setData).catch(e => report(false, e.message)), [base, report])
  useEffect(() => { load() }, [load])

  const change = async (m: any, status: string) => {
    let expiresAt: string | null = m.licence?.expiresAt ?? null
    if (status === 'TRIAL') {
      const days = await ask({ title: `Trial of ${m.name}`, description: 'How many days?', defaultValue: '30', inputType: 'number', validator: v => Number(v) > 0 ? null : 'Enter a number of days' })
      if (!days) return
      expiresAt = new Date(Date.now() + Number(days) * 86_400_000).toISOString()
    } else if (status === 'ACTIVE') {
      const until = await ask({ title: m.name, description: 'Licensed until (YYYY-MM-DD), or leave empty for no end date', placeholder: 'YYYY-MM-DD', validator: v => !v || /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'Use YYYY-MM-DD, or leave empty' })
      if (until === null) return
      expiresAt = until ? new Date(`${until}T23:59:59`).toISOString() : null
    } else if (!confirm(status === 'NONE' ? `Remove ${m.name}? It switches off at once (data kept).` : `Suspend ${m.name}? It keeps working for ${data?.graceDays} days with a warning, then switches off (data kept).`)) return
    try { await call(`${base}/licences`, 'PUT', { moduleKey: m.key, status, expiresAt }); report(true, `${m.name}: ${status === 'NONE' ? 'removed' : status.toLowerCase()}`); load() }
    catch (err: any) { report(false, err.message) }
  }

  if (!data) return <p className="text-secondary">Loading…</p>
  const badge = (m: any) => m.state === 'ON' ? <span className="text-green-700 dark:text-green-400">On{m.licence?.status === 'TRIAL' ? ' (trial)' : ''}</span>
    : m.state === 'GRACE' ? <span className="text-amber-600">Grace until {when(m.graceEndsAt)}</span> : <span className="text-secondary">Off</span>
  const stateWord = (m: any) => m.state === 'ON' ? (m.licence?.status === 'TRIAL' ? 'on trial' : 'on') : m.state === 'GRACE' ? 'grace suspended' : 'off'
  const shown = data.modules.filter(m => matches(q, m.name, m.key, m.description, m.category === 'businessType' ? 'business type' : '', (m.businessTypes || []).join(' '), stateWord(m)))
  return (
    <div className="space-y-4">
    <SearchBox value={q} onChange={setQ} placeholder="Search licences: module, business type, on, off, trial" shown={shown.length} total={data.modules.length} />
    <table className="w-full text-sm">
      <thead><tr className="text-left text-secondary"><th className="py-2">Module</th><th>State</th><th>Until</th><th></th></tr></thead>
      <tbody>
        {shown.map(m => (
          <tr key={m.key} className="border-t border-gray-200 dark:border-gray-700 align-top">
            <td className="py-2">
              <div className="text-primary">{m.name}{m.category === 'businessType' && <span className="text-xs text-secondary"> · business type</span>}</div>
              <div className="text-xs text-secondary">{m.description}{m.requires.length ? ` · needs ${m.requires.join(', ')}` : ''}</div>
            </td>
            <td>{badge(m)}</td>
            <td className="text-secondary">{m.licence ? (m.licence.expiresAt ? when(m.licence.expiresAt) : 'no end date') : '—'}</td>
            <td className="text-right whitespace-nowrap space-x-1">
              <button onClick={() => change(m, 'ACTIVE')} className="px-2 py-1 rounded text-xs bg-green-600 text-white">{m.licence ? 'Renew' : 'Licence'}</button>
              {!m.licence && <button onClick={() => change(m, 'TRIAL')} className="px-2 py-1 rounded text-xs border border-gray-300 dark:border-gray-600 text-primary">Trial</button>}
              {m.licence && m.licence.status !== 'SUSPENDED' && <button onClick={() => change(m, 'SUSPENDED')} className="px-2 py-1 rounded text-xs border border-amber-400 text-amber-700">Suspend</button>}
              {m.licence && <button onClick={() => change(m, 'NONE')} className="px-2 py-1 rounded text-xs border border-red-300 text-red-600">Remove</button>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    {q.trim() && !shown.length && <p className="text-sm text-secondary">No module matches “{q}”.</p>}
    </div>
  )
}

function Devices({ base, report, active }: { base: string; report: Report; active: boolean }) {
  const [data, setData] = useState<{ deviceTypes: string[]; codes: any[]; devices: any[] } | null>(null)
  const [deviceType, setDeviceType] = useState('POS_TILL')
  const [newCode, setNewCode] = useState<any>(null)
  const [q, setQ] = useState('') // MBM-409
  const load = useCallback(() => call(`${base}/enrolment-codes`).then(setData).catch(e => report(false, e.message)), [base, report])
  useEffect(() => { load() }, [load])

  const create = async () => {
    try { setNewCode(await call(`${base}/enrolment-codes`, 'POST', { deviceType, hours: 24 })); load() } catch (err: any) { report(false, err.message) }
  }
  // Phase 6: its key stops working within a minute; the device has to enrol again
  const revoke = async (d: any) => {
    if (!confirm(`Revoke ${d.name}? It stops working within a minute and has to be enrolled again with a new code.`)) return
    try { await call(`${base}/devices/${d.id}`, 'PATCH', { revoked: true }); report(true, `${d.name} revoked`); load() } catch (err: any) { report(false, err.message) }
  }
  if (!data) return <p className="text-secondary">Loading…</p>
  const codes = data.codes.filter(c => matches(q, c.codePrefix, c.deviceType, c.createdBy, c.usedAt ? 'used' : 'unused'))
  const devices = data.devices.filter(d => matches(q, d.name, d.deviceType, d.revokedAt ? 'revoked' : 'active'))
  return (
    <div className="space-y-4">
      <p className="text-sm text-secondary">A POS till enrols into this organization once with a one-time code: on the till, create the code here and click &quot;Open in the POS app on this PC&quot; (or type it in POS app → servers → edit → enrolment code). Needed once there are two or more organizations: the till then signs in, scans cards and shows the customer display for this organization. R710 and workstation agents need no code — their pairing already belongs to this organization.</p>
      {active && (
        <div className="card p-4 flex flex-wrap items-end gap-3">
          <label className="text-sm text-secondary">Device type
            <select className={input} value={deviceType} onChange={e => setDeviceType(e.target.value)}>{data.deviceTypes.map(t => <option key={t}>{t}</option>)}</select>
          </label>
          <button onClick={create} className="btn-primary">Create enrolment code (24 h)</button>
          {newCode && <div className="text-sm text-primary">Code: <span className="font-mono text-lg font-semibold">{newCode.code}</span> — shown once, valid until {when(newCode.expiresAt)}</div>}
          {/* MBM-385: on the till itself, opens the POS app with this server and the code filled in */}
          {newCode && <a href={posAppLink(newCode.code)} className="btn-secondary text-sm" title="Use this on the till: the POS app opens with this server and the code filled in">Open in the POS app on this PC</a>}
        </div>
      )}
      <SearchBox value={q} onChange={setQ} placeholder="Search codes and devices: name, type, status" shown={codes.length + devices.length} total={data.codes.length + data.devices.length} />
      <h3 className="font-semibold text-primary">Enrolment codes</h3>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-secondary"><th className="py-2">Code</th><th>Device type</th><th>Created</th><th>Valid until</th><th>Used</th></tr></thead>
        <tbody>{codes.map(c => (
          <tr key={c.id} className="border-t border-gray-200 dark:border-gray-700">
            <td className="py-2 font-mono text-primary">{c.codePrefix}-…</td><td className="text-secondary">{c.deviceType}</td>
            <td className="text-secondary">{when(c.createdAt)} · {c.createdBy}</td><td className="text-secondary">{when(c.expiresAt)}</td><td className="text-secondary">{when(c.usedAt)}</td>
          </tr>))}</tbody>
      </table>
      <h3 className="font-semibold text-primary">Enrolled devices</h3>
      {devices.length === 0 ? <p className="text-sm text-secondary">{q.trim() && data.devices.length ? `No device matches “${q}”.` : 'None yet.'}</p> : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-secondary"><th className="py-2">Name</th><th>Type</th><th>Enrolled</th><th>Last seen</th><th>Status</th><th></th></tr></thead>
          <tbody>{devices.map(d => (
            <tr key={d.id} className="border-t border-gray-200 dark:border-gray-700">
              <td className="py-2 text-primary">{d.name}</td><td className="text-secondary">{d.deviceType}</td><td className="text-secondary">{when(d.enrolledAt)}</td>
              <td className="text-secondary">{when(d.lastSeenAt)}</td><td className="text-secondary">{d.revokedAt ? `Revoked ${when(d.revokedAt)}` : 'Active'}</td>
              <td>{!d.revokedAt && <button onClick={() => revoke(d)} className="text-sm text-red-600 underline">Revoke</button>}</td>
            </tr>))}</tbody>
        </table>
      )}
    </div>
  )
}

function Backups({ base, report, org }: { base: string; report: Report; org: any }) {
  const [backups, setBackups] = useState<string[]>([])
  const [restoreJob, setRestoreJob] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const ask = usePrompt()

  const backUp = async () => {
    try { const d = await call(`${base}/backup`, 'POST'); setBackups(b => [d.progressId, ...b]) } catch (e: any) { report(false, e.message) }
  }
  const restore = async () => {
    if (!file) return
    setBusy(true)
    const answers: Record<string, string> = {}
    const send = () => fetch(`${base}/restore`, {
      method: 'POST', body: file,
      headers: {
        'x-restore-compressed': String(file.name.endsWith('.gz')),
        'x-confirm-organization': typed,
        ...answers,
      },
    })
    try {
      let r = await send()
      let d = await r.json().catch(() => ({}))
      // MBM-388: an unsealed backup (default organization only) first, then an incremental one
      for (let round = 0; round < 2 && r.status === 409; round++) {
        if (d.requiresUnsealedConfirmation) {
          const t = await ask({ title: 'Unsealed backup', description: `${d.error} Type "${UNSEALED_CONFIRMATION}" to restore it.`, placeholder: UNSEALED_CONFIRMATION, confirmText: 'Restore', validator: v => v.trim().toLowerCase() === UNSEALED_CONFIRMATION ? null : `Type "${UNSEALED_CONFIRMATION}"` })
          if (t === null) return
          answers['x-restore-unsealed-confirm'] = t
        } else if (d.requiresBaseConfirmation) {
          if (!confirm(`This backup only holds images added since ${new Date(d.incremental.since).toLocaleString()}. Restore it only on top of its full backup. Continue?`)) return
          answers['x-restore-confirm-base'] = 'true'
        } else break
        r = await send()
        d = await r.json().catch(() => ({}))
      }
      if (!r.ok) throw new Error(d.error || `Failed (${r.status})`)
      setRestoreJob(d.progressId)
      setFile(null); setTyped('')
    } catch (e: any) { report(false, e.message) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-5">
      <div className="card p-4 space-y-3">
        <h3 className="font-semibold text-primary">Back up</h3>
        <p className="text-sm text-secondary">A full backup of {org.name}'s database (every business, user, setting and image). The file records the organization, so it can only be restored into {org.name}.</p>
        {org.isActive ? <button onClick={backUp} className="btn-primary">Back up {org.name} now</button>
          : <p className="text-sm text-secondary">Switch the organization on to back it up.</p>}
        {backups.map(id => <BackupJobStatus key={id} progressId={id} label="Backup" />)}
      </div>
      <div className="card p-4 space-y-3">
        <h3 className="font-semibold text-primary">Restore</h3>
        <p className="text-sm text-secondary">Adds and updates records from a backup of {org.name}; nothing is deleted. A backup from another organization is refused. Everything is recorded in the audit trail.</p>
        {org.isActive ? (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm text-secondary">Backup file
              <input type="file" accept=".gz,.json" onChange={e => setFile(e.target.files?.[0] ?? null)} className="block text-primary" />
            </label>
            <label className="text-sm text-secondary">Type <span className="font-mono">{org.slug}</span> to confirm
              <input className={input} value={typed} onChange={e => setTyped(e.target.value)} />
            </label>
            <button onClick={restore} disabled={!file || typed.trim().toLowerCase() !== org.slug || busy} className="btn-primary disabled:opacity-50">
              {busy ? 'Uploading…' : `Restore into ${org.name}`}
            </button>
          </div>
        ) : <p className="text-sm text-secondary">Switch the organization on to restore into it.</p>}
        {restoreJob && <BackupJobStatus progressId={restoreJob} label="Restore" kind="restore" />}
      </div>
    </div>
  )
}
