import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { HOME_TYPE, getHomeAccess, loadPlaces } from '@/lib/home-stock/shared'

const KINDS: Record<string, string[]> = {
  in: ['PURCHASE_RECEIVED'],
  out: ['INTERNAL_USE'],
  back: ['RETURN_IN'],
  thrown: ['EXPIRED', 'DAMAGE'],
  other: ['ADJUSTMENT'],
}

// MBM-408 GET /api/home-stock/history?businessId=&from=YYYY-MM-DD&to=YYYY-MM-DD&kind=all|in|out|back|thrown|other&search=
export async function GET(request: NextRequest) {
  try {
    const sp = new URL(request.url).searchParams
    const a = await getHomeAccess(sp.get('businessId'))
    if (a instanceof NextResponse) return a
    const from = sp.get('from')
    const to = sp.get('to')
    const kind = sp.get('kind') || 'all'
    const search = (sp.get('search') || '').trim().toLowerCase()
    const createdAt: any = {}
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) createdAt.gte = new Date(from + 'T00:00:00')
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) createdAt.lte = new Date(to + 'T23:59:59.999')

    const moves = await prisma.businessStockMovements.findMany({
      where: {
        businessId: a.businessId,
        businessType: HOME_TYPE,
        ...(Object.keys(createdAt).length ? { createdAt } : {}),
        ...(KINDS[kind] ? { movementType: { in: KINDS[kind] as any } } : {}),
      },
      include: {
        business_products: { select: { id: true, name: true, attributes: true } },
        employees: { select: { fullName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    })
    const places = await loadPlaces(a.businessId)
    let rows = moves.map(m => {
      const at = (m.attributes && typeof m.attributes === 'object' ? m.attributes : {}) as Record<string, any>
      const pa = (m.business_products?.attributes && typeof m.business_products.attributes === 'object' ? m.business_products.attributes : {}) as Record<string, any>
      return {
        id: m.id,
        at: m.createdAt,
        type: m.movementType,
        moved: !!at.move,
        quantity: m.quantity,
        unit: pa.unit || 'pcs',
        itemId: m.business_products?.id || null,
        itemName: m.business_products?.name || '—',
        person: at.person || null,
        by: at.by || m.employees?.fullName || null,
        reason: m.reason,
        reference: m.reference,
        fromPlace: at.fromPlaceId ? places.get(at.fromPlaceId)?.path || null : null,
        toPlace: at.toPlaceId ? places.get(at.toPlaceId)?.path || null : null,
      }
    })
    if (search) rows = rows.filter(r => [r.itemName, r.person, r.by, r.reason].join(' ').toLowerCase().includes(search))
    return NextResponse.json({ success: true, rows, truncated: moves.length === 2000 })
  } catch (error) {
    console.error('[home-stock] history failed:', error)
    return NextResponse.json({ error: 'Failed to load the history' }, { status: 500 })
  }
}
