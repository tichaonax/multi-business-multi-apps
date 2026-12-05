'use client'

/**
 * MBM-387: change your password. Users with a temporary password (set by an
 * administrator) are sent here after signing in, until they change it; after
 * the change they sign in again with the new one.
 */
import { useState } from 'react'
import { useSession, signOut } from 'next-auth/react'

const input = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-800 text-primary'

export default function ChangePasswordPage() {
  const { data: session } = useSession()
  const must = !!(session?.user as any)?.mustChangePassword
  const [form, setForm] = useState({ current: '', next: '', again: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (form.next.length < 8) return setError('The new password must have at least 8 characters')
    if (form.next !== form.again) return setError('The two new passwords are not the same')
    setBusy(true)
    try {
      const r = await fetch('/api/user/change-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: form.current, newPassword: form.next }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error || `Failed (${r.status})`)
      await signOut({ callbackUrl: '/auth/signin?passwordChanged=1' })
    } catch (err: any) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <form onSubmit={submit} className="card w-full max-w-md p-6 space-y-4">
        <h1 className="text-xl font-semibold text-primary">Change your password</h1>
        <p className="text-sm text-secondary">
          {must
            ? 'You signed in with a temporary password. Choose your own password to continue.'
            : 'Choose a new password.'} You then sign in again with it.
        </p>
        <label className="block text-sm text-secondary">Current (temporary) password
          <input className={input} type="password" autoComplete="current-password" value={form.current} onChange={set('current')} required />
        </label>
        <label className="block text-sm text-secondary">New password (8+ characters)
          <input className={input} type="password" autoComplete="new-password" value={form.next} onChange={set('next')} minLength={8} required />
        </label>
        <label className="block text-sm text-secondary">New password again
          <input className={input} type="password" autoComplete="new-password" value={form.again} onChange={set('again')} minLength={8} required />
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={() => signOut({ callbackUrl: '/auth/signin' })} className="text-sm underline text-secondary">Sign out</button>
          <button disabled={busy} className="btn-primary disabled:opacity-70">{busy ? 'Saving…' : 'Change password'}</button>
        </div>
      </form>
    </div>
  )
}
