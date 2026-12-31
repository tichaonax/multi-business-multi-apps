import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { hasPermission, isSystemAdmin, getUserRoleInBusiness } from '@/lib/permission-utils'
import { processBusinessTransaction, initializeBusinessAccount } from '@/lib/business-balance-utils'
import { generateAndSellR710Token, sellExistingR710Token } from '@/lib/r710/generate-and-sell-token'
import { randomBytes } from 'crypto';
import { getServerUser } from '@/lib/get-server-user'
import { checkBackEntrySale, saleDate } from '@/lib/back-entry'
// Validation schemas
const CreateOrderItemSchema = z.object({
  productVariantId: z.string().min(1).nullable(), // Nullable for WiFi tokens
  quantity: z.number().min(0.001),  // Changed from int to decimal to support weight-based items
  unitPrice: z.union([z.number(), z.string()]).transform((val) => {
    if (typeof val === 'string') {
      const parsed = parseFloat(val);
      if (isNaN(parsed)) {
        throw new Error('Invalid unit price: must be a valid number');
      }
      return parsed;
    }
    return val;
  }).refine((val) => val >= 0, 'Unit price must be non-negative'),
  discountAmount: z.union([z.number(), z.string()]).transform((val) => {
    if (typeof val === 'string') {
      const parsed = parseFloat(val);
      if (isNaN(parsed)) {
        throw new Error('Invalid discount amount: must be a valid number');
      }
      return parsed;
    }
    return val;
  }).refine((val) => val >= 0, 'Discount amount must be non-negative').default(0),
  attributes: z.record(z.string(), z.any()).optional() // Business-specific order item data
})

const CreateOrderSchema = z.object({
  businessId: z.string().min(1),
  customerId: z.string().nullable().optional(), // Legacy: BusinessCustomer ID - nullable for walk-in customers
  divisionAccountId: z.string().nullable().optional(), // New: CustomerDivisionAccount ID - nullable for walk-in customers
  employeeId: z.string().nullable().optional(),
  orderType: z.enum(['SALE', 'RETURN', 'EXCHANGE', 'SERVICE', 'RENTAL', 'SUBSCRIPTION']).default('SALE'),
  paymentMethod: z.enum(['CASH', 'CARD', 'MOBILE_MONEY', 'BANK_TRANSFER', 'STORE_CREDIT', 'LAYAWAY', 'NET_30', 'CHECK', 'ECOCASH']).optional(),
  discountAmount: z.union([z.number(), z.string()]).transform((val) => {
    if (typeof val === 'string') {
      const parsed = parseFloat(val);
      if (isNaN(parsed)) {
        throw new Error('Invalid discount amount: must be a valid number');
      }
      return parsed;
    }
    return val;
  }).refine((val) => val >= 0, 'Discount amount must be non-negative').default(0),
  taxAmount: z.union([z.number(), z.string()]).transform((val) => {
    if (typeof val === 'string') {
      const parsed = parseFloat(val);
      if (isNaN(parsed)) {
        throw new Error('Invalid tax amount: must be a valid number');
      }
      return parsed;
    }
    return val;
  }).refine((val) => val >= 0, 'Tax amount must be non-negative').default(0),
  businessType: z.string().min(1),
  attributes: z.record(z.string(), z.any()).optional(), // Business-specific order data
  notes: z.string().optional(),
  rewardId: z.string().optional(), // CustomerRewards.id being redeemed on this order, if any
  backEntryDayId: z.string().optional(), // MBM-396: a back-entry day (paper sale entered later under its date)
  // EcoCash top-level fields (sent by POS as top-level, merged into attributes before save)
  ecocashTransactionCode: z.string().optional(),
  ecocashFeeAmount: z.number().optional(),
  ecocashFeeType: z.string().optional(),
  ecocashFeeValue: z.number().optional(),
  items: z.array(CreateOrderItemSchema).min(1)
})

const UpdateOrderSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['PENDING', 'CONFIRMED', 'PROCESSING', 'READY', 'COMPLETED', 'CANCELLED', 'REFUNDED']).optional(),
  paymentStatus: z.enum(['PENDING', 'PAID', 'PARTIALLY_PAID', 'OVERDUE', 'REFUNDED', 'FAILED']).optional(),
  paymentMethod: z.enum(['CASH', 'CARD', 'MOBILE_MONEY', 'BANK_TRANSFER', 'STORE_CREDIT', 'LAYAWAY', 'NET_30', 'CHECK', 'ECOCASH']).optional(),
  notes: z.string().optional(),
  attributes: z.record(z.string(), z.any()).optional(),
  // Partial refund fields
  refundItems: z.array(z.object({
    orderItemId: z.string().min(1),
    quantity: z.number().int().min(1)
  })).optional(),
  refundReason: z.string().optional(),
  // A manager id already verified via the manager-override flow (POS
  // register return/exchange, approved through ManagerOverrideModal) — lets
  // a cashier session process a refund without themselves holding the
  // business-owner/business-manager role, mirroring the trust model already
  // used by POST /api/orders/[orderId]/cancel.
  managerOverrideId: z.string().optional()
})

// Generate order number based on business type
function generateOrderNumber(businessType: string, orderCount: number): string {
  const prefix = {
    clothing: 'CLO',
    hardware: 'HWD',
    grocery: 'GRC',
    restaurant: 'RST',
    consulting: 'CON',
    services: 'SVC',
    retail: 'RTL',
    construction: 'CTN',
    vehicles: 'VEH',
    vehicle_service: 'VSV'
  }[businessType] || 'BIZ'

  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  const counter = String(orderCount + 1).padStart(4, '0')
  return `${prefix}-${date}-${counter}`
}

// GET - Fetch orders for a business
export async function GET(request: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { searchParams } = new URL(request.url)
    const businessId = searchParams.get('businessId')
    const customerId = searchParams.get('customerId')
    const employeeId = searchParams.get('employeeId')
    const status = searchParams.get('status')
    const paymentStatus = searchParams.get('paymentStatus')
    const orderType = searchParams.get('orderType')
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')
    const includeItems = searchParams.get('includeItems') === 'true'
    const dateRange = searchParams.get('dateRange')
    const timezone = searchParams.get('timezone') || Intl.DateTimeFormat().resolvedOptions().timeZone
    const page = parseInt(searchParams.get('page') || '1')
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 100)
    const skip = (page - 1) * limit

    if (!businessId) {
      return NextResponse.json(
        { error: 'businessId is required' },
        { status: 400 }
      )
    }

    // Check if user has permission to access financial data for this business
    const isAdmin = isSystemAdmin(user)
    console.log('User permissions check:', {
      userId: user.id,
      userRole: user.role,
      isSystemAdmin: isAdmin,
      businessId,
      businessMemberships: user.businessMemberships?.map(m => ({
        businessId: m.businessId,
        role: m.role,
        permissions: m.permissions
      }))
    })

    if (!isAdmin) {
      // canAccessFinancialData: managers/owners
      // canEnterManualOrders: employees, associates, salespersons — role preset already includes this
      const hasFinancialAccess = hasPermission(user, 'canAccessFinancialData', businessId)
      const canViewOrders = hasPermission(user, 'canEnterManualOrders', businessId)
      console.log('Non-admin user financial access check:', { businessId, hasFinancialAccess, canViewOrders })
      if (!hasFinancialAccess && !canViewOrders) {
        return NextResponse.json({ error: 'Insufficient permissions to access financial data' }, { status: 403 })
      }
    }

    const where: any = { businessId }

    if (customerId) where.customerId = customerId
    if (employeeId) where.employeeId = employeeId
    if (status) where.status = status as any
    if (paymentStatus) where.paymentStatus = paymentStatus as any
    if (orderType) where.orderType = orderType as any
    // MBM-396: back-entered (entered later from paper) or live sales only
    const entry = searchParams.get('entry')
    if (entry === 'back') where.isManualEntry = true
    else if (entry === 'live') where.isManualEntry = false

    // Resolve effective date bounds: explicit startDate/endDate win over dateRange shorthand
    let effectiveStart: Date | undefined = startDate ? new Date(startDate) : undefined
    let effectiveEnd: Date | undefined = endDate ? new Date(endDate) : undefined

    if (!effectiveStart && dateRange && dateRange !== 'all') {
      const now = new Date()
      // Get today's date string in the requested timezone
      const todayStr = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(now)
      const [y, m, d] = todayStr.split('-').map(Number)

      if (dateRange === 'today') {
        // midnight → next midnight in timezone, expressed as UTC
        const midnightUTC = Date.UTC(y, m - 1, d, 0, 0, 0)
        const tzOffset = new Date(new Date(midnightUTC).toLocaleString('en-US', { timeZone: timezone })).getTime()
          - new Date(new Date(midnightUTC).toLocaleString('en-US', { timeZone: 'UTC' })).getTime()
        effectiveStart = new Date(midnightUTC - tzOffset)
        effectiveEnd = new Date(effectiveStart.getTime() + 24 * 60 * 60 * 1000)
      } else if (dateRange === 'week') {
        // ISO week: Monday as first day
        const day = now.getDay() // 0=Sun
        const daysBack = (day === 0 ? 6 : day - 1)
        effectiveStart = new Date(now)
        effectiveStart.setDate(now.getDate() - daysBack)
        effectiveStart.setHours(0, 0, 0, 0)
      } else if (dateRange === 'month') {
        effectiveStart = new Date(y, m - 1, 1, 0, 0, 0)
      }
    }

    if (effectiveStart || effectiveEnd) {
      where.createdAt = {}
      if (effectiveStart) where.createdAt.gte = effectiveStart
      if (effectiveEnd) where.createdAt.lt = effectiveEnd
    }

    const [orders, totalCount] = await Promise.all([
      prisma.businessOrders.findMany({
        where,
        include: {
          businesses: {
            select: { name: true, type: true }
          },
          business_customers: {
            select: { id: true, name: true, customerNumber: true }
          },
          employees: {
            select: { id: true, fullName: true, employeeNumber: true }
          },
          ...(includeItems && {
            business_order_items: {
              include: {
                product_variants: {
                  include: {
                    business_products: {
                      select: { name: true, productType: true }
                    }
                  }
                }
              }
            }
          })
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit
      }),
      prisma.businessOrders.count({ where })
    ])

    // Calculate summary statistics — only count completed/paid orders for totals
    // Exclude EXPENSE_ACCOUNT orders (meal program subsidies) from revenue totals
    const summaryWhere = { ...where, status: 'COMPLETED' as any, paymentMethod: { not: 'EXPENSE_ACCOUNT' } }
    const [summary, completedRevenueResult, pendingRevenueResult, pendingOrdersCount, itemsSoldAgg] = await Promise.all([
      prisma.businessOrders.aggregate({
        where: summaryWhere,
        _sum: { totalAmount: true, subtotal: true, taxAmount: true, discountAmount: true },
        _count: true
      }),
      prisma.businessOrders.aggregate({
        where: { ...where, status: 'COMPLETED', paymentMethod: { not: 'EXPENSE_ACCOUNT' } },
        _sum: { totalAmount: true }
      }),
      prisma.businessOrders.aggregate({
        where: { ...where, status: { not: 'COMPLETED' } },
        _sum: { totalAmount: true }
      }),
      prisma.businessOrders.count({ where: { ...where, status: 'PENDING' } }),
      prisma.businessOrderItems.aggregate({
        where: { business_orders: summaryWhere } as any,
        _sum: { quantity: true }
      })
    ])

    // Transform orders to match expected frontend structure
    const transformedOrders = orders.map(order => ({
      ...order,
      items: order.business_order_items?.map(item => ({
        id: item.id,
        productVariantId: item.productVariantId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discountAmount: item.discountAmount,
        totalPrice: item.totalPrice,
        productName: item.product_variants?.business_products?.name || (item.attributes as any)?.productName || 'Unknown Product',
        variantName: item.product_variants?.name || (item.attributes as any)?.variantName || '',
        attributes: item.attributes
      })) || []
    }))

    return NextResponse.json({
      success: true,
      data: transformedOrders,
      meta: {
        total: totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
        hasMore: skip + orders.length < totalCount,
        summary: {
          totalOrders: summary._count,
          totalAmount: summary._sum.totalAmount || 0,
          totalSubtotal: summary._sum.subtotal || 0,
          totalTax: summary._sum.taxAmount || 0,
          totalDiscount: summary._sum.discountAmount || 0,
          completedRevenue: completedRevenueResult._sum.totalAmount || 0,
          pendingRevenue: pendingRevenueResult._sum.totalAmount || 0,
          pendingOrders: pendingOrdersCount,
          totalItemsSold: Number(itemsSoldAgg._sum.quantity || 0)
        }
      }
    })

  } catch (error) {
    console.error('Error fetching orders:', error)
    return NextResponse.json(
      { error: 'Failed to fetch orders', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

// POST - Create new order
export async function POST(request: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const body = await request.json()
    const validatedData = CreateOrderSchema.parse(body)

    const { items, ...orderData } = validatedData

    // Verify business exists
    const business = await prisma.businesses.findUnique({
      where: { id: orderData.businessId }
    })

    if (!business) {
      return NextResponse.json(
        { error: 'Business not found' },
        { status: 404 }
      )
    }

    // MBM-396: a back-entered sale is written under its own business date
    let backEntry: { businessDate: string; dayId: string } | null = null
    if (orderData.backEntryDayId) {
      const check = await checkBackEntrySale({
        user, businessId: orderData.businessId, backEntryDayId: orderData.backEntryDayId,
        paymentMethod: orderData.paymentMethod, items, usesReward: !!orderData.rewardId,
      })
      if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status })
      backEntry = { businessDate: check.businessDate, dayId: check.dayId }
    }

    // MBM-344: an inventory item line must carry inventoryItemId, or the stock
    // deduction below (and a later refund) silently skips it. Some carts (the
    // clothing inventory page's "add to cart") sent only isInventoryItem + sku.
    // Resolve it from an inv_<id> productVariantId, else by SKU in this business.
    for (const item of items as any[]) {
      const attrs = item.attributes
      if (!attrs?.isInventoryItem || attrs.inventoryItemId) continue
      const pv = typeof item.productVariantId === 'string' ? item.productVariantId : ''
      let invId: string | null = pv.startsWith('inv_') ? pv.slice(4) : null
      if (!invId && attrs.sku) {
        const found = await prisma.barcodeInventoryItems.findFirst({
          where: { businessId: orderData.businessId, sku: attrs.sku, isActive: true },
          select: { id: true },
        })
        invId = found?.id ?? null
      }
      if (invId) item.attributes = { ...attrs, inventoryItemId: invId }
      else console.warn(`[orders] MBM-344: inventory item "${attrs.productName || attrs.sku}" not found — stock not deducted`)
    }

    // Verify customer exists if specified — check current business first, then any business
    // Customers registered at one business can shop at any other business (shared umbrella system)
    if (orderData.customerId) {
      const customer = await prisma.businessCustomers.findFirst({
        where: { id: orderData.customerId }
      })

      if (!customer) {
        return NextResponse.json(
          { error: 'Customer not found' },
          { status: 404 }
        )
      }
    }

    // Verify division account exists if specified (new system)
    if (orderData.divisionAccountId) {
      const divisionAccount = await prisma.customerDivisionAccount.findFirst({
        where: {
          id: orderData.divisionAccountId,
          businessId: orderData.businessId,
          isActive: true
        }
      })

      if (!divisionAccount) {
        return NextResponse.json(
          { error: 'Customer division account not found or inactive' },
          { status: 404 }
        )
      }
    }

    // Normalize empty string to null (salesperson-selector uses '' when user has no employee record)
    if (orderData.employeeId === '') orderData.employeeId = null

    // Verify employee exists if specified (but don't fail if not found - might be admin/user ID)
    if (orderData.employeeId) {
      // First try direct employee ID lookup
      const employee = await prisma.employees.findUnique({
        where: { id: orderData.employeeId }
      })

      if (!employee) {
        // POS sends session.user.id (user account ID), not the employee record ID.
        // Try resolving via the userId foreign key on the Employees table.
        const employeeByUserId = await prisma.employees.findUnique({
          where: { userId: orderData.employeeId }
        })

        if (employeeByUserId) {
          // Remap to the actual employee record ID so the FK is saved correctly
          orderData.employeeId = employeeByUserId.id
        } else {
          console.warn(`Employee ID ${orderData.employeeId} not found in employees table (tried id and userId) - might be non-employee admin. Order will proceed without employee link.`)
          // Set to null (not undefined) — Prisma may still send undefined as a value, causing FK violations
          orderData.employeeId = null
        }
      }
    }

    // Salesperson fallback — when employeeId can't be resolved to a real
    // Employees record (e.g. an admin/owner account with no employee
    // profile), the order used to end up with NO record of who actually
    // made the sale: employeeId is null and nothing else was ever
    // persisted. The receipts list already knows to fall back to
    // attributes.employeeName/soldByName when there's no linked employee —
    // it just never gets a value to fall back to. Always persist the
    // logged-in user's name here so a salesperson can always be resolved.
    if (!orderData.employeeId) {
      orderData.attributes = {
        ...orderData.attributes,
        employeeName: orderData.attributes?.employeeName || orderData.attributes?.soldByName || user.name || user.email || 'Unknown',
      }
    }

    // Separate WiFi tokens (ESP32), R710 tokens, and regular products
    const wifiTokenItems = items.filter(item => item.attributes?.wifiToken === true)
    const r710TokenItems = items.filter(item => item.attributes?.r710Token === true)
    // isInventoryItem only means "fake inventory item" when productVariantId starts with 'inv_'.
    // Real product variants sold from Quick Add may have isInventoryItem in their DB attributes —
    // they must still be treated as regular items so product_variants.stockQuantity is decremented.
    const isInventoryItemWithFakeId = (item: any) => item.attributes?.isInventoryItem && (item.productVariantId as string)?.startsWith('inv_')
    const regularItems = items.filter(item => item.attributes?.wifiToken !== true && item.attributes?.r710Token !== true && item.attributes?.businessService !== true && item.attributes?.isService !== true && !item.attributes?.baleId && !isInventoryItemWithFakeId(item) && !item.attributes?.isCustomBulk && !item.attributes?.customBulkId)

    // Verify all product variants exist and get their details (for regular items only)
    // Deduplicate IDs — the same variant can appear multiple times (e.g. two weighed portions of the same product)
    const variantIds = [...new Set(regularItems.map(item => item.productVariantId).filter(Boolean) as string[])]
    const variants = await prisma.productVariants.findMany({
      where: {
        id: { in: variantIds },
        isActive: true,
        productId: {
          in: (await prisma.businessProducts.findMany({
            where: {
              businessId: orderData.businessId,
              isActive: true
            },
            select: { id: true }
          })).map(p => p.id)
        }
      },
      include: {
        business_products: {
          select: { name: true, productType: true, businessType: true, isSoldByWeight: true }
        }
      }
    })

    if (variants.length !== variantIds.length) {
      const foundIds = variants.map(v => v.id)
      const missingIds = variantIds.filter(id => !foundIds.includes(id))
      return NextResponse.json(
        { error: `Product variants not found: ${missingIds.join(', ')}` },
        { status: 404 }
      )
    }

    // Check stock availability for physical products (regular items only)
    const stockIssues = []
    for (const item of regularItems) {
      if (!item.productVariantId) continue
      const variant = variants.find(v => v.id === item.productVariantId)
      if (!variant) continue
      if ((variant as any).business_products?.productType === 'PHYSICAL' && !(variant as any).business_products?.isSoldByWeight && variant.stockQuantity < item.quantity) {
        stockIssues.push({
          variantId: item.productVariantId,
          requested: item.quantity,
          available: variant.stockQuantity
        })
      }
    }

    if (stockIssues.length > 0) {
      return NextResponse.json(
        { error: 'Insufficient stock', details: stockIssues },
        { status: 409 }
      )
    }

    // Calculate totals
    let subtotal = 0
    const orderItems = items.map(item => {
      const itemTotal = (item.unitPrice * item.quantity) - item.discountAmount
      subtotal += itemTotal
      return {
        ...item,
        totalPrice: itemTotal
      }
    })

    // Cap discount so it never exceeds order value (prevents negative totals from oversized coupons)
    const effectiveDiscount = Math.min(orderData.discountAmount, subtotal + orderData.taxAmount)
    const totalAmount = subtotal + orderData.taxAmount - effectiveDiscount

    // Get current order count for order number generation
    const orderCount = await prisma.businessOrders.count({
      where: { businessId: orderData.businessId }
    })

    const orderNumber = generateOrderNumber(orderData.businessType, orderCount)

    // Create order with items in a transaction
    // Extended timeout for R710 on-the-fly token generation (external device API call)
    const result = await prisma.$transaction(async (tx) => {
      // Create the order with nested items
      const order = await tx.businessOrders.create({
        data: {
          businessId: orderData.businessId,
          customerId: orderData.customerId,
          employeeId: orderData.employeeId,
          createdBy: user.id,
          orderType: orderData.orderType,
          paymentMethod: orderData.paymentMethod,
          discountAmount: effectiveDiscount,
          taxAmount: orderData.taxAmount,
          businessType: orderData.businessType || business.type,
          attributes: {
            ...orderData.attributes,
            ...(orderData.paymentMethod === 'ECOCASH' && orderData.ecocashTransactionCode ? {
              ecocashTransactionCode: orderData.ecocashTransactionCode,
              ecocashFeeAmount: orderData.ecocashFeeAmount,
              ecocashFeeType: orderData.ecocashFeeType,
              ecocashFeeValue: orderData.ecocashFeeValue,
            } : {}),
            ...(backEntry ? { backEntry: { businessDate: backEntry.businessDate, backEntryDayId: backEntry.dayId } } : {}),
          },
          notes: orderData.notes,
          ...(backEntry ? {
            transactionDate: saleDate(backEntry.businessDate),
            processedAt: saleDate(backEntry.businessDate),
            isManualEntry: true,
            manualEntryNote: `Back entry for ${backEntry.businessDate}`,
          } : {}),
          orderNumber,
          subtotal,
          totalAmount,
          // POS orders with immediate payment are completed right away
          status: orderData.attributes?.posOrder && orderData.paymentMethod ? 'COMPLETED' : 'PENDING',
          paymentStatus: orderData.attributes?.posOrder && orderData.paymentMethod ? 'PAID' : 'PENDING',
          updatedAt: new Date(),
          business_order_items: {
            create: orderItems.map(item => {
              const orderItem: any = {
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                discountAmount: item.discountAmount,
                totalPrice: item.totalPrice,
                attributes: item.attributes
              };

              // For regular products: use connect (Prisma sets productVariantId automatically)
              // For virtual items (WiFi tokens, services, bale items): don't set productVariantId at all
              // isInventoryItem is only "virtual" when productVariantId is a fake 'inv_' prefixed key.
              // Real product variants that have isInventoryItem in their DB attributes should still be connected.
              const isInventoryItemWithFakeId = item.attributes?.isInventoryItem && (item.productVariantId as string)?.startsWith('inv_')
              const isVirtualItem = item.attributes?.wifiToken || item.attributes?.r710Token || item.attributes?.businessService || item.attributes?.isService || item.attributes?.baleId || isInventoryItemWithFakeId || item.attributes?.customBulkId
              if (item.productVariantId && !isVirtualItem) {
                orderItem.product_variants = {
                  connect: { id: item.productVariantId }
                };
              }
              // If productVariantId is null, don't set anything - let Prisma handle it

              return orderItem;
            })
          }
        },
        include: {
          businesses: { select: { name: true, type: true } },
          business_customers: { select: { id: true, name: true, customerNumber: true } },
          employees: { select: { id: true, fullName: true, employeeNumber: true } },
          business_order_items: true
        }
      })

      // Get the created items from the order
      const createdItems = order.business_order_items

      // Update stock for physical products (regular items only)
      for (const item of regularItems) {
        // Skip items with no variant (e.g. service products with null productVariantId)
        if (!item.productVariantId) continue
        const variant = variants.find(v => v.id === item.productVariantId)
        if (!variant) continue
        if ((variant as any).business_products?.productType === 'PHYSICAL') {
          await tx.productVariants.update({
            where: { id: item.productVariantId },
            data: {
              stockQuantity: {
                decrement: item.quantity
              }
            }
          })

          // Create stock movement record
          await tx.businessStockMovements.create({
            data: {
              businessId: orderData.businessId,
              productVariantId: item.productVariantId,
              movementType: 'SALE',
              quantity: -item.quantity,
              unitCost: item.unitPrice,
              reference: orderNumber,
              employeeId: orderData.employeeId,
              businessType: orderData.businessType,
              attributes: {
                orderId: order.id,
                orderType: orderData.orderType,
                ...(backEntry ? { backEntryBusinessDate: backEntry.businessDate } : {})
              }
            }
          })
        }
      }

      // Decrement bale remaining counts for clothing bale items
      const baleItems = items.filter(item => item.attributes?.baleId)
      if (baleItems.length > 0) {
        // Group by baleId and sum quantities (exclude BOGO free items)
        const baleQuantities: Record<string, number> = {}
        for (const item of baleItems) {
          const baleId = item.attributes!.baleId as string
          if (!item.attributes?.isBOGOFree) {
            baleQuantities[baleId] = (baleQuantities[baleId] || 0) + item.quantity
          }
        }

        for (const [baleId, qty] of Object.entries(baleQuantities)) {
          await tx.clothingBales.update({
            where: { id: baleId },
            data: {
              remainingCount: { decrement: qty }
            }
          })
        }
      }

      // Decrement remainingCount for custom bulk product items
      const customBulkItems = items.filter(item => item.attributes?.customBulkId)
      if (customBulkItems.length > 0) {
        const bulkQuantities: Record<string, number> = {}
        for (const item of customBulkItems) {
          const bulkId = item.attributes!.customBulkId as string
          bulkQuantities[bulkId] = (bulkQuantities[bulkId] || 0) + item.quantity
        }
        for (const [bulkId, qty] of Object.entries(bulkQuantities)) {
          const updated = await tx.customBulkProducts.update({
            where: { id: bulkId },
            data: { remainingCount: { decrement: qty } },
            select: { remainingCount: true },
          })
          // Auto-deactivate when exhausted
          if (updated.remainingCount <= 0) {
            await tx.customBulkProducts.update({
              where: { id: bulkId },
              data: { isActive: false },
            })
          }
        }
      }

      // Decrement stockQuantity for individual inventory items (BarcodeInventoryItems).
      // Two valid shapes arrive here:
      //   A) Clothing Quick Add  — productVariantId = 'inv_<id>'  (startsWith check)
      //   B) Grocery / Universal — productVariantId = null         (!productVariantId check)
      // Real product variants that happen to have isInventoryItem in their DB attributes
      // always carry a real UUID productVariantId and are handled by the product_variants
      // decrement above, so they are correctly excluded by the (!productVariantId || startsWith) condition.
      const inventoryItems = items.filter(item =>
        item.attributes?.isInventoryItem &&
        item.attributes?.inventoryItemId &&
        (!item.productVariantId || (item.productVariantId as string).startsWith('inv_'))
      )
      if (inventoryItems.length > 0) {
        const itemQuantities: Record<string, number> = {}
        for (const item of inventoryItems) {
          const invId = item.attributes!.inventoryItemId as string
          itemQuantities[invId] = (itemQuantities[invId] || 0) + item.quantity
        }
        for (const [invId, qty] of Object.entries(itemQuantities)) {
          await tx.barcodeInventoryItems.update({
            where: { id: invId },
            data: { stockQuantity: { decrement: qty } },
          })
          await tx.businessStockMovements.create({
            data: {
              businessId: orderData.businessId,
              barcodeInventoryItemId: invId,
              movementType: 'SALE',
              quantity: qty,
              reference: order.orderNumber,
              businessType: orderData.businessType,
            },
          })
        }
      }

      // Record coupon usage if a coupon was applied
      if (orderData.attributes?.couponId) {
        const couponId = orderData.attributes.couponId as string
        const couponDiscount = Math.min(
          Number(orderData.attributes.couponDiscount) || orderData.discountAmount,
          effectiveDiscount
        )

        // Verify coupon exists and is active
        const coupon = await tx.coupons.findUnique({
          where: { id: couponId }
        })

        if (coupon && coupon.isActive) {
          const couponCustomerPhone = orderData.attributes.couponCustomerPhone as string | undefined
          await tx.couponUsages.create({
            data: {
              couponId: coupon.id,
              orderId: order.id,
              appliedAmount: couponDiscount,
              approvedBy: orderData.employeeId || null,
              customerPhone: couponCustomerPhone || null
            }
          })
        }
      }

      // Process WiFi token items - USE EXISTING TOKENS from database
      const generatedWifiTokens = []

      if (wifiTokenItems.length > 0) {
        // Fetch WiFi portal integration to get expense account ID
        const integration = await tx.portalIntegrations.findUnique({
          where: { businessId: orderData.businessId }
        })

        if (integration && integration.expenseAccountId) {
          const expenseAccountId = integration.expenseAccountId

          // Fetch SSID from ESP32 Access Point
          let esp32Ssid = 'Guest WiFi'
          try {
            const apInfoResponse = await fetch(`http://${integration.portalIpAddress}:${integration.portalPort}/api/ap/info`)
            if (apInfoResponse.ok) {
              const apInfo = await apInfoResponse.json()
              if (apInfo.success && apInfo.ap_ssid) {
                esp32Ssid = apInfo.ap_ssid
                console.log('Fetched ESP32 SSID:', esp32Ssid)
              }
            }
          } catch (apError) {
            console.warn('Failed to fetch ESP32 SSID, using default:', apError)
          }

          for (const item of wifiTokenItems) {
            const itemPrice = item.unitPrice
            const itemQuantity = item.quantity
            const tokenConfigId = item.attributes?.tokenConfigId

            if (!tokenConfigId) {
              console.error('Missing tokenConfigId in WiFi token item attributes')
              generatedWifiTokens.push({
                itemName: item.attributes?.productName || 'WiFi Token',
                success: false,
                error: 'Missing token configuration ID'
              })
              continue
            }

            // Get token configuration
            const tokenConfig = await tx.tokenConfigurations.findUnique({
              where: { id: tokenConfigId }
            })

            if (!tokenConfig) {
              console.error('Token configuration not found:', tokenConfigId)
              generatedWifiTokens.push({
                itemName: item.attributes?.productName || 'WiFi Token',
                success: false,
                error: 'Token configuration not found'
              })
              continue
            }

            // Find available tokens (ACTIVE status, not yet sold)
            for (let i = 0; i < itemQuantity; i++) {
              try {
                // Find an UNUSED token that hasn't been sold yet
                const availableToken = await tx.wifiTokens.findFirst({
                  where: {
                    businessId: orderData.businessId,
                    tokenConfigId: tokenConfigId,
                    status: 'UNUSED',
                    wifi_token_sales: {
                      none: {} // No sales records = not sold
                    }
                  },
                  include: {
                    token_configurations: true
                  }
                })

                if (!availableToken) {
                  throw new Error('No available tokens. Please create more tokens in WiFi Portal.')
                }

                // CRITICAL: Verify token exists on ESP32 before completing sale
                try {
                  const esp32VerifyResponse = await fetch(
                    `http://${integration.portalIpAddress}:${integration.portalPort}/api/token/info?token=${availableToken.token}&api_key=${integration.apiKey}`,
                    {
                      signal: AbortSignal.timeout(3000) // 3 second timeout
                    }
                  )

                  if (!esp32VerifyResponse.ok) {
                    throw new Error(`ESP32 verification failed: ${esp32VerifyResponse.status}`)
                  }

                  const esp32TokenInfo = await esp32VerifyResponse.json()

                  if (!esp32TokenInfo.success) {
                    throw new Error('Token not found on ESP32 device')
                  }

                  console.log('✅ ESP32 verified token:', availableToken.token)
                } catch (esp32Error) {
                  console.error('❌ ESP32 verification failed for token:', availableToken.token, esp32Error)

                  // More specific error messages
                  if (esp32Error instanceof Error) {
                    if (esp32Error.name === 'AbortError' || esp32Error.message.includes('timeout')) {
                      throw new Error(`WiFi Portal not responding. Please check ESP32 device is online at ${integration.portalIpAddress}:${integration.portalPort}`)
                    } else if (esp32Error.message.includes('ECONNREFUSED') || esp32Error.message.includes('fetch failed')) {
                      throw new Error(`Cannot connect to WiFi Portal at ${integration.portalIpAddress}:${integration.portalPort}. Please check device is powered on.`)
                    }
                  }

                  throw new Error(`WiFi Portal integration error: ${esp32Error instanceof Error ? esp32Error.message : 'Cannot verify token'}`)
                }

                // Create sale record to mark token as sold
                await tx.wifiTokenSales.create({
                  data: {
                    businessId: orderData.businessId,
                    wifiTokenId: availableToken.id,
                    expenseAccountId: expenseAccountId,
                    saleAmount: itemPrice,
                    paymentMethod: orderData.paymentMethod || 'CASH',
                    saleChannel: 'POS',
                    soldBy: user.id,
                    soldAt: new Date(),
                    receiptPrinted: false,
                    orderId: order.id // MBM-406
                  }
                })

                // Add to response with ESP32 SSID
                generatedWifiTokens.push({
                  itemName: item.attributes?.productName || 'WiFi Token',
                  tokenCode: availableToken.token,
                  packageName: tokenConfig.name,
                  duration: tokenConfig.durationMinutes,
                  ssid: esp32Ssid,
                  success: true
                })

              } catch (tokenError) {
                const errorMessage = tokenError instanceof Error ? tokenError.message : 'Unknown error'
                console.error('❌ WiFi token processing error:', errorMessage)

                // WiFi token errors should rollback the entire transaction
                // User needs to retry without WiFi token or fix ESP32 integration
                throw new Error(`WiFi Token Error: ${errorMessage}. Transaction cancelled - please remove WiFi tokens from order or fix WiFi Portal connection.`)
              }
            }
          }
        } else {
          console.error('No WiFi portal integration or expense account configured for business:', orderData.businessId)
          // Add error tokens for all requested quantities
          for (const item of wifiTokenItems) {
            for (let i = 0; i < item.quantity; i++) {
              generatedWifiTokens.push({
                itemName: item.attributes?.productName || 'WiFi Token',
                success: false,
                error: 'WiFi Portal not configured for this business'
              })
            }
          }
        }
      }

      // Process R710 token items on-the-fly using shared utility
      const generatedR710Tokens: any[] = []
      // MBM-338: WiFi money (deposited into the WiFi expense account by the sale
      // helpers) and WiFi passes whose code couldn't be made (not charged).
      let wifiCharged = 0
      let wifiNotCharged = 0
      const usedItemIds = new Set<string>()

      if (r710TokenItems.length > 0) {
        for (const item of r710TokenItems) {
          const tokenConfigId = item.attributes?.tokenConfigId
          const issuedIds: string[] = []
          const issuedCodes: string[] = []
          const failures: string[] = []
          // the order line created for this cart item (same pass, not yet matched)
          const orderLine = createdItems.find((ci: any) =>
            !usedItemIds.has(ci.id) && (ci.attributes as any)?.r710Token === true &&
            (ci.attributes as any)?.tokenConfigId === tokenConfigId && ci.quantity === item.quantity)
          if (orderLine) usedItemIds.add(orderLine.id)

          if (!tokenConfigId) {
            generatedR710Tokens.push({
              itemName: item.attributes?.productName || 'R710 WiFi Token',
              success: false,
              error: 'Missing token configuration ID'
            })
            continue
          }

          // Admin-issued (long-term, zero-fee) configs must never be sellable
          // through the regular cart/checkout — they're only issuable via the
          // dedicated admin "Issue Long-Term Access" panel (MBM-274).
          const tokenConfigForCheck = await tx.r710TokenConfigs.findUnique({
            where: { id: tokenConfigId },
            select: { isAdminIssued: true }
          })
          if (tokenConfigForCheck?.isAdminIssued) {
            generatedR710Tokens.push({
              itemName: item.attributes?.productName || 'R710 WiFi Token',
              success: false,
              error: 'This WiFi package is admin-issued only and cannot be sold through checkout'
            })
            continue
          }

          for (let i = 0; i < item.quantity; i++) {
            try {
              // Check the pre-generated pool first — same order restaurant's
              // own order route already uses, and what the catalog's
              // "available" count on the POS is actually counting. Without
              // this, checkout always did fresh on-the-fly generation
              // instead, which never touches (or decrements) that pool at
              // all — the count staying unchanged after a sale wasn't a
              // display bug, it was genuinely consuming nothing from it.
              const pooledToken = await tx.r710Tokens.findFirst({
                where: {
                  businessId: orderData.businessId,
                  tokenConfigId,
                  status: 'AVAILABLE',
                  r710_token_sales: { none: {} },
                },
                orderBy: { createdAt: 'asc' },
              })

              const saleResult = pooledToken
                ? await sellExistingR710Token({
                    businessId: orderData.businessId,
                    tokenId: pooledToken.id,
                    saleAmount: item.unitPrice,
                    paymentMethod: orderData.paymentMethod || 'CASH',
                    soldBy: user.id,
                    orderId: order.id, // MBM-406
                  }, tx)
                : await generateAndSellR710Token({
                    businessId: orderData.businessId,
                    tokenConfigId,
                    saleAmount: item.unitPrice,
                    paymentMethod: orderData.paymentMethod || 'CASH',
                    soldBy: user.id,
                    saleChannel: 'POS',
                    orderId: order.id // MBM-406
                  }, tx)

              issuedIds.push(saleResult.token.id)
              issuedCodes.push(saleResult.token.password)
              generatedR710Tokens.push({
                itemName: item.attributes?.productName || 'R710 WiFi Token',
                username: saleResult.token.username,
                password: saleResult.token.password,
                packageName: saleResult.token.tokenConfig.name,
                durationValue: saleResult.token.tokenConfig.durationValue,
                durationUnit: saleResult.token.tokenConfig.durationUnit,
                deviceLimit: saleResult.token.tokenConfig.deviceLimit,
                expiresAt: saleResult.token.expiresAt,
                ssid: saleResult.wlanSsid,
                success: true
              })
            } catch (tokenError) {
              console.error('Error generating R710 token:', tokenError)
              const message = tokenError instanceof Error ? tokenError.message : 'Failed to generate R710 token'
              failures.push(message)
              generatedR710Tokens.push({
                itemName: item.attributes?.productName || 'R710 WiFi Token',
                success: false,
                notCharged: item.unitPrice,
                error: message
              })
            }
          }

          // MBM-338: save the codes on the order line; a code that couldn't be
          // made isn't charged — its share moves to a $0 "not issued" line.
          if (orderLine) {
            const lineTotal = Number(orderLine.totalPrice)
            const perUnit = item.quantity > 0 ? lineTotal / item.quantity : 0
            const attrs = (orderLine.attributes as any) || {}
            if (issuedIds.length > 0) {
              await tx.businessOrderItems.update({
                where: { id: orderLine.id },
                data: {
                  quantity: issuedIds.length,
                  totalPrice: perUnit * issuedIds.length,
                  discountAmount: Number(orderLine.discountAmount) * issuedIds.length / item.quantity,
                  attributes: { ...attrs, tokenIds: issuedIds, tokenCodes: issuedCodes },
                },
              })
              wifiCharged += perUnit * issuedIds.length
            }
            if (failures.length > 0) {
              const notCharged = perUnit * failures.length
              const notIssuedAttrs = { ...attrs, notIssued: true, notIssuedReason: failures[0], notChargedAmount: notCharged }
              if (issuedIds.length === 0) {
                await tx.businessOrderItems.update({
                  where: { id: orderLine.id },
                  data: { totalPrice: 0, discountAmount: 0, attributes: notIssuedAttrs },
                })
              } else {
                await tx.businessOrderItems.create({
                  data: {
                    orderId: order.id,
                    productVariantId: null,
                    quantity: failures.length,
                    unitPrice: orderLine.unitPrice,
                    discountAmount: 0,
                    totalPrice: 0,
                    attributes: notIssuedAttrs,
                  },
                })
              }
              wifiNotCharged += notCharged
            }
          }
        }
      }

      // MBM-338: lower the order's totals by any WiFi that wasn't issued
      let chargedOrder: any = order
      if (wifiNotCharged > 0) {
        chargedOrder = await tx.businessOrders.update({
          where: { id: order.id },
          data: {
            subtotal: Math.max(0, Number(order.subtotal) - wifiNotCharged),
            totalAmount: Math.max(0, Number(order.totalAmount) - wifiNotCharged),
            attributes: { ...((order.attributes as any) || {}), wifiNotCharged },
          },
          include: {
            businesses: { select: { name: true, type: true } },
            business_customers: { select: { id: true, name: true, customerNumber: true } },
            employees: { select: { id: true, fullName: true, employeeNumber: true } },
            business_order_items: true
          }
        })
      }

      // Reward redemption (mark REDEEMED, generate its free WiFi token, add its free
      // product item) — ported from restaurant's dedicated rewardId handler
      // (src/app/api/restaurant/orders/route.ts), which is the only other place in
      // the app that actually implements this correctly. Previously, every other
      // business type on Universal POS (grocery, hardware, vehicle_service, ...) had
      // no equivalent at all: the client only faked a disguised cart item to trick
      // the generic WiFi-purchase code above into running, with no server-side
      // verification that the reward was real, unredeemed, or tied to this order.
      if (orderData.rewardId) {
        try {
          const reward = await tx.customerRewards.findUnique({
            where: { id: orderData.rewardId },
            select: { id: true, status: true, rewardType: true, rewardAmount: true, rewardProductId: true, wifiTokenConfigId: true, couponCode: true }
          })

          if (reward && reward.status === 'ISSUED') {
            await tx.customerRewards.update({
              where: { id: reward.id },
              data: { status: 'REDEEMED', redeemedAt: new Date(), redeemedOrderId: order.id }
            })

            await tx.businessOrders.update({
              where: { id: order.id },
              data: {
                attributes: {
                  ...(order.attributes as any || {}),
                  rewardCouponCode: reward.couponCode
                }
              }
            })

            if (reward.wifiTokenConfigId) {
              try {
                const tokenResult = await generateAndSellR710Token({
                  businessId: orderData.businessId,
                  tokenConfigId: reward.wifiTokenConfigId,
                  saleAmount: 0,
                  paymentMethod: orderData.paymentMethod || 'CASH',
                  soldBy: user.id,
                  saleChannel: 'POS',
                  orderId: order.id // MBM-406
                }, tx)
                generatedR710Tokens.push({
                  itemName: 'Free WiFi (Reward)',
                  username: tokenResult.token.username,
                  password: tokenResult.token.password,
                  packageName: tokenResult.token.tokenConfig.name || 'Reward WiFi',
                  durationValue: tokenResult.token.tokenConfig.durationValue || 0,
                  durationUnit: tokenResult.token.tokenConfig.durationUnit || 'hour_Hours',
                  expiresAt: tokenResult.token.expiresAt,
                  ssid: tokenResult.wlanSsid,
                  success: true
                })
              } catch (wifiErr) {
                // Non-critical — matches restaurant's behavior: the order still
                // completes without the token rather than failing the whole sale.
                console.warn('[Universal Orders] Free WiFi reward token generation failed (non-critical):', wifiErr)
              }
            }

            if (reward.rewardProductId) {
              try {
                const freeProduct = await tx.businessProducts.findUnique({
                  where: { id: reward.rewardProductId },
                  select: { id: true, name: true, sku: true }
                })
                if (freeProduct) {
                  await tx.businessOrderItems.create({
                    data: {
                      orderId: order.id,
                      productVariantId: null,
                      quantity: 1,
                      unitPrice: 0,
                      discountAmount: 0,
                      totalPrice: 0,
                      attributes: {
                        productId: freeProduct.id,
                        productName: freeProduct.name,
                        category: 'promo-free-item',
                        rewardCouponCode: reward.couponCode
                      }
                    }
                  })
                }
              } catch (productErr) {
                console.warn('[Universal Orders] Free reward product item creation failed (non-critical):', productErr)
              }
            }
          }
        } catch (rewardErr) {
          console.warn('[Universal Orders] Reward redemption failed (non-critical):', rewardErr)
        }
      }

      return {
        ...chargedOrder,
        items: createdItems,
        wifiTokens: generatedWifiTokens,
        r710Tokens: generatedR710Tokens,
        wifiCharged,
        wifiNotCharged,
      }
    }, { timeout: 30000 }) // Extended timeout for R710 device API calls

    // Credit business account when order is created as COMPLETED with PAID status
    // MBM-338: the WiFi part is left out — it was already deposited into the WiFi account.
    if (result.status === 'COMPLETED' && result.paymentStatus === 'PAID' && Number(result.totalAmount) - result.wifiCharged > 0) {
      try {
        await initializeBusinessAccount(orderData.businessId, 0, user.id)

        const isEcocash = orderData.paymentMethod === 'ECOCASH'
        const ecocashFeeAmount = isEcocash
          ? Number(orderData.attributes?.ecocashFeeAmount || 0)
          : 0
        // For EcoCash, credit only the base amount (fee is not business revenue)
        const creditAmount = Math.max(0, Number(result.totalAmount) - result.wifiCharged - ecocashFeeAmount)

        await processBusinessTransaction({
          businessId: orderData.businessId,
          amount: creditAmount,
          type: 'deposit',
          description: `Order revenue - ${result.orderNumber}${backEntry ? ` (back entry for ${backEntry.businessDate})` : ''}`,
          referenceId: result.id,
          referenceType: 'order',
          notes: isEcocash ? 'EcoCash order — base amount credited (fee excluded)' : 'Completed order payment received',
          createdBy: user.id
        })

        // EcoCash bucket entry is recorded at cash allocation lock (confirmed by manager), not per-order
      } catch (balanceError) {
        console.error('Failed to credit business balance for order:', balanceError)
      }
    }

    // Post-commit: track sale against any active stock take (fire-and-forget — never affects the order response)
    try {
      const activeDraft = await prisma.stockTakeDrafts.findFirst({
        where: { businessId: orderData.businessId, isStockTakeMode: true, status: 'DRAFT' },
        select: { id: true, createdById: true, title: true }
      })

      if (activeDraft) {
        // Collect barcodes from sold items (attributes.barcode covers inventory items; also check productVariant barcodes)
        const soldBarcodes: string[] = []
        for (const item of items) {
          if (item.attributes?.barcode) {
            soldBarcodes.push(item.attributes.barcode as string)
          } else if (item.productVariantId) {
            const variant = await prisma.productVariants.findUnique({
              where: { id: item.productVariantId },
              select: { barcode: true }
            })
            if (variant?.barcode) soldBarcodes.push(variant.barcode)
          }
        }

        // Mark draft dirty and flag affected items
        await prisma.stockTakeDrafts.update({
          where: { id: activeDraft.id },
          data: { salesOccurredAt: new Date(), salesCount: { increment: 1 } }
        })

        if (soldBarcodes.length > 0) {
          await prisma.stockTakeDraftItems.updateMany({
            where: { draftId: activeDraft.id, barcode: { in: soldBarcodes } },
            data: { needsReview: true }
          })
        }

        // Notify the stock take owner
        await prisma.appNotification.create({
          data: {
            userId: activeDraft.createdById,
            type: 'STOCK_TAKE_SALE_OCCURRED',
            title: 'Stock Take: Sale Processed',
            message: `A sale was processed while your stock take "${activeDraft.title ?? 'Untitled'}" is in progress. Sync required before submitting.`,
            linkUrl: `/${orderData.businessType}/inventory?tab=bulk-stock`,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
          }
        })
      }
    } catch (trackingError) {
      console.error('Stock take sale tracking failed (non-critical):', trackingError)
    }

    return NextResponse.json({
      success: true,
      data: result,
      message: 'Order created successfully'
    }, { status: 201 })

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Validation error', details: error.issues },
        { status: 400 }
      )
    }

    console.error('Error creating order:', error)
    return NextResponse.json(
      { error: 'Failed to create order', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

// PUT - Update order
export async function PUT(request: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const body = await request.json()
    const validatedData = UpdateOrderSchema.parse(body)

    const { id, refundItems, refundReason, managerOverrideId, ...updateData } = validatedData

    // Verify order exists
    const existingOrder = await prisma.businessOrders.findUnique({
      where: { id },
      include: { business_order_items: true }
    })

    if (!existingOrder) {
      return NextResponse.json(
        { error: 'Order not found' },
        { status: 404 }
      )
    }

    // Check if user has permission to manage orders in this business —
    // OR a manager-override was already verified (POS register return/
    // exchange: the logged-in session may just be a cashier, approved by a
    // real manager via ManagerOverrideModal). Re-verified here rather than
    // trusted blindly, since this endpoint's default caller (back-office
    // Orders page) is a manager's own session already.
    const isAdmin = isSystemAdmin(user)
    if (!isAdmin) {
      const userRole = getUserRoleInBusiness(user, existingOrder.businessId)
      const hasDirectRole = !!userRole && ['business-owner', 'business-manager'].includes(userRole)
      let overrideIsValidManager = false
      if (!hasDirectRole && managerOverrideId) {
        const overrideUser = await prisma.users.findUnique({
          where: { id: managerOverrideId },
          select: { id: true, isActive: true, role: true },
        })
        if (overrideUser?.isActive && overrideUser.role === 'admin') {
          overrideIsValidManager = true
        } else if (overrideUser?.isActive) {
          const overrideMembership = await prisma.businessMemberships.findFirst({
            where: {
              userId: managerOverrideId,
              businessId: existingOrder.businessId,
              isActive: true,
              role: { in: ['business-owner', 'business-manager'] },
            },
          })
          overrideIsValidManager = !!overrideMembership
        }
      }
      if (!hasDirectRole && !overrideIsValidManager) {
        return NextResponse.json(
          { error: 'Insufficient permissions to manage orders' },
          { status: 403 }
        )
      }
    }

    // Check if order can be updated based on current status
    if (existingOrder.status === 'COMPLETED' && updateData.status !== 'REFUNDED') {
      return NextResponse.json(
        { error: 'Completed orders can only be refunded' },
        { status: 409 }
      )
    }

    if (existingOrder.status === 'CANCELLED') {
      return NextResponse.json(
        { error: 'Cannot update cancelled orders' },
        { status: 409 }
      )
    }

    // Handle status changes that affect inventory
    if (updateData.status === 'CANCELLED' && existingOrder.status !== 'CANCELLED') {
      // Restore inventory for cancelled orders
      await prisma.$transaction(async (tx) => {
        for (const item of existingOrder.business_order_items) {
          await tx.productVariants.update({
            where: { id: item.productVariantId },
            data: {
              stockQuantity: {
                increment: item.quantity
              }
            }
          })

          // Create stock movement record
          await tx.businessStockMovements.create({
            data: {
              businessId: existingOrder.businessId,
              productVariantId: item.productVariantId,
              movementType: 'RETURN_IN',
              quantity: item.quantity,
              reference: existingOrder.orderNumber,
              reason: 'Order cancelled',
              businessType: existingOrder.businessType,
              attributes: {
                orderId: existingOrder.id,
                originalOrderType: existingOrder.orderType
              }
            }
          })
        }
      })
    }

    // Update the order
    const order = await prisma.businessOrders.update({
      where: { id },
      data: updateData,
      include: {
        businesses: { select: { name: true, type: true } },
        business_customers: { select: { id: true, name: true, customerNumber: true } },
        employees: { select: { id: true, fullName: true, employeeNumber: true } },
        business_order_items: {
          include: {
            product_variants: {
              include: {
                business_products: {
                  select: { name: true, productType: true }
                }
              }
            }
          }
        }
      }
    })

    // Credit business account when order is COMPLETED with PAID status
    // This tracks revenue in the business account for loan payments etc.
    const wasNotCompleted = existingOrder.status !== 'COMPLETED'
    const isNowCompleted = order.status === 'COMPLETED'
    const isPaid = order.paymentStatus === 'PAID'

    if (wasNotCompleted && isNowCompleted && isPaid) {
      try {
        // Ensure business account exists
        await initializeBusinessAccount(existingOrder.businessId, 0, user.id)

        // Credit the order amount to business account
        const orderTotal = Number(order.totalAmount)
        await processBusinessTransaction({
          businessId: existingOrder.businessId,
          amount: orderTotal,
          type: 'deposit',
          description: `Order revenue - ${order.orderNumber}`,
          referenceId: order.id,
          referenceType: 'order',
          notes: `Completed order payment received`,
          createdBy: user.id
        })
        console.log(`Credited $${orderTotal} to business ${existingOrder.businessId} for order ${order.orderNumber}`)
      } catch (balanceError) {
        console.error('Failed to credit business balance for order:', balanceError)
        // Don't fail the order update - balance can be fixed later
      }
    }

    // Handle refunds - debit the business account and restore stock
    if (updateData.status === 'REFUNDED' && existingOrder.status === 'COMPLETED') {
      try {
        let refundAmount: number
        const isPartialRefund = refundItems && refundItems.length > 0

        if (isPartialRefund) {
          // Partial refund: calculate amount from selected items
          refundAmount = 0
          for (const ri of refundItems) {
            const orderItem = existingOrder.business_order_items.find(i => i.id === ri.orderItemId)
            if (!orderItem) continue
            if (ri.quantity > orderItem.quantity) continue
            refundAmount += Number(orderItem.unitPrice) * ri.quantity
          }
        } else {
          // Full refund
          refundAmount = Number(existingOrder.totalAmount)
        }

        if (refundAmount > 0) {
          await processBusinessTransaction({
            businessId: existingOrder.businessId,
            amount: refundAmount,
            type: 'withdrawal',
            description: `Order refund - ${existingOrder.orderNumber}${isPartialRefund ? ' (partial)' : ''}`,
            referenceId: existingOrder.id,
            referenceType: 'order',
            notes: refundReason || 'Refund for completed order',
            createdBy: user.id
          })
          console.log(`Debited $${refundAmount} from business ${existingOrder.businessId} for refund`)
        }

        // Restore stock for refunded items — carries the full order item
        // (not just productVariantId) since bale/custom-bulk/inventory-item
        // sales are keyed off attributes.baleId/customBulkId/inventoryItemId,
        // not productVariantId (mirrors the decrement branches in POST above).
        const itemsToRestore = isPartialRefund
          ? refundItems.map(ri => {
              const oi = existingOrder.business_order_items.find(i => i.id === ri.orderItemId)
              return oi ? { ...oi, quantity: ri.quantity } : null
            }).filter(Boolean) as (typeof existingOrder.business_order_items[number])[]
          : existingOrder.business_order_items

        await prisma.$transaction(async (tx) => {
          for (const item of itemsToRestore) {
            const attrs = (item.attributes as any) || {}
            try {
              if (attrs.baleId) {
                if (!attrs.isBOGOFree) {
                  await tx.clothingBales.update({
                    where: { id: attrs.baleId },
                    data: { remainingCount: { increment: item.quantity } },
                  })
                }
                continue
              }
              if (attrs.customBulkId) {
                await tx.customBulkProducts.update({
                  where: { id: attrs.customBulkId },
                  data: { remainingCount: { increment: item.quantity } },
                })
                continue
              }
              if (attrs.isInventoryItem && attrs.inventoryItemId) {
                await tx.barcodeInventoryItems.update({
                  where: { id: attrs.inventoryItemId },
                  data: { stockQuantity: { increment: item.quantity } },
                })
                await tx.businessStockMovements.create({
                  data: {
                    businessId: existingOrder.businessId,
                    barcodeInventoryItemId: attrs.inventoryItemId,
                    movementType: 'RETURN_IN',
                    quantity: item.quantity,
                    reference: existingOrder.orderNumber,
                    reason: refundReason || 'Order refund',
                    businessType: existingOrder.businessType,
                    attributes: { orderId: existingOrder.id, refund: true },
                  },
                })
                continue
              }
              if (!item.productVariantId) continue // Skip virtual items (services)
              await tx.productVariants.update({
                where: { id: item.productVariantId },
                data: { stockQuantity: { increment: item.quantity } }
              })
              await tx.businessStockMovements.create({
                data: {
                  businessId: existingOrder.businessId,
                  productVariantId: item.productVariantId,
                  movementType: 'RETURN_IN',
                  quantity: item.quantity,
                  reference: existingOrder.orderNumber,
                  reason: refundReason || 'Order refund',
                  businessType: existingOrder.businessType,
                  attributes: { orderId: existingOrder.id, refund: true }
                }
              })
            } catch (stockErr) {
              console.warn(`Failed to restore stock for order item ${item.id}:`, stockErr)
            }
          }
        })

        // For partial refund: keep order COMPLETED, store refund info in attributes
        if (isPartialRefund) {
          const existingAttrs = (existingOrder.attributes as any) || {}
          const refunds = existingAttrs.refunds || []
          refunds.push({
            items: refundItems,
            reason: refundReason,
            amount: refundAmount,
            date: new Date().toISOString(),
            refundedBy: user.id
          })
          await prisma.businessOrders.update({
            where: { id },
            data: {
              status: 'COMPLETED', // Keep as completed for partial
              attributes: { ...existingAttrs, refunds, partialRefund: true }
            }
          })
        }
      } catch (balanceError) {
        console.error('Failed to process refund:', balanceError)
      }
    }

    // Transform the updated order to match expected frontend structure
    const transformedOrder = {
      ...order,
      items: order.business_order_items?.map(item => ({
        id: item.id,
        productVariantId: item.productVariantId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discountAmount: item.discountAmount,
        totalPrice: item.totalPrice,
        productName: item.product_variants?.business_products?.name || (item.attributes as any)?.productName || 'Unknown Product',
        variantName: item.product_variants?.name || (item.attributes as any)?.variantName || '',
        attributes: item.attributes
      })) || []
    }

    return NextResponse.json({
      success: true,
      data: transformedOrder,
      message: 'Order updated successfully'
    })

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Validation error', details: error.errors },
        { status: 400 }
      )
    }

    console.error('Error updating order:', error)
    return NextResponse.json(
      { error: 'Failed to update order', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}