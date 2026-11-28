import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'

interface InventoryAlert {
  id: string
  businessId: string
  alertType: 'low_stock' | 'out_of_stock' | 'expiring_soon' | 'expired' | 'overstock' | 'price_change'
  priority: 'critical' | 'high' | 'medium' | 'low'
  itemId: string
  itemName: string
  itemSku: string
  thumbnailUrl?: string | null // MBM-369
  category: string
  currentStock: number
  threshold?: number
  unit: string
  message: string
  actionRequired: string
  value?: number
  expirationDate?: string
  daysUntilExpiration?: number
  isAcknowledged: boolean
  acknowledgedBy?: string
  acknowledgedAt?: string
  createdAt: string
  updatedAt: string
}


// MBM-369: a product's main image, the smaller thumbnail when one was made
const MAIN_IMAGE = {
  orderBy: [{ isPrimary: 'desc' as const }, { sortOrder: 'asc' as const }],
  take: 1,
  select: { images: { select: { id: true, thumbnailImageId: true } } },
}
const imageUrl = (img?: { id: string; thumbnailImageId: string | null } | null) =>
  img ? `/api/images/${img.thumbnailImageId || img.id}` : null

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ businessId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { businessId } = await params
    const { searchParams } = new URL(request.url)

    // Query parameters
    const alertType = searchParams.get('alertType')
    const priority = searchParams.get('priority')
    const acknowledged = searchParams.get('acknowledged')
    const category = searchParams.get('category')
    const page = parseInt(searchParams.get('page') || '1')
    const limit = parseInt(searchParams.get('limit') || '50')

    // Generate real alerts based on actual inventory levels
    let alerts: InventoryAlert[] = []

    try {
      // Get products with their variants to check actual stock levels.
      // Only alert on products that have inventory tracking explicitly enabled —
      // items without tracking (isInventoryTracked: false, the default) have no
      // meaningful stock level to alert on (e.g. seeded/demo items, menu items).
      const products = await prisma.businessProducts.findMany({
        where: {
          businessId,
          isActive: true,
          isInventoryTracked: true
        },
        include: {
          product_variants: true,
          product_images: MAIN_IMAGE,
          business_categories: {
            select: { name: true }
          }
        }
      })

      // Generate real alerts based on actual stock levels
      for (const product of products) {
        for (const variant of product.product_variants) {
          const stockQuantity = Number(variant.stockQuantity) || 0
          const reorderLevel = Number(variant.reorderLevel) || 5
          const variantPrice = Number(variant.price) || 0

          // Out of stock alert
          if (stockQuantity === 0) {
            alerts.push({
              id: `alert-${variant.id}-out-of-stock`,
              businessId,
              alertType: 'out_of_stock',
              priority: 'critical',
              itemId: product.id,
              itemName: product.name,
              itemSku: variant.sku || product.sku || '',
              thumbnailUrl: imageUrl(product.product_images?.[0]?.images),
              category: product.business_categories?.name || 'Uncategorized',
              currentStock: stockQuantity,
              threshold: reorderLevel,
              unit: 'units',
              message: `${product.name} is out of stock`,
              actionRequired: 'Reorder immediately',
              value: variantPrice * reorderLevel,
              isAcknowledged: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            })
          }
          // Low stock alert (stock is above 0 but below reorder level)
          else if (stockQuantity > 0 && stockQuantity <= reorderLevel) {
            alerts.push({
              id: `alert-${variant.id}-low-stock`,
              businessId,
              alertType: 'low_stock',
              priority: 'high',
              itemId: product.id,
              itemName: product.name,
              itemSku: variant.sku || product.sku || '',
              thumbnailUrl: imageUrl(product.product_images?.[0]?.images),
              category: product.business_categories?.name || 'Uncategorized',
              currentStock: stockQuantity,
              threshold: reorderLevel,
              unit: 'units',
              message: `${product.name} stock is running low (${stockQuantity} remaining)`,
              actionRequired: 'Consider reordering soon',
              value: variantPrice * (reorderLevel - stockQuantity),
              isAcknowledged: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            })
          }
        }
      }
    } catch (dbError) {
      console.error('Database query failed for alerts:', dbError)
      alerts = []
    }

    // MBM-371: acknowledged — while stock is no higher than when acknowledged
    // (restocked since → it alerts again the next time it runs low)
    if (alerts.length) {
      const acks = await prisma.inventoryAlertAcknowledgements.findMany({
        where: { businessId, alertKey: { in: alerts.map(a => a.id) } },
      })
      if (acks.length) {
        const userIds = [...new Set(acks.map(a => a.acknowledgedBy))]
        const users = await prisma.users.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        const nameOf = new Map(users.map(u => [u.id, u.name]))
        const byKey = new Map(acks.map(a => [a.alertKey, a]))
        for (const alert of alerts) {
          const ack = byKey.get(alert.id)
          if (ack && alert.currentStock <= ack.stockAtAck) {
            alert.isAcknowledged = true
            alert.acknowledgedBy = nameOf.get(ack.acknowledgedBy) || 'Unknown'
            alert.acknowledgedAt = ack.acknowledgedAt.toISOString()
          }
        }
      }
    }

    // Apply filters
    if (alertType) {
      alerts = alerts.filter(alert => alert.alertType === alertType)
    }

    if (priority) {
      alerts = alerts.filter(alert => alert.priority === priority)
    }

    if (acknowledged !== null) {
      const isAcknowledged = acknowledged === 'true'
      alerts = alerts.filter(alert => alert.isAcknowledged === isAcknowledged)
    }

    if (category) {
      alerts = alerts.filter(alert =>
        alert.category.toLowerCase().includes(category.toLowerCase())
      )
    }

    // Sort by priority (critical first) then by creation date (newest first)
    const priorityOrder = { critical: 4, high: 3, medium: 2, low: 1 }
    alerts.sort((a, b) => {
      const priorityDiff = priorityOrder[b.priority] - priorityOrder[a.priority]
      if (priorityDiff !== 0) return priorityDiff
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    })

    // Pagination
    const startIndex = (page - 1) * limit
    const endIndex = startIndex + limit
    const paginatedAlerts = alerts.slice(startIndex, endIndex)

    // Expiry batch counts (from item_expiry_batches)
    const now = new Date()
    const warningCutoff = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
    const [expiredBatchCount, nearExpiryBatchCount] = await Promise.all([
      prisma.itemExpiryBatch.count({
        where: { businessId, isResolved: false, expiryDate: { not: null, lt: now } },
      }),
      prisma.itemExpiryBatch.count({
        where: { businessId, isResolved: false, expiryDate: { gte: now, lte: warningCutoff } },
      }),
    ])

    // Calculate summary statistics
    const summary = {
      total: alerts.length,
      unacknowledged: alerts.filter(a => !a.isAcknowledged).length,
      expiryAlerts: {
        expiredCount: expiredBatchCount,
        nearExpiryCount: nearExpiryBatchCount,
      },
      byPriority: {
        critical: alerts.filter(a => a.priority === 'critical').length,
        high: alerts.filter(a => a.priority === 'high').length,
        medium: alerts.filter(a => a.priority === 'medium').length,
        low: alerts.filter(a => a.priority === 'low').length
      },
      byType: {
        lowStock: alerts.filter(a => a.alertType === 'low_stock').length,
        outOfStock: alerts.filter(a => a.alertType === 'out_of_stock').length,
        expiringSoon: alerts.filter(a => a.alertType === 'expiring_soon').length,
        expired: alerts.filter(a => a.alertType === 'expired').length,
        overstock: alerts.filter(a => a.alertType === 'overstock').length,
        priceChange: alerts.filter(a => a.alertType === 'price_change').length
      },
      totalValue: alerts
        .filter(a => a.value)
        .reduce((sum, a) => sum + (a.value || 0), 0)
    }

    return NextResponse.json({
      alerts: paginatedAlerts,
      pagination: {
        page,
        limit,
        total: alerts.length,
        totalPages: Math.ceil(alerts.length / limit)
      },
      summary,
      filters: {
        alertType,
        priority,
        acknowledged,
        category
      }
    })

  } catch (error) {
    console.error('Error fetching inventory alerts:', error)
    // For businesses with no inventory, return empty gracefully
    return NextResponse.json({
      alerts: [],
      pagination: {
        page: 1,
        limit: 50,
        total: 0,
        totalPages: 0
      },
      summary: {
        total: 0,
        unacknowledged: 0,
        expiryAlerts: { expiredCount: 0, nearExpiryCount: 0 },
        byPriority: {
          critical: 0,
          high: 0,
          medium: 0,
          low: 0
        },
        byType: {
          lowStock: 0,
          outOfStock: 0,
          expiringSoon: 0,
          expired: 0,
          overstock: 0,
          priceChange: 0
        },
        totalValue: 0
      },
      filters: {}
    })
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ businessId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { businessId } = await params
    const body = await request.json()

    // For acknowledging alerts
    if (body.action === 'acknowledge') {
      const { alertIds } = body

      if (!alertIds || !Array.isArray(alertIds)) {
        return NextResponse.json(
          { error: 'Alert IDs array is required for acknowledgment' },
          { status: 400 }
        )
      }

      // MBM-371: remember each acknowledgement with the stock at the time.
      // Alert ids are alert-<variantId>-out-of-stock / alert-<variantId>-low-stock.
      const membership = user.role === 'admin' ? true : await prisma.businessMemberships.findFirst({
        where: { userId: user.id, businessId, isActive: true }, select: { id: true },
      })
      if (!membership) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

      const keys = [...new Set(alertIds.filter((k: unknown): k is string => typeof k === 'string' && /^alert-.+-(out-of-stock|low-stock)$/.test(k)))]
      const variantOf = (k: string) => k.replace(/^alert-/, '').replace(/-(out-of-stock|low-stock)$/, '')
      const variants = await prisma.productVariants.findMany({
        where: { id: { in: keys.map(variantOf) }, business_products: { businessId } },
        select: { id: true, stockQuantity: true },
      })
      const stockOf = new Map(variants.map(v => [v.id, Number(v.stockQuantity) || 0]))
      const valid = keys.filter(k => stockOf.has(variantOf(k)))

      await prisma.$transaction(valid.map(alertKey => prisma.inventoryAlertAcknowledgements.upsert({
        where: { businessId_alertKey: { businessId, alertKey } },
        create: { businessId, alertKey, stockAtAck: stockOf.get(variantOf(alertKey))!, acknowledgedBy: user.id },
        update: { stockAtAck: stockOf.get(variantOf(alertKey))!, acknowledgedBy: user.id, acknowledgedAt: new Date() },
      })))

      return NextResponse.json({
        message: `${valid.length} alerts acknowledged successfully`,
        acknowledgedCount: valid.length
      })
    }

    // Alerts are worked out from stock levels; they can't be created by hand
    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 })

  } catch (error) {
    console.error('Error processing inventory alert:', error)
    return NextResponse.json(
      { error: 'Failed to process inventory alert' },
      { status: 500 }
    )
  }
}