'use client'

/**
 * MBM-384: organizations — the list, registering a new one, and (phase 5)
 * backing up everything.
 */
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { BackupJobStatus } from '@/components/system/backup-job-status'
import type { MigrationStatus } from '@/lib/migration-status'
import { SearchBox, matches } from '@/components/system/search-box' // MBM-409

export const dynamic = 'force-dynamic'

interface Org {
  id: string; slug: string; name: string; databaseName: string; isActive: boolean; isDefault: boolean
  createdAt: string; userCount: number; licenceCount: number
}

// MBM-387: shows that something is running (registering, backing up)
const Spinner = () => <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent align-[-2px]" aria-hidden />

const input = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-primary'

export default function OrganizationsPage() {
  const [orgs, setOrgs] = useState<Org[] | null>(null)
  const [mode, setMode] = useState('')
  const [migrations, setMigrations] = useState<MigrationStatus | null>(null)
  const [error, setError] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ name: '', slug: '', adminName: '', adminEmail: '', adminUsername: '', adminPassword: '' })
  const [saving, setSaving] = useState(false)
  const [q, setQ] = useState('') // MBM-409
  const [result, setResult] = useState<{ ok: boolean; text: string; steps?: string[] } | null>(null)
  const [everything, setEverything] = useState<{ jobs: { name: string; progressId: string }[]; skipped: string[] } | null>(null)
  // MBM-387: the button shows it's working until every job has finished; Download all once all are done
  const [starting, setStarting] = useState(false)
  const [finished, setFinished] = useState<Record<string, string>>({})
  const [downloading, setDownloading] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const running = starting || (!!everything && everything.jobs.some(j => !finished[j.progressId]))
  const allDone = !!everything && everything.jobs.length > 0 && everything.jobs.every(j => finished[j.progressId] === 'completed')
  useEffect(() => { if (everything) panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [everything])
  // One click, each file saved on its own (the POS app saves them to Downloads without asking)
  const downloadAll = async () => {
    if (!everything) return
    setDownloading(true)
    for (const j of everything.jobs) {
      const a = document.createElement('a')
      a.href = `/api/system/backup?download=${j.progressId}`
      a.download = ''
      document.body.appendChild(a); a.click(); a.remove()
      await new Promise(r => setTimeout(r, 1200)) // one after another, so the browser doesn't drop any
    }
    setDownloading(false)
  }

  // Phase 5: every switched-on organization, one after another, then the system database
  const backUpEverything = async () => {
    if (!confirm('Back up every organization (one file each, one after another) and the system database?')) return
    setStarting(true); setError('')
    try {
      const r = await fetch('/api/system/backup', { method: 'POST' })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) return setError(d.error || `Failed (${r.status})`)
      setFinished({})
      setEverything(d)
    } finally { setStarting(false) }
  }

  const load = () => fetch('/api/system/organizations').then(async r => {
    const d = await r.json()
    if (!r.ok) throw new Error(d.error || 'Could not load')
    setOrgs(d.organizations); setMode(d.mode); setMigrations(d.migrations ?? null)
  }).catch(e => setError(e.message))
  useEffect(() => { load() }, [])

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  const register = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true); setResult(null)
    try {
      const r = await fetch('/api/system/organizations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Registration failed')
      setResult({ ok: true, text: `${form.name} is registered. Its first local admin can sign in now.`, steps: d.steps })
      setForm({ name: '', slug: '', adminName: '', adminEmail: '', adminUsername: '', adminPassword: '' })
      setShowForm(false)
      load()
    } catch (err: any) {
      setResult({ ok: false, text: err.message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-primary">Organizations</h1>
        <div className="flex gap-2">
          <button onClick={backUpEverything} disabled={running} className="px-3 py-2 text-sm rounded border border-gray-300 dark:border-gray-600 text-primary disabled:opacity-70 inline-flex items-center gap-2">{running ? <><Spinner /> Backing up…</> : 'Back up everything'}</button>
          <button onClick={() => setShowForm(s => !s)} className="btn-primary">{showForm ? 'Close' : '+ Register organization'}</button>
        </div>
      </div>

      {everything && (
        <div ref={panel} className="card p-4 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-primary inline-flex items-center gap-2">{running && <Spinner />}Back up everything{running ? ': working, one after another…' : ''}</h2>
            {allDone && (
              <button onClick={downloadAll} disabled={downloading} className="btn-primary text-sm inline-flex items-center gap-2 disabled:opacity-70">
                {downloading ? <><Spinner /> Downloading…</> : `Download all (${everything.jobs.length} files)`}
              </button>
            )}
          </div>
          {everything.jobs.map(j => <BackupJobStatus key={j.progressId} progressId={j.progressId} label={j.name} onFinished={m => setFinished(f => ({ ...f, [j.progressId]: m }))} />)}
          {everything.skipped.length > 0 && <p className="text-sm text-secondary">Switched off, not backed up: {everything.skipped.join(', ')}</p>}
        </div>
      )}

      {migrations && !migrations.upToDate && (
        <div className="p-3 rounded border border-red-300 bg-red-50 dark:bg-red-900/20 text-sm text-red-800 dark:text-red-200 space-y-1">
          <div className="font-semibold">Some databases are missing updates (checked when the server started, {new Date(migrations.checkedAt).toLocaleString()})</div>
          {migrations.error && <div>The check could not run: {migrations.error}</div>}
          {migrations.databases.filter(d => d.missing || d.error).map(d => (
            <div key={d.database}>• {d.database} ({d.name}): {d.error ? d.error : `${d.missing} of ${d.total} updates behind`}</div>
          ))}
          {migrations.catchUp && <div>The server tried to catch up at start: {migrations.catchUp.ok ? 'it ran, but the above is still behind' : 'it failed'}. The server log has the details.</div>}
          <div>Screens using a database that is behind may fail. Deploy the release again, or call for help; there is nothing to run here.</div>
        </div>
      )}
      {mode === 'legacy' && (
        <div className="p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-900/20 text-sm text-primary">
          No organizations yet: MBM runs as one database. Today&apos;s data becomes the default organization (HXI) through the migration; new organizations can be registered after that.
        </div>
      )}
      {mode === 'single' && (
        <div className="p-3 rounded border border-blue-300 bg-blue-50 dark:bg-blue-900/20 text-sm text-primary">
          One organization: anything that doesn&apos;t say which organization it belongs to (tills and agents not yet enrolled, background jobs) goes to it.
          Registering a second organization ends that: from then on, every till, agent and device must be enrolled.
        </div>
      )}
      {error && <div className="text-red-600">{error}</div>}
      {result && (
        <div className={`p-3 rounded text-sm ${result.ok ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-300' : 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'}`}>
          {result.text}
          {result.steps && <ul className="list-disc ml-5 mt-1">{result.steps.map(s => <li key={s}>{s}</li>)}</ul>}
        </div>
      )}

      {showForm && (
        <form onSubmit={register} className="card p-4 space-y-3">
          <h2 className="font-semibold text-primary">Register an organization</h2>
          <p className="text-sm text-secondary">Creates its own database (this takes a few minutes), its umbrella business and its first local admin. Then register its businesses and licence its modules.</p>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm text-secondary">Name<input className={input} value={form.name} onChange={set('name')} required /></label>
            <label className="text-sm text-secondary">Short code (lower case, e.g. acme)<input className={input} value={form.slug} onChange={set('slug')} pattern="[a-z][a-z0-9\-]{1,30}" title="Lower-case letters, digits and -, starting with a letter" required /></label>
            <label className="text-sm text-secondary">First local admin: name<input className={input} value={form.adminName} onChange={set('adminName')} required /></label>
            <label className="text-sm text-secondary">Email<input className={input} type="email" value={form.adminEmail} onChange={set('adminEmail')} required /></label>
            <label className="text-sm text-secondary">Username (optional)<input className={input} value={form.adminUsername} onChange={set('adminUsername')} /></label>
            <label className="text-sm text-secondary">Temporary password (8+ characters; changed at first sign-in)<input className={input} type="password" autoComplete="new-password" value={form.adminPassword} onChange={set('adminPassword')} minLength={8} required /></label>
          </div>
          <button disabled={saving} className="btn-primary inline-flex items-center gap-2 disabled:opacity-80">{saving ? <><Spinner /> Registering… (a few minutes)</> : 'Register'}</button>
          {saving && <p className="text-sm text-secondary">Creating the database and its first admin. Keep this page open until it says it&apos;s done.</p>}
        </form>
      )}

      {!orgs ? <p className="text-secondary">Loading…</p> : orgs.length === 0 ? <p className="text-secondary">No organizations yet.</p> : (<>
        <SearchBox value={q} onChange={setQ} placeholder="Search organizations: name, short code, database" shown={orgs.filter(o => matches(q, o.name, o.slug, o.databaseName, o.isActive ? '' : 'switched off')).length} total={orgs.length} />
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {orgs.filter(o => matches(q, o.name, o.slug, o.databaseName, o.isActive ? '' : 'switched off')).map(o => (
            <Link key={o.id} href={`/system/organizations/${o.id}`} className="card p-4 hover:shadow-md transition-shadow block">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-primary">{o.name}</span>
                {o.isDefault && <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">default</span>}
                {!o.isActive && <span className="text-xs px-2 py-0.5 rounded bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200">switched off</span>}
              </div>
              <p className="text-sm text-secondary mt-1">{o.slug} · {o.databaseName}</p>
              <p className="text-sm text-secondary">{o.userCount} users · {o.licenceCount} licences</p>
            </Link>
          ))}
        </div>
      </>)}
    </div>
  )
}
