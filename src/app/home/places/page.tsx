'use client'

// MBM-408: Places — where things are kept (House › Room › Shelf › Box), how many items each holds, printable labels.
import { useState } from 'react'
import Link from 'next/link'
import { ContentLayout } from '@/components/layout/content-layout'
import {
  useHomeBusiness, NotHome, usePlaces, Modal, Field, inputCls, btnPrimary, btnGhost, printPlaceLabels, type HomePlace,
} from '@/components/home-stock/shared'

export default function HomePlacesPage() {
  const { businessId, businessName, isHome, loading } = useHomeBusiness()
  const { places, unplaced, canManage, reload } = usePlaces(businessId)
  const [form, setForm] = useState<{ place?: HomePlace; parentId: string; name: string; emoji: string } | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [printing, setPrinting] = useState(false)

  if (!isHome) return <ContentLayout title="📍 Places"><NotHome loading={loading} /></ContentLayout>

  const save = async () => {
    if (!form || !businessId) return
    setBusy(true); setErr('')
    const r = form.place
      ? await fetch(`/api/home-stock/places/${form.place.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: form.name, emoji: form.emoji, parentId: form.parentId || null }) })
      : await fetch('/api/home-stock/places', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ businessId, name: form.name, emoji: form.emoji, parentId: form.parentId || null }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(j.error || 'Could not save'); return }
    setForm(null); reload()
  }
  const remove = async (p: HomePlace) => {
    if (!confirm(`Remove the place "${p.name}"?`)) return
    const r = await fetch(`/api/home-stock/places/${p.id}`, { method: 'DELETE' })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) alert(j.error || 'Could not remove it')
    reload()
  }
  const toggle = (id: string) => setPicked(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const print = async () => {
    setPrinting(true)
    try { await printPlaceLabels(places.filter(p => picked.has(p.id)), businessName) } finally { setPrinting(false) }
  }
  // the places a place may go inside: not itself, not the places inside it
  const insideOf = (id: string): Set<string> => {
    const ids = new Set([id]); let grew = true
    while (grew) { grew = false; for (const p of places) if (p.parentId && ids.has(p.parentId) && !ids.has(p.id)) { ids.add(p.id); grew = true } }
    return ids
  }

  return (
    <ContentLayout
      title="📍 Places"
      subtitle="Where things are kept. Put places inside places: House › Bathroom › Medicine cabinet."
      breadcrumb={[{ label: 'Home Stock', href: '/home' }, { label: 'Places', isActive: true }]}
      headerActions={<>
        {picked.size > 0 && <button className={btnGhost} disabled={printing} onClick={print}>{printing ? 'Making labels…' : `🏷️ Print ${picked.size} label${picked.size > 1 ? 's' : ''}`}</button>}
        {canManage && <button className={btnPrimary} onClick={() => setForm({ parentId: '', name: '', emoji: '' })}>＋ Add place</button>}
      </>}
    >
      {places.length === 0 ? (
        <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-center text-sm text-secondary space-y-1">
          <p>No places yet.</p>
          <p>Add the big ones first (House, Garage, Store room), then the rooms, shelves and boxes inside them.</p>
        </div>
      ) : (
        <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700">
          <div className="flex items-center gap-3 px-3 py-2 text-xs text-secondary">
            <input type="checkbox" aria-label="Pick all for labels" checked={picked.size === places.length} onChange={e => setPicked(e.target.checked ? new Set(places.map(p => p.id)) : new Set())} />
            <span>Tick places to print labels with a QR code. Scanning it shows what's inside.</span>
          </div>
          {places.map(p => (
            <div key={p.id} className="flex items-center gap-3 px-3 py-2">
              <input type="checkbox" aria-label={`Label for ${p.name}`} checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
              <div className="flex-1 min-w-0" style={{ paddingLeft: `${p.depth * 1.25}rem` }}>
                <Link href={`/home/places/${p.id}`} className="font-medium text-primary hover:text-blue-600">
                  {p.depth > 0 && <span className="text-gray-400">└ </span>}{p.emoji ? `${p.emoji} ` : ''}{p.name}
                </Link>
                <span className="ml-2 text-xs text-secondary">{p.code}</span>
              </div>
              <span className="text-sm text-secondary shrink-0">{p.itemsInside} item{p.itemsInside === 1 ? '' : 's'}{p.itemsInside !== p.items ? ` (${p.items} here)` : ''}</span>
              {canManage && (
                <div className="flex gap-1 shrink-0">
                  <button className="text-xs text-blue-600 hover:underline" onClick={() => setForm({ parentId: p.id, name: '', emoji: '' })}>＋ Inside</button>
                  <button className="text-xs text-blue-600 hover:underline" onClick={() => setForm({ place: p, parentId: p.parentId || '', name: p.name, emoji: p.emoji || '' })}>Edit</button>
                  {p.itemsInside === 0 && !places.some(c => c.parentId === p.id) && <button className="text-xs text-red-600 hover:underline" onClick={() => remove(p)}>Remove</button>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {unplaced > 0 && <p className="text-sm text-amber-600">📍 {unplaced} item{unplaced > 1 ? 's have' : ' has'} no place yet. Open {unplaced > 1 ? 'them' : 'it'} in <Link href="/home" className="underline">Home Stock</Link> and use Move.</p>}

      {form && (
        <Modal title={form.place ? `Edit ${form.place.name}` : 'Add a place'} onClose={() => setForm(null)}>
          <Field label="Name *"><input className={inputCls} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Garage, Main bedroom, Shelf 2, Blue box" autoFocus /></Field>
          <Field label="Inside">
            <select className={inputCls} value={form.parentId} onChange={e => setForm({ ...form, parentId: e.target.value })}>
              <option value="">Not inside another place</option>
              {places.filter(p => !form.place || !insideOf(form.place.id).has(p.id)).map(p => <option key={p.id} value={p.id}>{p.path}</option>)}
            </select>
          </Field>
          <Field label="Emoji (optional)"><input className={inputCls} value={form.emoji} onChange={e => setForm({ ...form, emoji: e.target.value })} placeholder="e.g. 🚪 🧰 📦" /></Field>
          {err && <p className="text-sm text-red-600">{err}</p>}
          <div className="flex gap-2 justify-end">
            <button className={btnGhost} onClick={() => setForm(null)}>Cancel</button>
            <button className={btnPrimary} disabled={busy || !form.name.trim()} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </Modal>
      )}
    </ContentLayout>
  )
}
