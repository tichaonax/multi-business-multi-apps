import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { prisma } from '@/lib/prisma'
import { getHomeAccess, needManage, loadPlaces, placeAndInside } from '@/lib/home-stock/shared'

// MBM-408 GET /api/home-stock/places?businessId= — every place with its path and how many items are kept there
export async function GET(request: NextRequest) {
  try {
    const a = await getHomeAccess(new URL(request.url).searchParams.get('businessId'))
    if (a instanceof NextResponse) return a
    const places = await loadPlaces(a.businessId)
    const counts = await prisma.businessProducts.groupBy({
      by: ['locationId'],
      where: { businessId: a.businessId, isActive: true, locationId: { not: null } },
      _count: { _all: true },
    })
    const direct = new Map(counts.map(c => [c.locationId as string, c._count._all]))
    const list = Array.from(places.values())
      .filter(p => p.isActive)
      .map(p => {
        let inside = 0
        for (const id of placeAndInside(places, p.id)) inside += direct.get(id) || 0
        return { id: p.id, name: p.name, emoji: p.emoji, parentId: p.parentId, code: p.code, path: p.path, depth: p.names.length - 1, items: direct.get(p.id) || 0, itemsInside: inside }
      })
      .sort((x, y) => x.path.localeCompare(y.path))
    const unplaced = await prisma.businessProducts.count({ where: { businessId: a.businessId, isActive: true, locationId: null } })
    return NextResponse.json({ success: true, canManage: a.canManage, places: list, unplaced })
  } catch (error) {
    console.error('[home-stock] places failed:', error)
    return NextResponse.json({ error: 'Failed to load places' }, { status: 500 })
  }
}

// MBM-408 POST /api/home-stock/places — Body: { businessId, name, emoji?, parentId?, description? }
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const a = await getHomeAccess(body.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied
    const name = String(body.name || '').trim()
    if (!name) return NextResponse.json({ error: 'Give the place a name' }, { status: 400 })
    const parentId = body.parentId || null
    if (parentId) {
      const parent = await prisma.businessLocations.findFirst({ where: { id: parentId, businessId: a.businessId }, select: { id: true } })
      if (!parent) return NextResponse.json({ error: 'The place it is inside was not found' }, { status: 400 })
    }
    const same = await prisma.businessLocations.findFirst({
      where: { businessId: a.businessId, isActive: true, parentLocationId: parentId, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    })
    if (same) return NextResponse.json({ error: `There is already a place called "${name}" there` }, { status: 409 })

    // Next free code P-001, P-002, … (unique per business)
    const codes = await prisma.businessLocations.findMany({ where: { businessId: a.businessId }, select: { locationCode: true } })
    const used = new Set(codes.map(c => c.locationCode))
    let n = codes.length + 1
    let code = ''
    do { code = 'P-' + String(n++).padStart(3, '0') } while (used.has(code))

    const place = await prisma.businessLocations.create({
      data: {
        id: randomUUID(), businessId: a.businessId, locationCode: code, name,
        emoji: String(body.emoji || '').trim() || null,
        description: String(body.description || '').trim() || null,
        locationType: 'HOME_PLACE', parentLocationId: parentId, isActive: true, updatedAt: new Date(),
      },
      select: { id: true, name: true, locationCode: true },
    })
    return NextResponse.json({ success: true, place })
  } catch (error) {
    console.error('[home-stock] add place failed:', error)
    return NextResponse.json({ error: 'Failed to add the place' }, { status: 500 })
  }
}
