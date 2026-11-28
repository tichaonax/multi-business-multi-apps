'use client'

// MBM-369: Transfer History tab (clothing and grocery inventory), one shared
// copy: search, item thumbnails and pages in the Items format (MBM-367).
import { useEffect, useState } from 'react'
import { Pagination } from '@/components/ui/pagination'
import { usePageSize, PAGE_SIZE_OPTIONS } from '@/hooks/use-page-size-preference'

function Thumb({ url, title }: { url?: string | null; title?: string }) {
  const [broken, setBroken] = useState(false)
  if (!url || broken) return <div title={title} className="w-8 h-8 shrink-0 rounded bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-xs text-gray-400">📦</div>
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" title={title} loading="lazy" onError={() => setBroken(true)} className="w-8 h-8 shrink-0 rounded object-cover bg-gray-100 dark:bg-gray-700" />
}

const SHOW_THUMBS = 4

export function TransferHistoryPanel({ businessId }: { businessId: string; businessName?: string }) {
  const [transfers, setTransfers] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const { pageSize, setPageSize, isOverridden: pageSizeOverridden, resetToDefault: resetPageSize } = usePageSize()

  useEffect(() => {
    fetch(`/api/inventory/transfer?businessId=${businessId}`)
      .then(r => r.json())
      .then(data => setTransfers(data.data || []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [businessId])
  useEffect(() => { setPage(1) }, [search])

  if (loading) return <div className="p-8 text-center text-gray-500">Loading transfer history...</div>
  if (transfers.length === 0) return <div className="p-8 text-center text-gray-500">No transfer history found for this business.</div>

  const otherOf = (t: any) => t.sourceBusinessId === businessId ? t.targetBusiness?.businessName : t.sourceBusiness?.businessName
  const q = search.trim().toLowerCase()
  const shown = q
    ? transfers.filter(t => [otherOf(t), t.notes, ...(t.items || []).flatMap((i: any) => [i.productName, i.barcode])]
        .some(v => (v || '').toLowerCase().includes(q)))
    : transfers
  const totalPages = Math.max(1, Math.ceil(shown.length / pageSize))
  const currentPage = Math.min(page, totalPages)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">Transfer History</h3>
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Search item, barcode, business or notes..."
          className="input-field text-sm w-full sm:w-72"
        />
      </div>
      <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 dark:bg-gray-700/50">
            <tr>
              <th className="px-4 py-3 text-left">Date</th>
              <th className="px-4 py-3 text-left">Direction</th>
              <th className="px-4 py-3 text-left">Other Business</th>
              <th className="px-4 py-3 text-left">What moved</th>
              <th className="px-4 py-3 text-right">Bales</th>
              <th className="px-4 py-3 text-right">Items</th>
              <th className="px-4 py-3 text-right">Stock Value</th>
              <th className="px-4 py-3 text-left">Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
            {shown.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((t: any) => {
              const isOut = t.sourceBusinessId === businessId
              const items: any[] = t.items || []
              const totalItems = items.reduce((s: number, i: any) => s + i.quantity, 0)
              const stockValue = items.reduce((s: number, i: any) => s + i.quantity * Number(isOut ? i.sourcePrice : i.targetPrice), 0)
              const names = items.map(i => i.productName).filter(Boolean)
              return (
                <tr key={t.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="px-4 py-3 text-gray-900 dark:text-gray-100 whitespace-nowrap">
                    {new Date(t.transferDate || t.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${isOut ? 'bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-200' : 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200'}`}>
                      {isOut ? '↑ OUT' : '↓ IN'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-gray-900 dark:text-gray-100">{otherOf(t) || '—'}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      {items.slice(0, SHOW_THUMBS).map(i => <Thumb key={i.id} url={i.thumbnailUrl} title={i.productName} />)}
                      {items.length > SHOW_THUMBS && <span className="text-xs text-gray-500 ml-1">+{items.length - SHOW_THUMBS}</span>}
                    </div>
                    {names.length > 0 && (
                      <div className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-xs truncate" title={names.join(', ')}>
                        {names.slice(0, 3).join(', ')}{names.length > 3 ? ` +${names.length - 3} more` : ''}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">{items.filter((i: any) => i.baleId).length}</td>
                  <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">{totalItems}</td>
                  <td className="px-4 py-3 text-right text-gray-900 dark:text-gray-100">${stockValue.toFixed(2)}</td>
                  <td className="px-4 py-3 text-gray-500 dark:text-gray-400 max-w-xs truncate">{t.notes || '—'}</td>
                </tr>
              )
            })}
            {shown.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-8 text-center text-gray-500">No transfers match “{search}”.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {shown.length > 0 && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={shown.length}
          pageSize={pageSize}
          onPageChange={setPage}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          onPageSizeChange={(n: number) => { setPageSize(n); setPage(1) }}
          isPageSizeOverridden={pageSizeOverridden}
          onResetPageSize={resetPageSize}
        />
      )}
    </div>
  )
}
