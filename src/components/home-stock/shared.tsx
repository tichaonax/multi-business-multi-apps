'use client'

/**
 * MBM-408: Home / Household stock — client pieces shared by the /home pages.
 */
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useBusinessPermissionsContext } from '@/contexts/business-permissions-context'

export interface HomeItem {
  id: string; variantId: string | null; name: string; categoryId: string
  category: { id: string; name: string; emoji: string } | null
  unit: string; serialNumber: string; model: string; notes: string
  quantity: number; lowLevel: number; isLow: boolean; value: number | null; totalValue: number | null
  placeId: string | null; placeName: string | null; placePath: string | null
  photoUrl: string | null; photos: { id: string; url: string; isPrimary: boolean }[]
  nextExpiry: string | null; expiredQty: number; expiringQty: number
}
export interface HomePlace { id: string; name: string; emoji: string | null; parentId: string | null; code: string; path: string; depth: number; items: number; itemsInside: number }
export interface HomeCategory { id: string; name: string; emoji: string; own: boolean }

export const MOVE_LABEL: Record<string, string> = {
  PURCHASE_RECEIVED: '➕ Added', INTERNAL_USE: '➖ Taken out', RETURN_IN: '↩️ Put back', EXPIRED: '🗑️ Thrown away (expired)',
  DAMAGE: '🗑️ Thrown away', ADJUSTMENT: '🔢 Counted',
}

export const money = (n: number) => `$${n.toFixed(2)}`
export const day = (d: string | Date | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '')
export const when = (d: string | Date | null) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')

/** The current business, when it is a Home business */
export function useHomeBusiness() {
  const { currentBusinessId, currentBusiness, loading } = useBusinessPermissionsContext() as any
  const isHome = currentBusiness?.businessType === 'home'
  return { businessId: isHome ? (currentBusinessId as string) : null, businessName: currentBusiness?.businessName as string | undefined, isHome, loading: !!loading }
}

export function NotHome({ loading }: { loading: boolean }) {
  if (loading) return <p className="text-secondary p-6">Loading…</p>
  return (
    <div className="max-w-xl mx-auto mt-10 p-6 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-center space-y-2">
      <p className="text-3xl">🏠</p>
      <p className="font-semibold text-primary">Switch to your Home business</p>
      <p className="text-sm text-secondary">Home Stock is for a business of type “Home / Household”. Pick it in the business menu at the top, or create one under Business Management.</p>
    </div>
  )
}

export function usePlaces(businessId: string | null) {
  const [places, setPlaces] = useState<HomePlace[]>([])
  const [unplaced, setUnplaced] = useState(0)
  const [canManage, setCanManage] = useState(false)
  const reload = useCallback(async () => {
    if (!businessId) return
    const r = await fetch(`/api/home-stock/places?businessId=${businessId}`)
    const j = await r.json().catch(() => ({}))
    if (r.ok) { setPlaces(j.places || []); setUnplaced(j.unplaced || 0); setCanManage(!!j.canManage) }
  }, [businessId])
  useEffect(() => { reload() }, [reload])
  return { places, unplaced, canManage, reload }
}

export function useCategories(businessId: string | null) {
  const [categories, setCategories] = useState<HomeCategory[]>([])
  const reload = useCallback(async () => {
    if (!businessId) return
    const r = await fetch(`/api/home-stock/categories?businessId=${businessId}`)
    const j = await r.json().catch(() => ({}))
    if (r.ok) setCategories(j.categories || [])
  }, [businessId])
  useEffect(() => { reload() }, [reload])
  return { categories, reload }
}

export const filterCls = 'px-3 py-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-primary text-sm'
export const inputCls = `w-full ${filterCls}`
export const btn = 'inline-flex items-center justify-center gap-1 px-3 py-2 rounded-md text-sm font-medium disabled:opacity-50'
export const btnPrimary = `${btn} bg-blue-600 text-white hover:bg-blue-700`
export const btnGhost = `${btn} border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-primary hover:bg-gray-50 dark:hover:bg-gray-700`

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-3" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`w-full ${wide ? 'max-w-2xl' : 'max-w-md'} max-h-[92vh] overflow-y-auto rounded-lg bg-white dark:bg-gray-800 shadow-xl`}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="font-semibold text-primary">{title}</h2>
          <button onClick={onClose} className="text-secondary hover:text-primary text-xl leading-none" aria-label="Close">×</button>
        </div>
        <div className="p-4 space-y-3">{children}</div>
      </div>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block text-sm">
      <span className="block mb-1 font-medium text-primary">{label}</span>
      {children}
      {hint && <span className="block mt-1 text-xs text-secondary">{hint}</span>}
    </label>
  )
}

/** Pick a place (shown with its path); "＋ New place" adds one right there */
export function PlacePicker({ businessId, places, value, onChange, onAdded, canAdd }: {
  businessId: string; places: HomePlace[]; value: string | null; onChange: (id: string | null) => void; onAdded: () => Promise<void> | void; canAdd: boolean
}) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [parentId, setParentId] = useState<string>(value || '')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true); setErr('')
    const r = await fetch('/api/home-stock/places', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ businessId, name, parentId: parentId || null }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(j.error || 'Could not add the place'); return }
    await onAdded()
    onChange(j.place.id)
    setAdding(false); setName('')
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <select className={inputCls} value={value || ''} onChange={e => onChange(e.target.value || null)} aria-label="Place">
          <option value="">— Not stored anywhere yet —</option>
          {places.map(p => <option key={p.id} value={p.id}>{p.path}</option>)}
        </select>
        {canAdd && !adding && <button type="button" className={btnGhost} onClick={() => { setAdding(true); setParentId(value || '') }}>＋ New place</button>}
      </div>
      {adding && (
        <div className="p-3 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 space-y-2">
          <input className={inputCls} placeholder="Place name, e.g. Garage, Shelf 2, Blue box" value={name} onChange={e => setName(e.target.value)} autoFocus />
          <select className={inputCls} value={parentId} onChange={e => setParentId(e.target.value)} aria-label="Inside">
            <option value="">Not inside another place (e.g. House, Garage)</option>
            {places.map(p => <option key={p.id} value={p.id}>Inside: {p.path}</option>)}
          </select>
          {err && <p className="text-sm text-red-600">{err}</p>}
          <div className="flex gap-2 justify-end">
            <button type="button" className={btnGhost} onClick={() => setAdding(false)}>Cancel</button>
            <button type="button" className={btnPrimary} disabled={!name.trim() || busy} onClick={add}>{busy ? 'Adding…' : 'Add place'}</button>
          </div>
        </div>
      )}
    </div>
  )
}

const UNITS = ['pcs', 'box', 'pack', 'bottle', 'tablet', 'strip', 'tube', 'pair', 'set', 'roll', 'litre', 'kg', 'metre']

/** Add or edit an item. Value and photos are optional. */
export function ItemFormModal({ businessId, item, places, categories, onClose, onSaved, reloadPlaces, reloadCategories, initialPlaceId }: {
  businessId: string; item?: HomeItem | null; initialPlaceId?: string | null; places: HomePlace[]; categories: HomeCategory[]
  onClose: () => void; onSaved: (id: string) => void; reloadPlaces: () => Promise<void> | void; reloadCategories: () => Promise<void> | void
}) {
  const editing = !!item
  const [f, setF] = useState({
    name: item?.name || '', categoryId: item?.categoryId || '', unit: item?.unit || 'pcs', quantity: '', lowLevel: item ? String(item.lowLevel || '') : '',
    value: item?.value === null || item?.value === undefined ? '' : String(item.value), placeId: (item ? item.placeId : initialPlaceId || null) as string | null,
    serialNumber: item?.serialNumber || '', model: item?.model || '', notes: item?.notes || '', expiryDate: '',
  })
  const [newCat, setNewCat] = useState('')
  const [err, setErr] = useState('')
  const [dup, setDup] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: string, v: any) => setF(s => ({ ...s, [k]: v }))
  const cat = categories.find(c => c.id === f.categoryId)
  const isMedicine = !!cat && /medic/i.test(cat.name)
  const isElectronic = !!cat && /electr|tool|auto/i.test(cat.name)

  const addCategory = async () => {
    const r = await fetch('/api/home-stock/categories', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ businessId, name: newCat }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { setErr(j.error || 'Could not add the category'); return }
    await reloadCategories(); set('categoryId', j.category.id); setNewCat('')
  }

  const save = async (confirmDuplicate = false) => {
    setBusy(true); setErr('')
    const payload: any = {
      businessId, name: f.name, categoryId: f.categoryId, unit: f.unit, lowLevel: f.lowLevel, value: f.value,
      serialNumber: f.serialNumber, model: f.model, notes: f.notes,
    }
    if (!editing) Object.assign(payload, { quantity: f.quantity, placeId: f.placeId, expiryDate: f.expiryDate || undefined, confirmDuplicate })
    const r = await fetch(editing ? `/api/home-stock/items/${item!.id}` : '/api/home-stock/items', {
      method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (r.status === 409 && j.duplicate) { setDup(j.existingId); setErr(j.error); return }
    if (!r.ok) { setErr(j.error || 'Could not save'); return }
    onSaved(editing ? item!.id : j.id)
  }

  return (
    <Modal title={editing ? `Edit ${item!.name}` : 'Add an item'} onClose={onClose} wide>
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2"><Field label="Name *"><input className={inputCls} value={f.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Paracetamol 500mg, Cordless drill, HP printer" autoFocus /></Field></div>
        <Field label="Category *">
          <select className={inputCls} value={f.categoryId} onChange={e => set('categoryId', e.target.value)}>
            <option value="">— Pick —</option>
            {categories.map(c => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          </select>
          <div className="flex gap-2 mt-2">
            <input className={inputCls} value={newCat} onChange={e => setNewCat(e.target.value)} placeholder="Or add a category" />
            <button type="button" className={btnGhost} disabled={!newCat.trim()} onClick={addCategory}>Add</button>
          </div>
        </Field>
        <Field label="Unit">
          <select className={inputCls} value={f.unit} onChange={e => set('unit', e.target.value)}>
            {Array.from(new Set([...UNITS, f.unit])).map(u => <option key={u} value={u}>{u}</option>)}
          </select>
        </Field>
        {!editing && <Field label="How many now"><input className={inputCls} type="number" min={0} value={f.quantity} onChange={e => set('quantity', e.target.value)} placeholder="0" /></Field>}
        <Field label="Warn me when down to" hint="Leave blank for no low-stock warning"><input className={inputCls} type="number" min={0} value={f.lowLevel} onChange={e => set('lowLevel', e.target.value)} placeholder="e.g. 2" /></Field>
        <Field label="Value of one (optional)" hint="What one is worth. Leave blank if you don't know."><input className={inputCls} type="number" min={0} step="0.01" value={f.value} onChange={e => set('value', e.target.value)} placeholder="$" /></Field>
        {!editing && (isMedicine || f.expiryDate) && <Field label="Expiry date" hint="For medicine: you'll see it in Expiring"><input className={inputCls} type="date" value={f.expiryDate} onChange={e => set('expiryDate', e.target.value)} /></Field>}
        {!editing && (
          <div className="sm:col-span-2"><Field label="Where is it kept?">
            <PlacePicker businessId={businessId} places={places} value={f.placeId} onChange={v => set('placeId', v)} onAdded={reloadPlaces} canAdd />
          </Field></div>
        )}
        {(isElectronic || f.serialNumber || f.model) && <>
          <Field label="Make / model"><input className={inputCls} value={f.model} onChange={e => set('model', e.target.value)} placeholder="e.g. HP LaserJet M110" /></Field>
          <Field label="Serial number"><input className={inputCls} value={f.serialNumber} onChange={e => set('serialNumber', e.target.value)} /></Field>
        </>}
        <div className="sm:col-span-2"><Field label="Notes"><textarea className={inputCls} rows={2} value={f.notes} onChange={e => set('notes', e.target.value)} placeholder="e.g. for the Corolla, dosage, warranty until…" /></Field></div>
      </div>
      {!editing && <p className="text-xs text-secondary">You can add photos after saving.{!isMedicine && ' Picking Medicine shows the expiry date.'}</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="flex flex-wrap gap-2 justify-end pt-1">
        {dup && <a className={btnGhost} href={`/home/items/${dup}`}>Open the existing item</a>}
        {dup && <button className={btnGhost} disabled={busy} onClick={() => save(true)}>Save anyway</button>}
        <button className={btnGhost} onClick={onClose}>Cancel</button>
        <button className={btnPrimary} disabled={busy || !f.name.trim() || !f.categoryId} onClick={() => save(false)}>{busy ? 'Saving…' : editing ? 'Save' : 'Add item'}</button>
      </div>
    </Modal>
  )
}

export type StockAction = 'add' | 'take' | 'return' | 'throw' | 'move' | 'count'
const ACTION_TITLE: Record<StockAction, string> = { add: 'Add stock', take: 'Take out for use', return: 'Put back', throw: 'Throw away', move: 'Move to another place', count: 'Count what is there' }

/** Add stock / take out / put back / throw away / move / count */
export function StockActionModal({ businessId, item, action, places, reloadPlaces, onClose, onDone, userName }: {
  businessId: string; item: HomeItem; action: StockAction; places: HomePlace[]; reloadPlaces: () => Promise<void> | void
  onClose: () => void; onDone: (message: string) => void; userName?: string
}) {
  const [qty, setQty] = useState(action === 'count' ? String(item.quantity) : '1')
  const [person, setPerson] = useState(userName || '')
  const [reason, setReason] = useState('')
  const [expiryDate, setExpiryDate] = useState('')
  const [placeId, setPlaceId] = useState<string | null>(item.placeId)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const isMedicine = !!item.category && /medic/i.test(item.category.name)

  const save = async () => {
    setBusy(true); setErr('')
    const r = await fetch(`/api/home-stock/items/${item.id}/stock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, quantity: qty, person, reason, expiryDate: expiryDate || undefined, placeId }),
    })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(j.error || 'Could not save'); return }
    const to = places.find(p => p.id === placeId)?.path
    onDone(action === 'move' ? `${item.name} now kept in ${to || 'no place'}` : `${item.name}: ${j.quantity} ${item.unit} left`)
  }

  return (
    <Modal title={`${ACTION_TITLE[action]}: ${item.name}`} onClose={onClose}>
      <p className="text-sm text-secondary">Now: <b className="text-primary">{item.quantity} {item.unit}</b>{item.placePath ? <> · kept in <b className="text-primary">{item.placePath}</b></> : ''}</p>
      {action !== 'move' && (
        <Field label={action === 'count' ? 'How many are really there?' : 'How many?'}>
          <input className={inputCls} type="number" min={action === 'count' ? 0 : 1} max={action === 'take' || action === 'throw' ? item.quantity : undefined} value={qty} onChange={e => setQty(e.target.value)} autoFocus />
        </Field>
      )}
      {(action === 'take' || action === 'return') && (
        <Field label={action === 'take' ? 'Who took it?' : 'Who brought it back?'}><input className={inputCls} value={person} onChange={e => setPerson(e.target.value)} /></Field>
      )}
      {action === 'add' && (isMedicine || expiryDate) && (
        <Field label="Expiry date" hint="Medicine: it shows in Expiring, and is used up first when it expires soonest"><input className={inputCls} type="date" value={expiryDate} onChange={e => setExpiryDate(e.target.value)} /></Field>
      )}
      {action === 'add' && !isMedicine && !expiryDate && <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => setExpiryDate(new Date().toISOString().slice(0, 10))}>＋ It has an expiry date</button>}
      {action === 'move' && (
        <Field label="Where is it kept now?"><PlacePicker businessId={businessId} places={places} value={placeId} onChange={setPlaceId} onAdded={reloadPlaces} canAdd /></Field>
      )}
      <Field label={action === 'take' ? 'What for? (optional)' : 'Note (optional)'}>
        <input className={inputCls} value={reason} onChange={e => setReason(e.target.value)} placeholder={action === 'take' ? 'e.g. headache, fixing the gate, lent to a neighbour' : ''} />
      </Field>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="flex gap-2 justify-end">
        <button className={btnGhost} onClick={onClose}>Cancel</button>
        <button className={btnPrimary} disabled={busy} onClick={save}>{busy ? 'Saving…' : ACTION_TITLE[action]}</button>
      </div>
    </Modal>
  )
}

/** A photo or the category emoji */
export function Thumb({ item, size = 'w-12 h-12' }: { item: Pick<HomeItem, 'photoUrl' | 'category'>; size?: string }) {
  return item.photoUrl
    ? <img src={item.photoUrl} alt="" className={`${size} rounded-md object-cover bg-gray-100 dark:bg-gray-700 shrink-0`} />
    : <div className={`${size} rounded-md bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-xl shrink-0`}>{item.category?.emoji || '📦'}</div>
}

export function PlaceLink({ id, path }: { id: string | null; path: string | null }) {
  if (!id || !path) return <span className="text-amber-600 dark:text-amber-400">📍 No place yet</span>
  return <Link href={`/home/places/${id}`} className="text-blue-600 dark:text-blue-400 hover:underline">📍 {path}</Link>
}

/** Place labels (A4, 2 × 4 per page): name, path and a QR code that opens the place */
export async function printPlaceLabels(places: { id: string; name: string; path: string; code: string }[], householdName?: string) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const plain = (s: string) => s.replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').replace(/›/g, '>').trim()
  const W = 210, M = 10, cols = 2, rows = 4, cw = (W - 2 * M) / cols, ch = (297 - 2 * M) / rows
  const toData = (blob: Blob) => new Promise<string>(res => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(blob) })
  for (let i = 0; i < places.length; i++) {
    const p = places[i]
    if (i > 0 && i % (cols * rows) === 0) doc.addPage()
    const k = i % (cols * rows), x = M + (k % cols) * cw, y = M + Math.floor(k / cols) * ch
    doc.setDrawColor(180); doc.setLineDashPattern([2, 2], 0); doc.rect(x + 2, y + 2, cw - 4, ch - 4); doc.setLineDashPattern([], 0)
    const r = await fetch(`/api/home-stock/places/${p.id}/qr?origin=${encodeURIComponent(window.location.origin)}`)
    // label is cw × ch (about 95 × 69 mm): QR, name, path, then the code line at the bottom
    if (r.ok) doc.addImage(await toData(await r.blob()), 'PNG', x + cw / 2 - 17, y + 5, 34, 34)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(15)
    const nameLines = doc.splitTextToSize(plain(p.name), cw - 12).slice(0, 2)
    doc.text(nameLines, x + cw / 2, y + 45, { align: 'center' })
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90)
    doc.text(doc.splitTextToSize(plain(p.path), cw - 12).slice(0, 1), x + cw / 2, y + 45 + nameLines.length * 6, { align: 'center' })
    doc.setFontSize(7)
    doc.text(`${p.code}${householdName ? ' - ' + plain(householdName) : ''} - scan to see what's inside`, x + cw / 2, y + ch - 5, { align: 'center' })
    doc.setTextColor(0)
  }
  doc.save(`place-labels-${new Date().toISOString().slice(0, 10)}.pdf`)
}
