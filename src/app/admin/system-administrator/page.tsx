'use client'

/**
 * MBM-389: create the first system administrator (registers organizations, licences,
 * backups — at /system). Shown to an admin of the default organization while there
 * is none; nothing has to be run on the server.
 */
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { signOut } from 'next-auth/react'
import { ContentLayout } from '@/components/layout/content-layout'

const input = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-primary'

export default function SystemAdministratorSetupPage() {
  const [needed, setNeeded] = useState<boolean | null>(null)
  const [form, setForm] = useState({ email: '', name: '', password: '', again: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

  useEffect(() => {
    fetch('/api/admin/system-administrator').then(r => r.json()).then(d => setNeeded(!!d.needed)).catch(() => setNeeded(false))
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (form.password.length < 12) return setError('The password must have at least 12 characters')
    if (form.password !== form.again) return setError('The two passwords are not the same')
    setBusy(true)
    try {
      const r = await fetch('/api/admin/system-administrator', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email, name: form.name, password: form.password }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error || `Failed (${r.status})`)
      setDone(d.email)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ContentLayout title="🛡️ System administrator" subtitle="Registers organizations, manages their licences and backups (at /system)">
      <div className="card max-w-lg p-6 space-y-4">
        {needed === null && <p className="text-secondary">Checking…</p>}
        {done && (
          <>
            <p className="text-green-700 dark:text-green-400 font-medium">✓ System administrator {done} created.</p>
            <p className="text-sm text-secondary">Sign out, then sign in with {done} and its password: you land on /system. Your own account stays as it is.</p>
            <button onClick={() => signOut({ callbackUrl: '/auth/signin' })} className="btn-primary">Sign out now</button>
          </>
        )}
        {needed === false && !done && (
          <p className="text-secondary">Nothing to do: a system administrator exists already (or only an admin of the default organization can set one up). <Link href="/dashboard" className="underline">Back to the dashboard</Link></p>
        )}
        {needed && !done && (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-sm text-secondary">
              This server has no system administrator yet. Create one here. It is a separate sign-in from your
              own: use an email that nobody signs in with yet (for example <em>you+system@yourmail.com</em>).
            </p>
            <label className="block text-sm text-secondary">Email
              <input className={input} type="email" autoComplete="off" value={form.email} onChange={set('email')} required />
            </label>
            <label className="block text-sm text-secondary">Name
              <input className={input} value={form.name} onChange={set('name')} required />
            </label>
            <label className="block text-sm text-secondary">Password (12+ characters)
              <input className={input} type="password" autoComplete="new-password" value={form.password} onChange={set('password')} minLength={12} required />
            </label>
            <label className="block text-sm text-secondary">Password again
              <input className={input} type="password" autoComplete="new-password" value={form.again} onChange={set('again')} minLength={12} required />
            </label>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <button disabled={busy} className="btn-primary disabled:opacity-70">{busy ? 'Creating…' : 'Create system administrator'}</button>
          </form>
        )}
      </div>
    </ContentLayout>
  )
}
