import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { HOME_TYPE, getHomeAccess, needManage, loadPlaces, ITEM_INCLUDE, toItem } from '@/lib/home-stock/shared'

type Ctx = { params: Promise<{ id: string }> }

async function findItem(id: string) {
  return prisma.businessProducts.findFirst({ where: { id, businessType: HOME_TYPE }, include: ITEM_INCLUDE })
}

// MBM-408 GET /api/home-stock/items/[id] — the item, its expiry batches and its in/out history
export async function GET(_request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const p = await findItem(id)
    if (!p) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    const a = await getHomeAccess(p.businessId)
    if (a instanceof NextResponse) return a
    const places = await loadPlaces(p.businessId)
    const variantId = p.product_variants[0]?.id
    const [batches, moves] = await Promise.all([
      variantId
        ? prisma.itemExpiryBatch.findMany({ where: { productVariantId: variantId }, orderBy: [{ isResolved: 'asc' }, { expiryDate: 'asc' }] })
        : Promise.resolve([]),
      prisma.businessStockMovements.findMany({
        where: { businessProductId: p.id },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: { employees: { select: { fullName: true } } },
      }),
    ])
    return NextResponse.json({
      success: true,
      canManage: a.canManage,
      item: toItem(p, places, batches.map(b => ({ id: b.id, productVariantId: b.productVariantId, quantity: b.quantity, expiryDate: b.expiryDate, isResolved: b.isResolved }))),
      batches: batches.map(b => ({ id: b.id, quantity: b.quantity, expiryDate: b.expiryDate, receivedDate: b.receivedDate, isResolved: b.isResolved, note: b.batchNote })),
      history: moves.map(m => {
        const at = (m.attributes && typeof m.attributes === 'object' ? m.attributes : {}) as Record<string, any>
        return {
          id: m.id,
          at: m.createdAt,
          type: m.movementType,
          quantity: m.quantity,
          person: at.person || null,
          by: at.by || m.employees?.fullName || null,
          reason: m.reason,
          reference: m.reference,
          fromPlace: at.fromPlaceId ? places.get(at.fromPlaceId)?.path || null : null,
          toPlace: at.toPlaceId ? places.get(at.toPlaceId)?.path || null : null,
        }
      }),
    })
  } catch (error) {
    console.error('[home-stock] item detail failed:', error)
    return NextResponse.json({ error: 'Failed to load the item' }, { status: 500 })
  }
}

// MBM-408 PUT /api/home-stock/items/[id]
// Body: { name?, categoryId?, unit?, lowLevel?, value?, serialNumber?, model?, notes? }
// (the place changes through the "move" stock action so it shows in the history)
export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const p = await findItem(id)
    if (!p) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    const a = await getHomeAccess(p.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied
    const body = await request.json()

    const data: any = { updatedAt: new Date() }
    if (body.name !== undefined) {
      const name = String(body.name).trim()
      if (!name) return NextResponse.json({ error: 'Give the item a name' }, { status: 400 })
      data.name = name
    }
    if (body.categoryId !== undefined) {
      const c = await prisma.businessCategories.findFirst({ where: { id: body.categoryId, businessType: HOME_TYPE, OR: [{ businessId: null }, { businessId: p.businessId }] }, select: { id: true } })
      if (!c) return NextResponse.json({ error: 'Pick a category' }, { status: 400 })
      data.categoryId = c.id
    }
    if (body.value !== undefined) {
      const v = body.value === '' || body.value === null ? null : Number(body.value)
      if (v !== null && (isNaN(v) || v < 0)) return NextResponse.json({ error: 'Value must be a positive amount, or blank' }, { status: 400 })
      data.costPrice = v
    }
    if (body.notes !== undefined) data.description = String(body.notes || '').trim() || null
    const attrs = { ...((p.attributes && typeof p.attributes === 'object' ? p.attributes : {}) as Record<string, any>) }
    if (body.unit !== undefined) attrs.unit = String(body.unit || 'pcs').trim() || 'pcs'
    if (body.serialNumber !== undefined) attrs.serialNumber = String(body.serialNumber || '').trim()
    if (body.model !== undefined) attrs.model = String(body.model || '').trim()
    data.attributes = attrs

    await prisma.$transaction(async tx => {
      await tx.businessProducts.update({ where: { id: p.id }, data })
      const v = p.product_variants[0]
      if (body.lowLevel !== undefined && v) {
        await tx.productVariants.update({ where: { id: v.id }, data: { reorderLevel: Math.max(0, Math.floor(Number(body.lowLevel) || 0)), updatedAt: new Date() } })
      }
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[home-stock] edit item failed:', error)
    return NextResponse.json({ error: 'Failed to save the item' }, { status: 500 })
  }
}

// MBM-408 DELETE /api/home-stock/items/[id] — removes the item from the list (kept with its history)
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const p = await findItem(id)
    if (!p) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    const a = await getHomeAccess(p.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied
    await prisma.businessProducts.update({ where: { id: p.id }, data: { isActive: false, updatedAt: new Date() } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[home-stock] remove item failed:', error)
    return NextResponse.json({ error: 'Failed to remove the item' }, { status: 500 })
  }
}
