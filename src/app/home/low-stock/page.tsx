'use client'

// MBM-408: Low Stock — items at or below the level you set ("Warn me when down to").
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { ContentLayout } from '@/components/layout/content-layout'
import { useHomeBusiness, NotHome, usePlaces, StockActionModal, Thumb, btnGhost, type HomeItem } from '@/components/home-stock/shared'

export default function HomeLowStockPage() {
  const { businessId, isHome, loading } = useHomeBusiness()
  const { data: session } = useSession()
  const { places, reload: reloadPlaces } = usePlaces(businessId)
  const [items, setItems] = useState<HomeItem[]>([])
  const [canManage, setCanManage] = useState(false)
  const [adding, setAdding] = useState<HomeItem | null>(null)
  const [message, setMessage] = useState('')

  const load = useCallback(async () => {
    if (!businessId) return
    const r = await fetch(`/api/home-stock/items?businessId=${businessId}&show=low`)
    const j = await r.json().catch(() => ({}))
    if (r.ok) { setItems(j.items || []); setCanManage(!!j.canManage) }
  }, [businessId])
  useEffect(() => { load() }, [load])

  if (!isHome) return <ContentLayout title="📉 Low Stock"><NotHome loading={loading} /></ContentLayout>

  return (
    <ContentLayout title="📉 Low Stock" subtitle="Items at or below the level you set: time to buy more" breadcrumb={[{ label: 'Home Stock', href: '/home' }, { label: 'Low Stock', isActive: true }]}>
      {message && <p className="text-sm text-green-700 dark:text-green-400">✓ {message}</p>}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700">
        {items.length === 0 && <p className="p-4 text-sm text-secondary">Nothing is running low. Set “Warn me when down to” on an item to watch it.</p>}
        {items.map(i => (
          <div key={i.id} className="flex flex-wrap sm:flex-nowrap items-center gap-3 p-3">
            <Link href={`/home/items/${i.id}`} className="flex items-center gap-3 flex-1 min-w-[14rem]">
              <Thumb item={i} />
              <div className="min-w-0">
                <p className="font-medium text-primary truncate">{i.name}</p>
                <p className="text-xs text-blue-700 dark:text-blue-300 truncate">{i.placePath ? `📍 ${i.placePath}` : '📍 No place yet'}</p>
              </div>
            </Link>
            <div className="text-right shrink-0">
              <p className={`font-semibold ${i.quantity === 0 ? 'text-red-600' : 'text-amber-600'}`}>{i.quantity} {i.unit}</p>
              <p className="text-xs text-secondary">warn at {i.lowLevel}</p>
            </div>
            {canManage && <button className={btnGhost} onClick={() => setAdding(i)}>➕ Add stock</button>}
          </div>
        ))}
      </div>
      {adding && businessId && (
        <StockActionModal businessId={businessId} item={adding} action="add" places={places} reloadPlaces={reloadPlaces}
          userName={session?.user?.name || ''} onClose={() => setAdding(null)} onDone={m => { setAdding(null); setMessage(m); load() }} />
      )}
    </ContentLayout>
  )
}
