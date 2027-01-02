'use client'

// MBM-408: What's in this place — everything kept here and in the places inside it. A place label's QR code opens this page.
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { ContentLayout } from '@/components/layout/content-layout'
import {
  useHomeBusiness, NotHome, usePlaces, useCategories, ItemFormModal, StockActionModal, Thumb,
  btnPrimary, btnGhost, money, printPlaceLabels, type HomeItem, type StockAction,
} from '@/components/home-stock/shared'

interface Place { id: string; name: string; emoji: string | null; description: string | null; code: string; path: string; parentId: string | null }

export default function HomePlacePage() {
  const { id } = useParams<{ id: string }>()
  const { data: session } = useSession()
  const { businessId, businessName, isHome, loading } = useHomeBusiness()
  const { places, reload: reloadPlaces } = usePlaces(businessId)
  const { categories, reload: reloadCategories } = useCategories(businessId)
  const [place, setPlace] = useState<Place | null>(null)
  const [parents, setParents] = useState<{ id: string; name: string }[]>([])
  const [children, setChildren] = useState<{ id: string; name: string; emoji: string | null; code: string }[]>([])
  const [items, setItems] = useState<HomeItem[]>([])
  const [summary, setSummary] = useState<{ items: number; value: number; valueUnknown: number } | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [action, setAction] = useState<{ item: HomeItem; action: StockAction } | null>(null)
  const [message, setMessage] = useState('')

  const load = useCallback(async () => {
    const r = await fetch(`/api/home-stock/places/${id}`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { setError(j.error || 'Could not load the place'); return }
    setPlace(j.place); setParents(j.parents || []); setChildren(j.children || []); setItems(j.items || []); setSummary(j.summary); setCanManage(!!j.canManage)
  }, [id])
  useEffect(() => { load() }, [load])

  if (!isHome) return <ContentLayout title="📍 Place"><NotHome loading={loading} /></ContentLayout>
  if (error) return <ContentLayout title="📍 Place"><p className="text-red-600">{error}</p></ContentLayout>
  if (!place) return <ContentLayout title="📍 Place"><p className="text-secondary">Loading…</p></ContentLayout>

  const here = items.filter(i => i.placeId === place.id)
  const groups = new Map<string, HomeItem[]>()
  for (const i of items.filter(i => i.placeId !== place.id)) {
    const k = i.placePath || ''
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(i)
  }

  const Row = ({ i }: { i: HomeItem }) => (
    <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 p-3">
      <Link href={`/home/items/${i.id}`} className="flex items-center gap-3 flex-1 min-w-[14rem]">
        <Thumb item={i} />
        <div className="min-w-0">
          <p className="font-medium text-primary truncate">{i.name}</p>
          <p className="text-xs text-secondary truncate">{i.category?.emoji} {i.category?.name}{i.model ? ` · ${i.model}` : ''}</p>
        </div>
      </Link>
      <div className="text-right shrink-0">
        <p className={`font-semibold ${i.quantity === 0 ? 'text-red-600' : i.isLow ? 'text-amber-600' : 'text-primary'}`}>{i.quantity} {i.unit}</p>
        {i.totalValue !== null && <p className="text-xs text-secondary">{money(i.totalValue)}</p>}
      </div>
      <button className={btnGhost} disabled={i.quantity <= 0} onClick={() => setAction({ item: i, action: 'take' })}>➖ Take out</button>
    </div>
  )

  return (
    <ContentLayout
      title={`${place.emoji || '📍'} ${place.name}`}
      subtitle={`${place.path} · ${place.code}`}
      breadcrumb={[{ label: 'Places', href: '/home/places' }, ...parents.map(p => ({ label: p.name, href: `/home/places/${p.id}` })), { label: place.name, isActive: true }]}
      headerActions={<>
        <button className={btnGhost} onClick={() => printPlaceLabels([place], businessName)}>🏷️ Print label</button>
        {canManage && <button className={btnPrimary} onClick={() => setAdding(true)}>＋ Add item here</button>}
      </>}
    >
      {message && <p className="text-sm text-green-700 dark:text-green-400">✓ {message}</p>}
      {place.description && <p className="text-sm text-secondary">{place.description}</p>}
      {summary && <p className="text-sm text-secondary">{summary.items} item{summary.items === 1 ? '' : 's'} here and inside{summary.value > 0 ? ` · worth ${money(summary.value)}` : ''}{summary.valueUnknown ? ` (${summary.valueUnknown} with no value)` : ''}</p>}

      {children.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <span className="text-sm text-secondary self-center">Inside:</span>
          {children.map(c => <Link key={c.id} href={`/home/places/${c.id}`} className={btnGhost}>{c.emoji || '📍'} {c.name}</Link>)}
        </div>
      )}

      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
        <h2 className="px-3 pt-3 font-semibold text-primary">Kept right here</h2>
        {here.length === 0 ? <p className="p-3 text-sm text-secondary">Nothing kept directly here.</p> : <div className="divide-y divide-gray-100 dark:divide-gray-700">{here.map(i => <Row key={i.id} i={i} />)}</div>}
      </div>
      {Array.from(groups.entries()).map(([path, list]) => (
        <div key={path} className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <h2 className="px-3 pt-3 font-semibold text-primary">📍 {path}</h2>
          <div className="divide-y divide-gray-100 dark:divide-gray-700">{list.map(i => <Row key={i.id} i={i} />)}</div>
        </div>
      ))}

      {adding && businessId && (
        <ItemFormModal businessId={businessId} places={places} categories={categories} initialPlaceId={place.id}
          reloadPlaces={reloadPlaces} reloadCategories={reloadCategories}
          onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setMessage('Item added'); load() }} />
      )}
      {action && businessId && (
        <StockActionModal businessId={businessId} item={action.item} action={action.action} places={places} reloadPlaces={reloadPlaces}
          userName={session?.user?.name || ''} onClose={() => setAction(null)} onDone={m => { setAction(null); setMessage(m); load() }} />
      )}
    </ContentLayout>
  )
}
