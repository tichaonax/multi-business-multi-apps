import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { HOME_TYPE, EXPIRING_DAYS, getHomeAccess, loadPlaces } from '@/lib/home-stock/shared'

// MBM-408 GET /api/home-stock/expiring?businessId=&days=30&all=1
// Batches with an expiry date that are still at home: expired first, then
// expiring within `days` (all=1: every dated batch).
export async function GET(request: NextRequest) {
  try {
    const sp = new URL(request.url).searchParams
    const a = await getHomeAccess(sp.get('businessId'))
    if (a instanceof NextResponse) return a
    const days = Math.min(3650, Math.max(1, Number(sp.get('days')) || EXPIRING_DAYS))
    const all = sp.get('all') === '1'
    const now = new Date()
    const until = new Date(now.getTime() + days * 86400000)

    const batches = await prisma.itemExpiryBatch.findMany({
      where: {
        businessId: a.businessId,
        isResolved: false,
        quantity: { gt: 0 },
        expiryDate: all ? { not: null } : { lte: until },
        productVariant: { business_products: { businessType: HOME_TYPE, isActive: true } },
      },
      include: {
        productVariant: {
          select: {
            id: true, stockQuantity: true,
            business_products: {
              select: {
                id: true, name: true, locationId: true, attributes: true,
                business_categories: { select: { name: true, emoji: true } },
                product_images: { where: { isPrimary: true }, select: { imageUrl: true }, take: 1 },
              },
            },
          },
        },
      },
      orderBy: { expiryDate: 'asc' },
    })
    const places = await loadPlaces(a.businessId)
    const rows = batches.map(b => {
      const p = b.productVariant!.business_products!
      const t = b.expiryDate!.getTime()
      const attrs = (p.attributes && typeof p.attributes === 'object' ? p.attributes : {}) as Record<string, any>
      return {
        batchId: b.id,
        itemId: p.id,
        name: p.name,
        category: p.business_categories ? `${p.business_categories.emoji || ''} ${p.business_categories.name}`.trim() : null,
        unit: attrs.unit || 'pcs',
        quantity: b.quantity,
        expiryDate: b.expiryDate,
        daysLeft: Math.ceil((t - now.getTime()) / 86400000),
        status: t < now.getTime() ? 'EXPIRED' : t <= until.getTime() ? 'SOON' : 'LATER',
        placePath: p.locationId ? places.get(p.locationId)?.path || null : null,
        photoUrl: p.product_images[0]?.imageUrl || null,
      }
    })
    return NextResponse.json({
      success: true,
      canManage: a.canManage,
      days,
      rows,
      summary: { expired: rows.filter(r => r.status === 'EXPIRED').length, soon: rows.filter(r => r.status === 'SOON').length },
    })
  } catch (error) {
    console.error('[home-stock] expiring failed:', error)
    return NextResponse.json({ error: 'Failed to load expiry dates' }, { status: 500 })
  }
}
