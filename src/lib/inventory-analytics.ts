// MBM-375 (from MBM-370): Inventory → Analytics reports for any business:
// stock and sales grouped by category, size, colour, season, brand, markdown,
// sustainability (clothing) or, for shrinkage, stock lost by reason.
//
// Everything sold or stocked is one "thing": a product variant, a product, an
// inventory (barcode) item or a bale (clothing). Each report puts a thing in a
// group; what has no such detail goes in "Not set", so the report says plainly
// how much is missing. Read-only. Used by /api/inventory/[businessId]/analytics
// and the older /api/clothing/[businessId]/analytics address.
import { NextRequest, NextResponse } from 'next/server'
import { getServerUser } from '@/lib/get-server-user'
import { prisma } from '@/lib/prisma'
import { analyticsReportsFor, type AnalyticsReport as Report } from '@/lib/inventory-analytics-reports'

const NOT_SET = 'Not set'
const MAX_ITEMS_PER_GROUP = 200

const MAIN_IMAGE = {
  orderBy: [{ isPrimary: 'desc' as const }, { sortOrder: 'asc' as const }],
  take: 1,
  select: { images: { select: { id: true, thumbnailImageId: true } } },
}
const imageUrl = (img?: { id: string; thumbnailImageId: string | null } | null) =>
  img ? `/api/images/${img.thumbnailImageId || img.id}` : null

type Attrs = Record<string, unknown>
const obj = (v: unknown): Attrs => (v && typeof v === 'object' && !Array.isArray(v) ? v as Attrs : {})
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
/** A single value, or a one-value list ("sizes": ["M"]) */
const one = (v: unknown) => str(v) ?? (Array.isArray(v) && v.length === 1 ? str(v[0]) : null)
const SIZE_IN_NAME = /\b(XXS|XS|S|M|L|XL|XXL|XXXL|\d{1,2}XL|Size\s+\d+)\b/i
const title = (s: string) => s.length <= 4 ? s.toUpperCase() : s[0].toUpperCase() + s.slice(1).toLowerCase()

// shrinkage: which stock movements are losses, and what to call them
const LOSS_TYPES = ['DAMAGE', 'THEFT', 'EXPIRED', 'ADJUSTMENT'] as const
const LOSS_LABEL: Record<string, string> = { DAMAGE: 'Damaged', THEFT: 'Theft', EXPIRED: 'Expired', ADJUSTMENT: 'Stock count short' }

interface Thing {
  key: string
  name: string
  sku: string | null
  thumbnailUrl: string | null
  kind: 'variant' | 'product' | 'item' | 'bale'
  attrs: Attrs[]          // most specific first (sale line, variant, product)
  variantName?: string | null
  category?: string | null
  brand?: string | null
  condition?: string | null
  promoFrom?: Date | null
  promoTo?: Date | null
  price: number
  cost: number
  regularPrice: number    // highest known regular price (original price / price history)
  discountPercent: number
  stockUnits: number
  stockValue: number
  unitsSold: number
  revenue: number
  discountGiven: number
}

function groupOf(report: Report, t: Thing, from: Date, to: Date, lineAttrs?: Attrs): string {
  const attrs = lineAttrs ? [lineAttrs, ...t.attrs] : t.attrs
  const first = (...keys: string[]) => {
    for (const a of attrs) for (const k of keys) { const v = one(a[k]); if (v) return v }
    return null
  }
  switch (report) {
    case 'category':
      return t.category || NOT_SET
    case 'size': {
      const s = first('size', 'Size', 'sizes')
      if (s) return title(s)
      const m = t.variantName?.match(SIZE_IN_NAME)
      return m ? title(m[1]) : NOT_SET
    }
    case 'color': {
      const c = first('color', 'colour', 'Color', 'colors', 'colours')
      return c ? title(c) : NOT_SET
    }
    case 'season': {
      const s = first('season', 'Season')
      if (s) return title(s)
      if (t.promoFrom && t.promoTo && t.promoFrom <= to && t.promoTo >= from) return 'On promotion'
      return NOT_SET
    }
    case 'brand':
      return t.brand || NOT_SET
    case 'markdown': {
      const pct = markdownPct(t)
      if (pct <= 0) return 'Full price'
      if (pct < 25) return '1–24% off'
      if (pct < 50) return '25–49% off'
      return '50% or more off'
    }
    case 'sustainability':
      if (t.kind === 'bale') return 'Second-hand (bales)'
      if (t.condition === 'USED') return 'Second-hand (used items)'
      if (t.condition === 'NEW') return 'New'
      return NOT_SET
    case 'shrinkage':
      return NOT_SET // grouped by movement reason, not by the thing
  }
}
const markdownPct = (t: Thing) => {
  if (t.discountPercent > 0) return t.discountPercent
  return t.regularPrice > t.price && t.regularPrice > 0 ? ((t.regularPrice - t.price) / t.regularPrice) * 100 : 0
}
const ORDER: Partial<Record<Report, string[]>> = {
  markdown: ['50% or more off', '25–49% off', '1–24% off', 'Full price'],
  sustainability: ['Second-hand (bales)', 'Second-hand (used items)', 'New'],
}

export async function inventoryAnalyticsGET(request: NextRequest, { params }: { params: Promise<{ businessId: string }> }) {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { businessId } = await params
    if (user.role !== 'admin') {
      const m = await prisma.businessMemberships.findFirst({ where: { userId: user.id, businessId, isActive: true }, select: { id: true } })
      if (!m) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const business = await prisma.businesses.findUnique({ where: { id: businessId }, select: { type: true } })
    if (!business) return NextResponse.json({ error: 'Business not found' }, { status: 404 })
    const available = analyticsReportsFor(business.type)
    const isClothing = business.type === 'clothing'

    const sp = new URL(request.url).searchParams
    const report = sp.get('report') as Report
    if (!available.includes(report)) return NextResponse.json({ error: 'This report is not available for this business', available }, { status: 400 })
    const from = new Date(sp.get('start') || '')
    const to = new Date(sp.get('end') || '')
    if (isNaN(+from) || isNaN(+to)) return NextResponse.json({ error: 'start and end are required' }, { status: 400 })

    // ── Stock: products and their variants, inventory items, bales (clothing)
    const [products, items, bales, history] = await Promise.all([
      prisma.businessProducts.findMany({
        where: { businessId, isActive: true },
        select: {
          id: true, name: true, sku: true, attributes: true, condition: true, basePrice: true, costPrice: true, originalPrice: true,
          discountPercent: true, promotionStartDate: true, promotionEndDate: true,
          business_brands: { select: { name: true } },
          business_categories: { select: { name: true } },
          product_images: MAIN_IMAGE,
          product_variants: {
            where: { isActive: true },
            select: { id: true, name: true, sku: true, attributes: true, price: true, originalPrice: true, discountPercent: true, stockQuantity: true },
          },
        },
      }),
      prisma.barcodeInventoryItems.findMany({
        where: { businessId, isActive: true },
        select: {
          id: true, name: true, sku: true, barcodeData: true, sellingPrice: true, costPrice: true, stockQuantity: true, category: true,
          business_category: { select: { name: true } },
          image: { select: { id: true, thumbnailImageId: true } },
        },
      }),
      isClothing
        ? prisma.clothingBales.findMany({
            where: { businessId },
            select: { id: true, batchNumber: true, sku: true, unitPrice: true, remainingCount: true, isActive: true, category: { select: { name: true } } },
          })
        : Promise.resolve([]),
      // the highest earlier selling price of each product/variant/item: its regular price
      prisma.productPriceHistory.groupBy({
        by: ['productRefId'],
        where: { businessId, priceType: 'SELLING' },
        _max: { oldPrice: true },
      }),
    ])
    const regularOf = new Map(history.map(h => [h.productRefId, Number(h._max.oldPrice) || 0]))

    const things = new Map<string, Thing>()
    const firstVariantOf = new Map(products.filter(p => p.product_variants.length).map(p => [p.id, `v:${p.product_variants[0].id}`]))
    const blank = { unitsSold: 0, revenue: 0, discountGiven: 0 }
    for (const p of products) {
      const pAttrs = obj(p.attributes)
      const base = {
        brand: p.business_brands?.name ?? null, condition: p.condition ?? null,
        category: p.business_categories?.name ?? null,
        promoFrom: p.promotionStartDate, promoTo: p.promotionEndDate,
        thumbnailUrl: imageUrl(p.product_images[0]?.images),
      }
      if (p.product_variants.length === 0) {
        const price = Number(p.basePrice) || 0
        things.set(`p:${p.id}`, {
          ...base, ...blank, key: `p:${p.id}`, name: p.name, sku: p.sku, kind: 'product', attrs: [pAttrs],
          price, cost: Number(p.costPrice) || 0, regularPrice: Math.max(Number(p.originalPrice) || 0, regularOf.get(p.id) || 0),
          discountPercent: Number(p.discountPercent) || 0, stockUnits: 0, stockValue: 0,
        })
      }
      for (const v of p.product_variants) {
        const price = Number(v.price) || Number(p.basePrice) || 0
        const stock = Math.max(0, Number(v.stockQuantity) || 0)
        things.set(`v:${v.id}`, {
          ...base, ...blank, key: `v:${v.id}`, name: v.name && v.name !== p.name ? `${p.name} (${v.name})` : p.name,
          sku: v.sku || p.sku, kind: 'variant', attrs: [obj(v.attributes), pAttrs], variantName: v.name,
          price, cost: Number(p.costPrice) || 0,
          regularPrice: Math.max(Number(v.originalPrice) || 0, Number(p.originalPrice) || 0, regularOf.get(v.id) || 0, regularOf.get(p.id) || 0),
          discountPercent: Number(v.discountPercent) || Number(p.discountPercent) || 0,
          stockUnits: stock, stockValue: stock * price,
        })
      }
    }
    for (const i of items) {
      const price = Number(i.sellingPrice) || 0
      const stock = Math.max(0, i.stockQuantity || 0)
      things.set(`i:${i.id}`, {
        ...blank, key: `i:${i.id}`, name: i.name, sku: i.sku || i.barcodeData, kind: 'item', attrs: [],
        category: i.business_category?.name || str(i.category),
        thumbnailUrl: imageUrl(i.image), price, cost: Number(i.costPrice) || 0, regularPrice: regularOf.get(i.id) || 0, discountPercent: 0,
        stockUnits: stock, stockValue: stock * price,
      })
    }
    for (const b of bales) {
      const price = Number(b.unitPrice) || 0
      const stock = b.isActive ? Math.max(0, b.remainingCount || 0) : 0
      things.set(`b:${b.id}`, {
        ...blank, key: `b:${b.id}`, name: `${b.category?.name || 'Bale'} — ${b.batchNumber}`, sku: b.sku, kind: 'bale', attrs: [],
        category: b.category?.name ? `Bales: ${b.category.name}` : 'Bales',
        thumbnailUrl: null, price, cost: 0, regularPrice: 0, discountPercent: 0, stockUnits: stock, stockValue: stock * price,
      })
    }

    // ── Sales in the range (as Item Sales: not cancelled, backdated entries by their date)
    const lines = await prisma.businessOrderItems.findMany({
      where: {
        business_orders: {
          businessId, status: { not: 'CANCELLED' },
          OR: [
            { transactionDate: { gte: from, lte: to } },
            { transactionDate: null, createdAt: { gte: from, lte: to } },
          ],
        },
      },
      select: { productVariantId: true, quantity: true, unitPrice: true, totalPrice: true, discountAmount: true, attributes: true },
    })

    type Acc = { label: string; stockUnits: number; stockValue: number; unitsSold: number; revenue: number; discountGiven: number; things: Map<string, Thing & { gUnits: number; gRevenue: number; gStock: number }> }
    const groups = new Map<string, Acc>()
    const acc = (label: string) => {
      let g = groups.get(label)
      if (!g) groups.set(label, g = { label, stockUnits: 0, stockValue: 0, unitsSold: 0, revenue: 0, discountGiven: 0, things: new Map() })
      return g
    }
    const addThing = (g: Acc, t: Thing) => {
      let e = g.things.get(t.key)
      if (!e) g.things.set(t.key, e = { ...t, gUnits: 0, gRevenue: 0, gStock: 0 })
      return e
    }
    let otherSalesUnits = 0, otherSalesRevenue = 0, tillDiscountLines = 0, salesRevenue = 0

    for (const l of lines) {
      const a = obj(l.attributes)
      if (a.isWiFiToken || a.r710Token || a.wifiToken) continue // WiFi passes aren't stock
      const qty = Number(l.quantity) || 0
      const revenue = Number(l.totalPrice) || 0
      salesRevenue += revenue
      if (report === 'shrinkage') continue // only the sales total is needed
      const key = l.productVariantId ? `v:${l.productVariantId}`
        : str(a.inventoryItemId) ? `i:${a.inventoryItemId}`
        : str(a.baleId) ? `b:${a.baleId}`
        : str(a.productId) ? `p:${a.productId}` : null
      const discount = Number(l.discountAmount) || 0
      if (discount > 0) tillDiscountLines++
      // a product sold without a variant: use its first variant's details
      const t = key ? things.get(key) ?? (key.startsWith('p:') ? things.get(firstVariantOf.get(key.slice(2)) || '') : undefined) : undefined
      if (!t) { otherSalesUnits += qty; otherSalesRevenue += revenue; continue }
      // a line sold below its regular price counts as marked down for that line
      const lineThing = report === 'markdown' && qty > 0 && t.regularPrice > 0 && Number(l.unitPrice) < t.regularPrice
        ? { ...t, price: Number(l.unitPrice), discountPercent: 0 }
        : report === 'markdown' && discount > 0
          ? { ...t, discountPercent: (discount / (revenue + discount)) * 100 }
          : t
      const g = acc(groupOf(report, lineThing, from, to, a))
      g.unitsSold += qty; g.revenue += revenue; g.discountGiven += discount
      const e = addThing(g, t); e.gUnits += qty; e.gRevenue += revenue
      t.unitsSold += qty; t.revenue += revenue
    }

    let lossLines = 0
    if (report === 'shrinkage') {
      // ── Stock lost in the range: units and value (cost where known, else selling price)
      const moves = await prisma.businessStockMovements.findMany({
        where: { businessId, movementType: { in: [...LOSS_TYPES] }, createdAt: { gte: from, lte: to } },
        select: { movementType: true, quantity: true, unitCost: true, productVariantId: true, barcodeInventoryItemId: true, businessProductId: true },
      })
      for (const m of moves) {
        const qty = Number(m.quantity) || 0
        if (m.movementType === 'ADJUSTMENT' && qty >= 0) continue // counts that came up over aren't losses
        const units = Math.abs(qty)
        if (!units) continue
        const key = m.productVariantId ? `v:${m.productVariantId}`
          : m.barcodeInventoryItemId ? `i:${m.barcodeInventoryItemId}`
          : m.businessProductId ? (firstVariantOf.get(m.businessProductId) || `p:${m.businessProductId}`) : null
        const t = key ? things.get(key) : undefined
        const unitValue = Number(m.unitCost) || t?.cost || t?.price || 0
        const g = acc(LOSS_LABEL[m.movementType] || m.movementType)
        g.unitsSold += units; g.revenue += units * unitValue
        lossLines++
        if (t) {
          const e = addThing(g, t); e.gUnits += units; e.gRevenue += units * unitValue
          e.gStock = t.stockUnits
        }
      }
      for (const g of groups.values()) for (const e of g.things.values()) { g.stockUnits += e.stockUnits; g.stockValue += e.stockValue }
    } else {
      for (const t of things.values()) {
        if (t.stockUnits <= 0) continue
        const g = acc(groupOf(report, t, from, to))
        g.stockUnits += t.stockUnits; g.stockValue += t.stockValue
        const e = addThing(g, t); e.gStock += t.stockUnits
      }
    }

    // price drops in the range (markdown summary)
    const priceDrops = report === 'markdown'
      ? (await prisma.productPriceHistory.findMany({
          where: { businessId, priceType: 'SELLING', createdAt: { gte: from, lte: to } },
          select: { oldPrice: true, newPrice: true },
        })).filter(h => h.oldPrice != null && Number(h.newPrice) < Number(h.oldPrice)).length
      : undefined

    const totalRevenue = [...groups.values()].reduce((s, g) => s + g.revenue, 0)
    const totalStockValue = [...groups.values()].reduce((s, g) => s + g.stockValue, 0)
    const order = ORDER[report] || []
    const rank = (l: string) => l === NOT_SET ? 1e9 : order.includes(l) ? order.indexOf(l) : 1e6
    const list = [...groups.values()]
      .sort((a, b) => rank(a.label) - rank(b.label) || b.revenue - a.revenue || b.stockValue - a.stockValue || a.label.localeCompare(b.label))
      .map(g => ({
        label: g.label,
        isNotSet: g.label === NOT_SET,
        stockUnits: g.stockUnits,
        stockValue: g.stockValue,
        unitsSold: g.unitsSold,
        revenue: g.revenue,
        discountGiven: g.discountGiven,
        salesShare: totalRevenue > 0 ? g.revenue / totalRevenue : 0,
        stockShare: totalStockValue > 0 ? g.stockValue / totalStockValue : 0,
        itemCount: g.things.size,
        items: [...g.things.values()]
          .sort((a, b) => b.gRevenue - a.gRevenue || b.gStock - a.gStock || a.name.localeCompare(b.name))
          .slice(0, MAX_ITEMS_PER_GROUP)
          .map(e => ({ key: e.key, name: e.name, sku: e.sku, kind: e.kind, thumbnailUrl: e.thumbnailUrl, unitsSold: e.gUnits, revenue: e.gRevenue, stock: e.gStock, price: e.price, markdownPct: Math.round(markdownPct(e)) })),
      }))

    const notSet = groups.get(NOT_SET)
    return NextResponse.json({
      success: true,
      report,
      available,
      groups: list,
      summary: {
        groups: list.filter(g => !g.isNotSet).length,
        unitsSold: list.reduce((s, g) => s + g.unitsSold, 0),
        revenue: totalRevenue,
        stockUnits: list.reduce((s, g) => s + g.stockUnits, 0),
        stockValue: totalStockValue,
        notSetSalesShare: notSet && totalRevenue > 0 ? notSet.revenue / totalRevenue : 0,
        notSetStockShare: notSet && totalStockValue > 0 ? notSet.stockValue / totalStockValue : 0,
        otherSalesUnits, otherSalesRevenue, // lines no longer linked to an item
        tillDiscountLines,
        priceDrops,
        salesRevenue, // all sales in the period (shrinkage compares losses to it)
        lossLines,
      },
    })
  } catch (error) {
    console.error('Inventory analytics error:', error)
    return NextResponse.json({ error: 'Failed to build the report' }, { status: 500 })
  }
}
