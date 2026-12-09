/**
 * Universal Daily Sales Summary API
 * GET: Get daily sales summary for any business type
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { hasPermission, isSystemAdmin } from '@/lib/permission-utils'
import { getServerUser } from '@/lib/get-server-user'
import { getTimezoneOffsetMs, getTodayInTimezone } from '@/lib/timezone-utils'
import { buildItemSales } from '@/lib/reports/item-sales'
import { safeTimeZone } from '@/lib/receipts/receipt-groups'

export async function GET(request: NextRequest) {
  try {
    const user = await getServerUser()

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const businessId = searchParams.get('businessId')
    const businessType = searchParams.get('businessType')
    const timezone = searchParams.get('timezone') || Intl.DateTimeFormat().resolvedOptions().timeZone
    const requestedDate = searchParams.get('date') // Optional: specific date for historical reports
    const startDate = searchParams.get('startDate') // Optional: start date for date range
    const endDate = searchParams.get('endDate') // Optional: end date for date range
    const employeeId = searchParams.get('employeeId') // Optional: filter by sales person
    const includeItems = searchParams.get('includeItems') === '1' // MBM-344: items sold, for the item sales report

    if (!businessId) {
      return NextResponse.json({ error: 'businessId required' }, { status: 400 })
    }
    // Check if user has permission to access financial data for this business
    if (!isSystemAdmin(user) && !hasPermission(user, 'canAccessFinancialData', businessId)) {
      return NextResponse.json({ error: 'Insufficient permissions to access financial data' }, { status: 403 })
    }

    // Get business day (date range, requested date, or today)
    let start: Date, end: Date, dateStr: string

    if (startDate && endDate) {
      // Date range query: use provided start and end dates in the given timezone
      const [startYear, startMonth, startDay] = startDate.split('-').map(Number)
      const [endYear, endMonth, endDay] = endDate.split('-').map(Number)
      const startMidnightUTC = Date.UTC(startYear, startMonth - 1, startDay, 0, 0, 0)
      const endMidnightUTC = Date.UTC(endYear, endMonth - 1, endDay + 1, 0, 0, 0) // start of day AFTER endDate
      const startOffsetMs = getTimezoneOffsetMs(timezone, new Date(startMidnightUTC))
      const endOffsetMs = getTimezoneOffsetMs(timezone, new Date(endMidnightUTC))
      start = new Date(startMidnightUTC - startOffsetMs)
      end = new Date(endMidnightUTC - endOffsetMs)
      dateStr = `${startDate} to ${endDate}`
    } else if (requestedDate) {
      // Historical report: use the requested date in the given timezone
      const [year, month, day] = requestedDate.split('-').map(Number)
      const midnightUTC = Date.UTC(year, month - 1, day, 0, 0, 0)
      const offsetMs = getTimezoneOffsetMs(timezone, new Date(midnightUTC))
      start = new Date(midnightUTC - offsetMs)
      end = new Date(start.getTime() + 24 * 60 * 60 * 1000)
      dateStr = requestedDate
    } else {
      // Current day report in the client's timezone
      const today = getTodayInTimezone(timezone)
      start = today.start
      end = today.end
      dateStr = today.dateStr
    }

    // Build where clause - include manual backdated entries via transactionDate
    const baseWhere: any = { businessId, status: { not: 'CANCELLED' } }
    if (businessType) baseWhere.businessType = businessType
    if (employeeId) baseWhere.employeeId = employeeId

    const orderInclude = {
      business_order_items: {
        include: {
          product_variants: {
            include: {
              business_products: {
                select: {
                  categoryId: true,
                  business_categories: {
                    select: {
                      id: true,
                      name: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
      employees: {
        select: {
          id: true,
          fullName: true,
          employeeNumber: true,
        },
      },
      creator: {
        select: {
          id: true,
          name: true,
        },
      },
    }

    // Query orders for the period.
    //
    // Vehicle service jobs use two-step billing (bill now, collect payment
    // later — see /api/vehicle-service/jobs/[jobId]/bill and
    // .../collect-payment): an order can be created (billed) on one day and
    // actually paid days later, setting `paidAt` at that point. For a CASH
    // reconciliation report, an order belongs to the day money actually
    // moved, not the day it was created — so an order with paidAt set
    // belongs to the day paidAt falls on, full stop, regardless of when
    // this report is viewed (this must be a pure function of the order's
    // own final state, not "was it already fetched under the old
    // createdAt-based query" — an earlier version of this fix filtered
    // unpaid vehicle_service orders out by their CURRENT paymentStatus,
    // which double-counted them once paid: re-viewing the billing day's
    // report after payment was collected would show it again there too,
    // since paymentStatus was PAID by then). An order with no paidAt is
    // either a synchronous-payment order (every other business type, where
    // paidAt is never set) or a vehicle_service order that's been billed
    // but genuinely never paid — the latter is excluded entirely, since no
    // cash has moved for it on any day yet.
    let orders: any[]
    try {
      orders = await prisma.businessOrders.findMany({
        where: {
          ...baseWhere,
          OR: [
            { paidAt: { gte: start, lt: end } },
            {
              paidAt: null,
              NOT: { AND: [{ businessType: 'vehicle_service' }, { paymentStatus: { not: 'PAID' } }] },
              OR: [
                { transactionDate: { gte: start, lt: end } },
                { transactionDate: null, createdAt: { gte: start, lt: end } },
              ],
            },
          ],
        },
        include: orderInclude,
      })
    } catch {
      orders = await prisma.businessOrders.findMany({
        where: {
          ...baseWhere,
          OR: [
            { paidAt: { gte: start, lt: end } },
            {
              paidAt: null,
              NOT: { AND: [{ businessType: 'vehicle_service' }, { paymentStatus: { not: 'PAID' } }] },
              createdAt: { gte: start, lt: end },
            },
          ],
        },
        include: orderInclude,
      })
    }

    // Filter out EXPENSE_ACCOUNT (meal program subsidy) and CANCELLED orders
    const regularOrders = orders.filter(order =>
      (order.paymentMethod as string)?.toUpperCase() !== 'EXPENSE_ACCOUNT' &&
      order.status !== 'CANCELLED'
    )

    // Calculate totals (regular orders only)
    const totalOrders = regularOrders.length
    const totalSales = regularOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0)
    const totalTax = regularOrders.reduce((sum, order) => sum + Number(order.taxAmount || 0), 0)
    const totalDiscount = regularOrders.reduce((sum, order) => sum + Number(order.discountAmount || 0), 0)
    const subtotal = regularOrders.reduce((sum, order) => sum + Number(order.subtotal || 0), 0)
    // MBM-396: of which entered later from paper (back entry, or the older manual entry)
    const backEnteredOrders = regularOrders.filter(order => order.isManualEntry)
    const backEntered = {
      count: backEnteredOrders.length,
      total: backEnteredOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
    }

    // Group by payment method (regular orders only — EXPENSE_ACCOUNT shown in meal program section)
    const paymentMethods: Record<string, { count: number; total: number }> = {}
    regularOrders.forEach(order => {
      const method = (order.paymentMethod || 'UNKNOWN').toUpperCase()
      if (!paymentMethods[method]) {
        paymentMethods[method] = { count: 0, total: 0 }
      }
      paymentMethods[method].count++
      paymentMethods[method].total += Number(order.totalAmount || 0)
    })

    // EcoCash breakdown — gross (inc. fee), fee portion, and net revenue
    const ecocashOrders = regularOrders.filter(o => (o.paymentMethod || '').toUpperCase() === 'ECOCASH')
    const ecocashBreakdown = ecocashOrders.length > 0 ? (() => {
      const grossTotal = ecocashOrders.reduce((s, o) => s + Number(o.totalAmount || 0), 0)
      const fees = ecocashOrders.reduce((s, o) => s + Number((o.attributes as any)?.ecocashFeeAmount || 0), 0)
      return { count: ecocashOrders.length, grossTotal, fees, netTotal: grossTotal - fees }
    })() : null

    // Group by employee/salesperson (regular orders only)
    // Prefer employeeId, fall back to createdBy (userId) for non-employee salespeople
    // A login linked to an employee counts as that employee, so orders made
    // before the link (user id only) don't split one person into two rows.
    const unlinkedCreatorIds = [...new Set(regularOrders.filter(o => !o.employeeId && o.createdBy).map(o => o.createdBy as string))]
    const employeeByUserId = new Map(
      (unlinkedCreatorIds.length > 0
        ? await prisma.employees.findMany({
            where: { userId: { in: unlinkedCreatorIds } },
            select: { id: true, userId: true, fullName: true, employeeNumber: true },
          })
        : []
      ).map(e => [e.userId as string, e])
    )
    const employeeSales: Record<string, { name: string; employeeNumber: string; orders: number; sales: number }> = {}
    regularOrders.forEach(order => {
      const linkedEmployee = !order.employeeId && order.createdBy ? employeeByUserId.get(order.createdBy) : undefined
      const repId = order.employeeId || linkedEmployee?.id || order.createdBy || 'unknown'
      const employeeName = order.employees?.fullName || linkedEmployee?.fullName || order.creator?.name || (order.attributes as any)?.employeeName || 'Walk-in/Unknown'
      const employeeNumber = order.employees?.employeeNumber || linkedEmployee?.employeeNumber || ''

      if (!employeeSales[repId]) {
        employeeSales[repId] = {
          name: employeeName,
          employeeNumber: employeeNumber,
          orders: 0,
          sales: 0
        }
      }
      employeeSales[repId].orders++
      employeeSales[repId].sales += Number(order.totalAmount || 0)
    })

    // Batch-resolve categories for items without product_variants link
    // (e.g., restaurant POS orders that store productId in attributes)
    const noVariantProductIds = new Set<string>()
    regularOrders.forEach(order => {
      order.business_order_items.forEach((item: any) => {
        if (!item.product_variants) {
          const attrs = item.attributes as any
          if (attrs?.productId) noVariantProductIds.add(attrs.productId as string)
        }
      })
    })

    let noVariantProductMap = new Map<string, any>()
    if (noVariantProductIds.size > 0) {
      const products = await prisma.businessProducts.findMany({
        where: { id: { in: Array.from(noVariantProductIds) } },
        select: {
          id: true,
          name: true,
          categoryId: true,
          business_categories: { select: { id: true, name: true } },
        },
      })
      noVariantProductMap = new Map(products.map(p => [p.id, p]))
    }

    // Group by category (regular orders only)
    const categoryBreakdown: Record<
      string,
      { name: string; itemCount: number; totalSales: number }
    > = {}

    regularOrders.forEach(order => {
      // Check if order has category data in attributes (from seed data)
      const orderAttributes = order.attributes as any
      if (orderAttributes?.categories && Array.isArray(orderAttributes.categories)) {
        orderAttributes.categories.forEach((cat: any) => {
          const categoryName = cat.name || 'Uncategorized'
          const categoryId = categoryName.toLowerCase().replace(/\s+/g, '-')

          if (!categoryBreakdown[categoryId]) {
            categoryBreakdown[categoryId] = {
              name: categoryName,
              itemCount: 0,
              totalSales: 0,
            }
          }

          categoryBreakdown[categoryId].itemCount += cat.quantity || 0
          categoryBreakdown[categoryId].totalSales += Number(cat.total || 0)
        })
      } else {
        // Product-based category lookup
        order.business_order_items.forEach((item: any) => {
          let product = item.product_variants?.business_products
          let category = product?.business_categories

          // Fallback: resolve from attributes.productId if no variant link
          const attrs = item.attributes as any
          if (!product) {
            const resolvedProduct = attrs?.productId ? noVariantProductMap.get(attrs.productId) : null
            if (resolvedProduct) {
              product = resolvedProduct
              category = resolvedProduct.business_categories
            }
          }

          // Final fallback: category name stored directly in item attributes (e.g. grocery inventory items)
          const attrCategory = !category ? (attrs?.category as string | undefined) : undefined
          const categoryId = category?.id || (attrCategory ? attrCategory.toLowerCase().replace(/\s+/g, '-') : null) || item.notes?.toLowerCase().replace(/\s+/g, '-') || 'uncategorized'
          const categoryName = category?.name || attrCategory || item.notes || 'Uncategorized'

          if (!categoryBreakdown[categoryId]) {
            categoryBreakdown[categoryId] = {
              name: categoryName,
              itemCount: 0,
              totalSales: 0,
            }
          }

          categoryBreakdown[categoryId].itemCount += item.quantity
          categoryBreakdown[categoryId].totalSales += Number(item.totalPrice || 0)
        })
      }
    })

    // Group by order status (regular orders only)
    const orderStatusBreakdown: Record<string, { count: number; total: number }> = {}
    regularOrders.forEach(order => {
      const status = order.status || 'UNKNOWN'
      if (!orderStatusBreakdown[status]) {
        orderStatusBreakdown[status] = { count: 0, total: 0 }
      }
      orderStatusBreakdown[status].count++
      orderStatusBreakdown[status].total += Number(order.totalAmount || 0)
    })

    // Calculate hourly breakdown (regular orders only)
    const hourlyBreakdown: Record<number, { hour: number; orders: number; sales: number }> = {}
    regularOrders.forEach(order => {
      const hour = new Date(order.createdAt).getHours()
      if (!hourlyBreakdown[hour]) {
        hourlyBreakdown[hour] = { hour, orders: 0, sales: 0 }
      }
      hourlyBreakdown[hour].orders++
      hourlyBreakdown[hour].sales += Number(order.totalAmount || 0)
    })

    // Calculate daily breakdown (regular orders only, for date range trends)
    const dailyBreakdown: Record<string, { date: string; orders: number; sales: number }> = {}
    regularOrders.forEach(order => {
      const orderDate = order.transactionDate || order.createdAt
      const dayStr = new Date(orderDate).toISOString().split('T')[0]
      if (!dailyBreakdown[dayStr]) {
        dailyBreakdown[dayStr] = { date: dayStr, orders: 0, sales: 0 }
      }
      dailyBreakdown[dayStr].orders++
      dailyBreakdown[dayStr].sales += Number(order.totalAmount || 0)
    })

    // MBM-344: one row per item sold, from these same orders (opt-in)
    // MBM-362: byDay=1 → one row per item per day (the Item Sales report over a range)
    const itemSales = includeItems
      ? await buildItemSales(regularOrders, businessId, searchParams.get('byDay') === '1' ? { byDayTimeZone: safeTimeZone(timezone) } : undefined)
      : undefined

    return NextResponse.json({
      success: true,
      data: {
        ...(itemSales ? { itemSales } : {}),
        businessDay: {
          date: dateStr,
          start: start.toISOString(),
          end: end.toISOString(),
        },
        summary: {
          totalOrders,
          totalSales,
          subtotal,
          totalTax,
          totalDiscount,
          averageOrderValue: totalOrders > 0 ? totalSales / totalOrders : 0,
          receiptsIssued: totalOrders,
          backEntered,
        },
        paymentMethods,
        ecocashBreakdown,
        employeeSales: Object.values(employeeSales).sort(
          (a, b) => b.sales - a.sales
        ),
        categoryBreakdown: Object.values(categoryBreakdown).sort(
          (a, b) => b.totalSales - a.totalSales
        ),
        orderStatusBreakdown,
        hourlyBreakdown: Object.values(hourlyBreakdown).sort(
          (a, b) => a.hour - b.hour
        ),
        dailyBreakdown: Object.values(dailyBreakdown).sort(
          (a, b) => a.date.localeCompare(b.date)
        ),
      },
    })
  } catch (error) {
    console.error('Error fetching daily sales:', error)
    return NextResponse.json(
      {
        error: 'Failed to fetch daily sales',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    )
  }
}
