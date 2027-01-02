import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getHomeAccess, needManage, loadPlaces, placeAndInside, ITEM_INCLUDE, toItem, loadBatches } from '@/lib/home-stock/shared'

type Ctx = { params: Promise<{ id: string }> }

/** The places this one is inside, outermost first (for the path links) */
function ancestors(places: Awaited<ReturnType<typeof loadPlaces>>, id: string) {
  const out: { id: string; name: string }[] = []
  const seen = new Set([id])
  let cur = places.get(id)?.parentId ? places.get(places.get(id)!.parentId!) : undefined
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); out.unshift({ id: cur.id, name: cur.name }); cur = cur.parentId ? places.get(cur.parentId) : undefined }
  return out
}

async function findPlace(id: string) {
  return prisma.businessLocations.findUnique({ where: { id }, select: { id: true, businessId: true, name: true, emoji: true, description: true, parentLocationId: true, locationCode: true, isActive: true } })
}

// MBM-408 GET /api/home-stock/places/[id] — what's kept in this place and in the places inside it
export async function GET(_request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const place = await findPlace(id)
    if (!place) return NextResponse.json({ error: 'Place not found' }, { status: 404 })
    const a = await getHomeAccess(place.businessId)
    if (a instanceof NextResponse) return a
    const places = await loadPlaces(place.businessId)
    const ids = placeAndInside(places, id)
    const products = await prisma.businessProducts.findMany({
      where: { businessId: place.businessId, isActive: true, locationId: { in: Array.from(ids) } },
      include: ITEM_INCLUDE,
      orderBy: { name: 'asc' },
    })
    const batches = await loadBatches(products.map(p => p.product_variants[0]?.id).filter(Boolean) as string[])
    const items = products.map(p => toItem(p, places, batches.get(p.product_variants[0]?.id || '') || []))
    const info = places.get(id)!
    const known = items.filter(i => i.totalValue !== null)
    return NextResponse.json({
      success: true,
      canManage: a.canManage,
      place: { id: place.id, name: place.name, emoji: place.emoji, description: place.description, code: place.locationCode, path: info.path, parentId: place.parentLocationId, isActive: place.isActive },
      parents: ancestors(places, id),
      children: Array.from(places.values()).filter(p => p.parentId === id && p.isActive).map(p => ({ id: p.id, name: p.name, emoji: p.emoji, code: p.code })).sort((x, y) => x.name.localeCompare(y.name)),
      items,
      summary: { items: items.length, value: Math.round(known.reduce((s, i) => s + (i.totalValue || 0), 0) * 100) / 100, valueUnknown: items.length - known.length },
    })
  } catch (error) {
    console.error('[home-stock] place detail failed:', error)
    return NextResponse.json({ error: 'Failed to load the place' }, { status: 500 })
  }
}

// MBM-408 PUT /api/home-stock/places/[id] — Body: { name?, emoji?, parentId?, description? }
export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const place = await findPlace(id)
    if (!place) return NextResponse.json({ error: 'Place not found' }, { status: 404 })
    const a = await getHomeAccess(place.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied
    const body = await request.json()
    const data: any = { updatedAt: new Date() }
    if (body.name !== undefined) {
      const name = String(body.name).trim()
      if (!name) return NextResponse.json({ error: 'Give the place a name' }, { status: 400 })
      data.name = name
    }
    if (body.emoji !== undefined) data.emoji = String(body.emoji || '').trim() || null
    if (body.description !== undefined) data.description = String(body.description || '').trim() || null
    if (body.parentId !== undefined) {
      const parentId = body.parentId || null
      if (parentId) {
        const places = await loadPlaces(place.businessId)
        if (!places.has(parentId)) return NextResponse.json({ error: 'The place it is inside was not found' }, { status: 400 })
        if (placeAndInside(places, id).has(parentId)) return NextResponse.json({ error: 'A place cannot go inside itself' }, { status: 400 })
      }
      data.parentLocationId = parentId
    }
    await prisma.businessLocations.update({ where: { id }, data })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[home-stock] edit place failed:', error)
    return NextResponse.json({ error: 'Failed to save the place' }, { status: 500 })
  }
}

// MBM-408 DELETE /api/home-stock/places/[id] — only an empty place (no items, no places inside)
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const place = await findPlace(id)
    if (!place) return NextResponse.json({ error: 'Place not found' }, { status: 404 })
    const a = await getHomeAccess(place.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied
    const [items, children] = await Promise.all([
      prisma.businessProducts.count({ where: { locationId: id, isActive: true } }),
      prisma.businessLocations.count({ where: { parentLocationId: id, isActive: true } }),
    ])
    if (items || children) return NextResponse.json({ error: 'Move the items and places out of it first' }, { status: 400 })
    await prisma.businessLocations.update({ where: { id }, data: { isActive: false, updatedAt: new Date() } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[home-stock] remove place failed:', error)
    return NextResponse.json({ error: 'Failed to remove the place' }, { status: 500 })
  }
}
