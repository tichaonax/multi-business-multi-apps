import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { prisma } from '@/lib/prisma'
import { HOME_TYPE, getHomeAccess, needManage } from '@/lib/home-stock/shared'

// MBM-408 GET /api/home-stock/categories?businessId= — the shared Home categories plus the household's own
export async function GET(request: NextRequest) {
  try {
    const a = await getHomeAccess(new URL(request.url).searchParams.get('businessId'))
    if (a instanceof NextResponse) return a
    const rows = await prisma.businessCategories.findMany({
      where: { businessType: HOME_TYPE, isActive: true, OR: [{ businessId: null }, { businessId: a.businessId }] },
      select: { id: true, name: true, emoji: true, businessId: true, displayOrder: true },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    })
    return NextResponse.json({ success: true, categories: rows.map(r => ({ id: r.id, name: r.name, emoji: r.emoji, own: !!r.businessId })) })
  } catch (error) {
    console.error('[home-stock] categories failed:', error)
    return NextResponse.json({ error: 'Failed to load categories' }, { status: 500 })
  }
}

// MBM-408 POST /api/home-stock/categories — Body: { businessId, name, emoji? }
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const a = await getHomeAccess(body.businessId)
    if (a instanceof NextResponse) return a
    const denied = needManage(a)
    if (denied) return denied
    const name = String(body.name || '').trim()
    if (!name) return NextResponse.json({ error: 'Give the category a name' }, { status: 400 })
    const existing = await prisma.businessCategories.findFirst({
      where: { businessType: HOME_TYPE, name: { equals: name, mode: 'insensitive' }, OR: [{ businessId: null }, { businessId: a.businessId }] },
      select: { id: true, name: true, emoji: true },
    })
    if (existing) return NextResponse.json({ success: true, category: existing, existed: true })
    const c = await prisma.businessCategories.create({
      data: { id: randomUUID(), businessId: a.businessId, name, emoji: String(body.emoji || '📦').trim() || '📦', businessType: HOME_TYPE, displayOrder: 50, createdBy: a.user.id, updatedAt: new Date() },
      select: { id: true, name: true, emoji: true },
    })
    return NextResponse.json({ success: true, category: c })
  } catch (error) {
    console.error('[home-stock] add category failed:', error)
    return NextResponse.json({ error: 'Failed to add the category' }, { status: 500 })
  }
}
