'use client'

// MBM-408: one household item — where it is, photos, expiry dates, take out / add stock / move, and its history.
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { ContentLayout } from '@/components/layout/content-layout'
import { ImageUploadDialog } from '@/components/pos/image-upload-dialog'
import {
  useHomeBusiness, NotHome, usePlaces, useCategories, ItemFormModal, StockActionModal, Thumb, PlaceLink,
  btnPrimary, btnGhost, money, day, when, MOVE_LABEL, type HomeItem, type StockAction,
} from '@/components/home-stock/shared'

interface Batch { id: string; quantity: number; expiryDate: string | null; receivedDate: string; isResolved: boolean; note: string | null }
interface Move { id: string; at: string; type: string; quantity: number; person: string | null; by: string | null; reason: string | null; reference: string | null; fromPlace: string | null; toPlace: string | null }

export default function HomeItemPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const { data: session } = useSession()
  const { businessId, isHome, loading } = useHomeBusiness()
  const { places, reload: reloadPlaces } = usePlaces(businessId)
  const { categories, reload: reloadCategories } = useCategories(businessId)
  const [item, setItem] = useState<HomeItem | null>(null)
  const [batches, setBatches] = useState<Batch[]>([])
  const [history, setHistory] = useState<Move[]>([])
  const [canManage, setCanManage] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [action, setAction] = useState<StockAction | null>(null)
  const [photoDialog, setPhotoDialog] = useState(false)
  const [message, setMessage] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    const r = await fetch(`/api/home-stock/items/${id}`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { setError(j.error || 'Could not load the item'); return }
    setItem(j.item); setBatches(j.batches || []); setHistory(j.history || []); setCanManage(!!j.canManage)
  }, [id])
  useEffect(() => { load() }, [load])

  const addPhotos = async (files: FileList | null) => {
    if (!files || !files.length || !item) return
    const form = new FormData()
    Array.from(files).forEach(f => form.append('files', f))
    const r = await fetch(`/api/universal/products/${item.id}/images`, { method: 'POST', body: form })
    if (!r.ok) { setMessage('Could not add the photos'); return }
    // the first photo becomes the main one when there wasn't one
    if (!item.photos.length) {
      const j = await r.json().catch(() => ({}))
      const first = (j.images || j.data || [])[0]
      if (first?.id) await fetch(`/api/universal/products/${item.id}/images/${first.id}/primary`, { method: 'POST' })
    }
    setMessage('Photos added'); load()
  }
  const photoAct = async (imageId: string, what: 'main' | 'remove') => {
    if (!item) return
    if (what === 'remove' && !confirm('Remove this photo?')) return
    const r = what === 'main'
      ? await fetch(`/api/universal/products/${item.id}/images/${imageId}/primary`, { method: 'POST' })
      : await fetch(`/api/universal/products/${item.id}/images`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imageId }) })
    setMessage(r.ok ? (what === 'main' ? 'Main photo changed' : 'Photo removed') : 'Could not change the photo')
    load()
  }
  const throwBatch = async (b: Batch) => {
    if (!item || !confirm(`Throw away ${b.quantity} ${item.unit} (expiry ${day(b.expiryDate)})?`)) return
    const r = await fetch(`/api/home-stock/items/${item.id}/stock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'throw', batchId: b.id }) })
    const j = await r.json().catch(() => ({}))
    setMessage(r.ok ? `Thrown away: ${j.quantity} ${item.unit} left` : j.error || 'Could not save')
    load()
  }
  const remove = async () => {
    if (!item || !confirm(`Remove ${item.name} from Home Stock? Its history is kept.`)) return
    const r = await fetch(`/api/home-stock/items/${item.id}`, { method: 'DELETE' })
    if (r.ok) router.push('/home')
  }

  if (!isHome) return <ContentLayout title="Item"><NotHome loading={loading} /></ContentLayout>
  if (error) return <ContentLayout title="Item"><p className="text-red-600">{error}</p></ContentLayout>
  if (!item) return <ContentLayout title="Item"><p className="text-secondary">Loading…</p></ContentLayout>

  const open = batches.filter(b => !b.isResolved && b.quantity > 0)
  const now = Date.now()

  return (
    <ContentLayout
      title={`${item.category?.emoji || '📦'} ${item.name}`}
      subtitle={[item.category?.name, item.model, item.serialNumber && `S/N ${item.serialNumber}`].filter(Boolean).join(' · ')}
      breadcrumb={[{ label: 'Home Stock', href: '/home' }, { label: item.name, isActive: true }]}
    >
      {message && <p className="text-sm text-green-700 dark:text-green-400">✓ {message}</p>}

      <div className="grid md:grid-cols-3 gap-4">
        {/* Where + how many */}
        <div className="md:col-span-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 space-y-3">
          <div>
            <p className="text-xs text-secondary">Kept in</p>
            <p className="text-xl font-bold"><PlaceLink id={item.placeId} path={item.placePath} /></p>
          </div>
          <div className="flex flex-wrap gap-6">
            <div><p className="text-xs text-secondary">How many</p><p className={`text-2xl font-bold ${item.quantity === 0 ? 'text-red-600' : item.isLow ? 'text-amber-600' : 'text-primary'}`}>{item.quantity} {item.unit}</p></div>
            {item.lowLevel > 0 && <div><p className="text-xs text-secondary">Warn at</p><p className="text-lg text-primary">{item.lowLevel}</p></div>}
            <div><p className="text-xs text-secondary">Value of one</p><p className="text-lg text-primary">{item.value === null ? '—' : money(item.value)}</p></div>
            {item.totalValue !== null && <div><p className="text-xs text-secondary">Total value</p><p className="text-lg text-primary">{money(item.totalValue)}</p></div>}
          </div>
          {item.notes && <p className="text-sm text-secondary whitespace-pre-wrap">{item.notes}</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            <button className={btnPrimary} disabled={item.quantity <= 0} onClick={() => setAction('take')}>➖ Take out</button>
            <button className={btnGhost} onClick={() => setAction('return')}>↩️ Put back</button>
            {canManage && <>
              <button className={btnGhost} onClick={() => setAction('add')}>➕ Add stock</button>
              <button className={btnGhost} onClick={() => setAction('move')}>📍 Move</button>
              <button className={btnGhost} onClick={() => setAction('count')}>🔢 Count</button>
              <button className={btnGhost} disabled={item.quantity <= 0} onClick={() => setAction('throw')}>🗑️ Throw away</button>
              <button className={btnGhost} onClick={() => setEditing(true)}>✏️ Edit</button>
              <button className={`${btnGhost} text-red-600`} onClick={remove}>Remove</button>
            </>}
          </div>
        </div>

        {/* Photos */}
        <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 space-y-3">
          <div className="flex justify-center"><Thumb item={item} size="w-40 h-40" /></div>
          {item.photos.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {item.photos.map(p => (
                <div key={p.id} className="relative">
                  <img src={p.url} alt="" className={`w-16 h-16 rounded object-cover ${p.isPrimary ? 'ring-2 ring-blue-500' : ''}`} />
                  {canManage && (
                    <div className="flex gap-1 mt-1">
                      {!p.isPrimary && <button className="text-[10px] text-blue-600 hover:underline" onClick={() => photoAct(p.id, 'main')}>Main</button>}
                      <button className="text-[10px] text-red-600 hover:underline" onClick={() => photoAct(p.id, 'remove')}>Remove</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {canManage && (
            <div className="flex flex-wrap gap-2 justify-center">
              <button className={btnGhost} onClick={() => setPhotoDialog(true)}>📷 {item.photoUrl ? 'Change photo' : 'Add photo'}</button>
              <button className={btnGhost} onClick={() => fileRef.current?.click()}>＋ More photos</button>
              <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={e => { addPhotos(e.target.files); e.target.value = '' }} />
              {item.photos.length === 1 && <button className="text-xs text-red-600 hover:underline" onClick={() => photoAct(item.photos[0].id, 'remove')}>Remove photo</button>}
            </div>
          )}
        </div>
      </div>

      {/* Expiry dates */}
      {open.length > 0 && (
        <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
          <h2 className="font-semibold text-primary mb-2">💊 Expiry dates</h2>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-secondary"><th className="py-1">Expires</th><th>How many</th><th>Added</th><th></th></tr></thead>
            <tbody>
              {open.map(b => {
                const t = b.expiryDate ? new Date(b.expiryDate).getTime() : null
                const expired = t !== null && t < now
                const soon = t !== null && !expired && t <= now + 30 * 86400000
                return (
                  <tr key={b.id} className="border-t border-gray-100 dark:border-gray-700">
                    <td className={`py-1 font-medium ${expired ? 'text-red-600' : soon ? 'text-amber-600' : 'text-primary'}`}>{day(b.expiryDate)}{expired ? ' · expired' : soon ? ' · soon' : ''}</td>
                    <td>{b.quantity} {item.unit}</td>
                    <td className="text-secondary">{day(b.receivedDate)}</td>
                    <td className="text-right">{canManage && expired && <button className="text-red-600 hover:underline" onClick={() => throwBatch(b)}>🗑️ Throw away</button>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="text-xs text-secondary mt-2">Taking out uses the one that expires first.</p>
        </div>
      )}

      {/* History */}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
        <h2 className="font-semibold text-primary mb-2">📜 In and out</h2>
        {history.length === 0 ? <p className="text-sm text-secondary">Nothing yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-secondary"><th className="py-1 pr-3">When</th><th className="pr-3">What</th><th className="pr-3">How many</th><th className="pr-3">Who</th><th>Note</th></tr></thead>
              <tbody>
                {history.map(m => (
                  <tr key={m.id} className="border-t border-gray-100 dark:border-gray-700 align-top">
                    <td className="py-1 pr-3 whitespace-nowrap text-secondary">{when(m.at)}</td>
                    <td className="pr-3 whitespace-nowrap">{m.reference === 'Moved' ? '📍 Moved' : MOVE_LABEL[m.type] || m.type}</td>
                    <td className="pr-3">{m.reference === 'Moved' ? `${m.fromPlace || 'no place'} → ${m.toPlace || 'no place'}` : `${m.quantity > 0 ? '+' : ''}${m.quantity}`}</td>
                    <td className="pr-3">{m.person || m.by || ''}{m.person && m.by && m.person !== m.by ? <span className="text-secondary"> (by {m.by})</span> : ''}</td>
                    <td className="text-secondary">{m.reason || (m.reference && m.reference !== 'Moved' ? m.reference : '')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p><Link href="/home" className="text-blue-600 hover:underline text-sm">← All items</Link></p>

      {editing && businessId && (
        <ItemFormModal businessId={businessId} item={item} places={places} categories={categories}
          reloadPlaces={reloadPlaces} reloadCategories={reloadCategories}
          onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setMessage('Saved'); load() }} />
      )}
      {action && businessId && (
        <StockActionModal businessId={businessId} item={item} action={action} places={places} reloadPlaces={reloadPlaces}
          userName={session?.user?.name || ''}
          onClose={() => setAction(null)} onDone={m => { setAction(null); setMessage(m); load() }} />
      )}
      {photoDialog && businessId && (
        <ImageUploadDialog businessId={businessId} itemId={item.id} itemName={item.name} sourceTable="BUSINESS_PRODUCT"
          currentImageUrl={item.photoUrl} onClose={() => setPhotoDialog(false)} onSaved={() => { setPhotoDialog(false); setMessage('Photo saved'); load() }} />
      )}
    </ContentLayout>
  )
}
