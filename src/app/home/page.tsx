'use client'

// MBM-408: Home Stock — everything kept at home, where it is stored, and quick take out / add stock.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { ContentLayout } from '@/components/layout/content-layout'
import {
  useHomeBusiness, NotHome, usePlaces, useCategories, ItemFormModal, StockActionModal, Thumb, PlaceLink,
  inputCls, filterCls, btnPrimary, btnGhost, money, day, type HomeItem, type StockAction,
} from '@/components/home-stock/shared'

interface Summary { items: number; low: number; expiring: number; value: number; valueUnknown: number }

export default function HomeStockPage() {
  const { businessId, isHome, loading } = useHomeBusiness()
  const { data: session } = useSession()
  const { places, reload: reloadPlaces } = usePlaces(businessId)
  const { categories, reload: reloadCategories } = useCategories(businessId)
  const [items, setItems] = useState<HomeItem[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [placeId, setPlaceId] = useState('')
  const [show, setShow] = useState('all')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [action, setAction] = useState<{ item: HomeItem; action: StockAction } | null>(null)
  const [message, setMessage] = useState('')

  const load = useCallback(async () => {
    if (!businessId) return
    setBusy(true)
    const q = new URLSearchParams({ businessId, search, categoryId, placeId, show })
    const r = await fetch(`/api/home-stock/items?${q}`)
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (r.ok) { setItems(j.items || []); setSummary(j.summary); setCanManage(!!j.canManage) }
  }, [businessId, search, categoryId, placeId, show])

  useEffect(() => { const t = setTimeout(load, search ? 250 : 0); return () => clearTimeout(t) }, [load, search])

  if (!isHome) return <ContentLayout title="🏠 Home Stock"><NotHome loading={loading} /></ContentLayout>

  return (
    <ContentLayout
      title="🏠 Home Stock"
      subtitle="What you keep at home and where it is stored"
      headerActions={canManage ? <button className={btnPrimary} onClick={() => setAdding(true)}>＋ Add item</button> : undefined}
    >
      {/* Find it */}
      <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 p-3">
        <input
          className={`${inputCls} text-base py-3`}
          placeholder="🔍 Where is… type a name, model, serial, category or place (e.g. drill, panado, garage)"
          value={search}
          onChange={e => setSearch(e.target.value)}
          autoFocus
          aria-label="Search"
        />
        {search && items.length > 0 && items.length <= 5 && (
          <div className="mt-3 space-y-2">
            {items.map(i => (
              <Link key={i.id} href={`/home/items/${i.id}`} className="flex items-center gap-3 p-2 rounded-md bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:border-blue-400">
                <Thumb item={i} />
                <div className="min-w-0">
                  <p className="font-semibold text-primary">{i.name} <span className="font-normal text-secondary">· {i.quantity} {i.unit}</span></p>
                  <p className="text-lg font-bold text-blue-700 dark:text-blue-300">{i.placePath ? `📍 ${i.placePath}` : '📍 No place yet'}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
        {search && !busy && items.length === 0 && <p className="mt-2 text-sm text-secondary">Nothing found for “{search}”.</p>}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-2 items-center">
        <select className={`${filterCls}`} value={categoryId} onChange={e => setCategoryId(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
        </select>
        <select className={`${filterCls} max-w-xs`} value={placeId} onChange={e => setPlaceId(e.target.value)} aria-label="Place">
          <option value="">All places</option>
          {places.map(p => <option key={p.id} value={p.id}>{p.path}</option>)}
        </select>
        <select className={`${filterCls}`} value={show} onChange={e => setShow(e.target.value)} aria-label="Show">
          <option value="all">Everything</option>
          <option value="low">Running low</option>
          <option value="expiring">Expired or expiring</option>
        </select>
        <Link href="/home/places" className={btnGhost}>📍 Places</Link>
        <Link href="/home/history" className={btnGhost}>📜 History</Link>
      </div>

      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Card label="Items" value={String(summary.items)} />
          <Card label="Running low" value={String(summary.low)} href="/home/low-stock" warn={summary.low > 0} />
          <Card label="Expired / expiring" value={String(summary.expiring)} href="/home/expiring" warn={summary.expiring > 0} />
          <Card label="Value" value={money(summary.value)} note={summary.valueUnknown ? `${summary.valueUnknown} with no value` : undefined} />
        </div>
      )}

      {message && <p className="text-sm text-green-700 dark:text-green-400">✓ {message}</p>}

      {/* List */}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700">
        {busy && items.length === 0 && <p className="p-4 text-secondary text-sm">Loading…</p>}
        {!busy && items.length === 0 && !search && (
          <div className="p-6 text-center text-secondary text-sm space-y-2">
            <p>No items yet.</p>
            {canManage && <p>Start with <b>📍 Places</b> (e.g. House › Bathroom › Medicine cabinet), then <b>＋ Add item</b>.</p>}
          </div>
        )}
        {items.map(i => (
          <div key={i.id} className="flex flex-wrap sm:flex-nowrap items-center gap-3 p-3">
            <Link href={`/home/items/${i.id}`} className="flex items-center gap-3 min-w-[14rem] flex-1">
              <Thumb item={i} />
              <div className="min-w-0">
                <p className="font-medium text-primary truncate">{i.name}</p>
                <p className="text-xs text-secondary truncate">{i.category?.emoji} {i.category?.name}{i.model ? ` · ${i.model}` : ''}</p>
                <p className="text-xs truncate">{i.placePath ? <span className="text-blue-700 dark:text-blue-300">📍 {i.placePath}</span> : <span className="text-amber-600">📍 No place yet</span>}</p>
              </div>
            </Link>
            <div className="text-right shrink-0 w-28">
              <p className={`font-semibold ${i.quantity === 0 ? 'text-red-600' : i.isLow ? 'text-amber-600' : 'text-primary'}`}>{i.quantity} {i.unit}</p>
              {i.isLow && <p className="text-xs text-amber-600">{i.quantity === 0 ? 'Run out' : 'Running low'}</p>}
              {i.expiredQty > 0 && <p className="text-xs text-red-600">{i.expiredQty} expired</p>}
              {!i.expiredQty && i.expiringQty > 0 && <p className="text-xs text-amber-600">expires {day(i.nextExpiry)}</p>}
              {i.totalValue !== null && <p className="text-xs text-secondary">{money(i.totalValue)}</p>}
            </div>
            <div className="flex gap-2 shrink-0">
              <button className={btnGhost} disabled={i.quantity <= 0} onClick={() => setAction({ item: i, action: 'take' })} title="Take out for use">➖ Take out</button>
              {canManage && <button className={btnGhost} onClick={() => setAction({ item: i, action: 'add' })} title="Add stock">➕</button>}
            </div>
          </div>
        ))}
      </div>

      {adding && businessId && (
        <ItemFormModal
          businessId={businessId} places={places} categories={categories}
          reloadPlaces={reloadPlaces} reloadCategories={reloadCategories}
          onClose={() => setAdding(false)}
          onSaved={id => { setAdding(false); window.location.href = `/home/items/${id}` }}
        />
      )}
      {action && businessId && (
        <StockActionModal
          businessId={businessId} item={action.item} action={action.action} places={places} reloadPlaces={reloadPlaces}
          userName={session?.user?.name || ''}
          onClose={() => setAction(null)}
          onDone={m => { setAction(null); setMessage(m); load() }}
        />
      )}
    </ContentLayout>
  )
}

function Card({ label, value, note, href, warn }: { label: string; value: string; note?: string; href?: string; warn?: boolean }) {
  const body = (
    <div className={`rounded-lg border p-3 bg-white dark:bg-gray-800 ${warn ? 'border-amber-300 dark:border-amber-700' : 'border-gray-200 dark:border-gray-700'}`}>
      <p className="text-xs text-secondary">{label}</p>
      <p className={`text-xl font-bold ${warn ? 'text-amber-600' : 'text-primary'}`}>{value}</p>
      {note && <p className="text-xs text-secondary">{note}</p>}
    </div>
  )
  return href ? <Link href={href}>{body}</Link> : body
}
