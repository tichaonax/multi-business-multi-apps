/**
 * MBM-406: the signed-in cashier's sales in this business from the last 30 minutes, newest first, so a free WiFi
 * pass given from the R710 quick-sell can be saved with the sale it came with.
 * GET ?businessId=<id>
 * WiFi-only sales (paid quick-sells, MBM-338) and cancelled sales are left out.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { isSystemAdmin } from '@/lib/permission-utils'

export const dynamic = 'force-dynamic'

const RECENT_ORDER_MINUTES = 30

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const businessId = request.nextUrl.searchParams.get('businessId') || ''
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  if (!isSystemAdmin(user)) {
    const m = await prisma.businessMemberships.findFirst({ where: { businessId, userId: user.id, isActive: true }, select: { id: true } })
    if (!m) return NextResponse.json({ error: 'Access denied to this business' }, { status: 403 })
  }

  const orders = await prisma.businessOrders.findMany({
    where: {
      businessId, createdBy: user.id, status: { not: 'CANCELLED' },
      createdAt: { gte: new Date(Date.now() - RECENT_ORDER_MINUTES * 60000) },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true, orderNumber: true, totalAmount: true, createdAt: true, attributes: true,
      business_customers: { select: { name: true } },
      business_order_items: { select: { quantity: true, attributes: true }, take: 4 },
    },
  })

  return NextResponse.json({
    data: orders.filter(o => !(o.attributes as any)?.directWifiSale).slice(0, 8).map(o => ({
      id: o.id, orderNumber: o.orderNumber, total: Number(o.totalAmount), createdAt: o.createdAt,
      customer: o.business_customers?.name || null,
      items: o.business_order_items
        .filter(i => !(i.attributes as any)?.r710Token && !(i.attributes as any)?.wifiToken)
        .map(i => `${Number(i.quantity)}× ${(i.attributes as any)?.productName || 'item'}`),
    })),
  })
}
