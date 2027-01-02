import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { prisma } from '@/lib/prisma'
import {
  HOME_TYPE, getHomeAccess, needManage, loadPlaces, placeAndInside, ITEM_INCLUDE, toItem, loadBatches,
  employeeIdOf, parseDateOnly,
} from '@/lib/home-stock/shared'

// MBM-408 GET /api/home-stock/items?businessId=&search=&categoryId=&placeId=&show=all|low|expiring
// Search matches the item name, serial/model, notes, category and the place names.
export async function GET(request: NextRequest) {
  try {
    const sp = new URL(request.url).searchParams
    const a = await getHomeAccess(sp.get('businessId'))
    if (a instanceof NextResponse) return a
    const search = (sp.get('search') || '').trim().toLowerCase()
    const categoryId = sp.get('categoryId') || ''
    const placeId = sp.get('placeId') || ''
    const show = sp.get('show') || 'all'

    const places = await loadPlaces(a.businessId)
    const products = await prisma.businessProducts.findMany({
      where: {
        businessId: a.businessId,
        isActive: true,
        ...(categoryId ? { categoryId } : {}),
        ...(placeId ? { locationId: { in: Array.from(placeAndInside(places, placeId)) } } : {}),
      },
      include: ITEM_INCLUDE,
      orderBy: { name: 'asc' },
    })
    const batches = await loadBatches(products.map(p => p.product_variants[0]?.id).filter(Boolean) as string[])
    let items = products.map(p => toItem(p, places, batches.get(p.product_variants[0]?.id || '') || []))

    if (search) {
      const words = search.split(/\s+/).filter(Boolean)
      items = items.filter(i => {
        const hay = [i.name, i.serialNumber, i.model, i.notes, i.category?.name, i.placePath].join(' ').toLowerCase()
        return words.every(w => hay.includes(w))
      })
    }
    if (show === 'low') items = items.filter(i => i.isLow)
    if (show === 'expiring') items = items.filter(i => i.expiredQty > 0 || i.expiringQty > 0)

    const known = items.filter(i => i.totalValue !== null)
    return NextResponse.json({
      success: true,
      canManage: a.canManage,
      items,
      summary: {
        items: items.length,
        low: items.filter(i => i.isLow).length,
        expiring: items.filter(i => i.expiredQty > 0 || i.expiringQty > 0).length,
        value: Math.round(known.reduce((s, i) => s + (i.totalValue || 0), 0) * 100) / 100,
        valueUnknown: items.length - known.length,
      },
    })
  } catch (error) {
    console.error('[home-stock] list items failed:', error)
    return NextResponse.json({ error: 'Failed to load items' }, { status: 500 })
  }
}

// MBM-408 POST /api/home-stock/items
// Body: { businessId, name, categoryId, unit?, quantity?, placeId?, lowLevel?, value?, serialNumber?, model?, notes?, expiryDate? }
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const a = await getHomeAccess(body.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied

    const name = String(body.name || '').trim()
    if (!name) return NextResponse.json({ error: 'Give the item a name' }, { status: 400 })
    const category = body.categoryId
      ? await prisma.businessCategories.findFirst({ where: { id: body.categoryId, businessType: HOME_TYPE, OR: [{ businessId: null }, { businessId: a.businessId }] }, select: { id: true } })
      : null
    if (!category) return NextResponse.json({ error: 'Pick a category' }, { status: 400 })
    if (body.placeId) {
      const place = await prisma.businessLocations.findFirst({ where: { id: body.placeId, businessId: a.businessId }, select: { id: true } })
      if (!place) return NextResponse.json({ error: 'That place was not found' }, { status: 400 })
    }
    const quantity = Math.max(0, Math.floor(Number(body.quantity) || 0))
    const lowLevel = Math.max(0, Math.floor(Number(body.lowLevel) || 0))
    const value = body.value === '' || body.value === null || body.value === undefined ? null : Number(body.value)
    if (value !== null && (isNaN(value) || value < 0)) return NextResponse.json({ error: 'Value must be a positive amount, or blank' }, { status: 400 })
    const expiryDate = body.expiryDate ? parseDateOnly(body.expiryDate) : null
    if (body.expiryDate && !expiryDate) return NextResponse.json({ error: 'Expiry date is not valid' }, { status: 400 })

    const duplicate = await prisma.businessProducts.findFirst({
      where: { businessId: a.businessId, isActive: true, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    })
    if (duplicate && !body.confirmDuplicate) {
      return NextResponse.json({ error: `You already have an item called "${name}". Add stock to it instead, or save anyway.`, existingId: duplicate.id, duplicate: true }, { status: 409 })
    }

    const employeeId = await employeeIdOf(a.user.id)
    const sku = 'HOME-' + randomUUID().slice(0, 8).toUpperCase()
    const now = new Date()
    const result = await prisma.$transaction(async tx => {
      const product = await tx.businessProducts.create({
        data: {
          id: randomUUID(),
          businessId: a.businessId,
          name,
          description: String(body.notes || '').trim() || null,
          sku,
          categoryId: category.id,
          locationId: body.placeId || null,
          productType: 'PHYSICAL',
          basePrice: 0, // not for sale: never shown
          costPrice: value,
          businessType: HOME_TYPE,
          isInventoryTracked: true,
          attributes: {
            unit: String(body.unit || 'pcs').trim() || 'pcs',
            ...(body.serialNumber ? { serialNumber: String(body.serialNumber).trim() } : {}),
            ...(body.model ? { model: String(body.model).trim() } : {}),
          },
          updatedAt: now,
        },
      })
      const variant = await tx.productVariants.create({
        data: { id: randomUUID(), productId: product.id, sku, price: 0, stockQuantity: quantity, reorderLevel: lowLevel, updatedAt: now },
      })
      if (quantity > 0) {
        await tx.businessStockMovements.create({
          data: {
            businessId: a.businessId, businessProductId: product.id, productVariantId: variant.id,
            movementType: 'PURCHASE_RECEIVED', quantity, unitCost: value, reference: 'First stock',
            employeeId, businessType: HOME_TYPE,
            attributes: { by: a.user.name || a.user.email || null, ...(body.placeId ? { placeId: body.placeId } : {}) },
          },
        })
        if (expiryDate) {
          await tx.itemExpiryBatch.create({
            data: { businessId: a.businessId, productVariantId: variant.id, quantity, expiryDate, createdBy: a.user.id },
          })
        }
      }
      return product
    })
    return NextResponse.json({ success: true, id: result.id })
  } catch (error) {
    console.error('[home-stock] create item failed:', error)
    return NextResponse.json({ error: 'Failed to add the item' }, { status: 500 })
  }
}
