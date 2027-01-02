import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { emitNotification } from '@/lib/notifications/notification-emitter'
import { HOME_TYPE, getHomeAccess, needManage, employeeIdOf, parseDateOnly, loadPlaces } from '@/lib/home-stock/shared'

type Ctx = { params: Promise<{ id: string }> }

// MBM-408 POST /api/home-stock/items/[id]/stock
// Body: { action, quantity?, person?, reason?, expiryDate?, placeId?, batchId? }
//   add     — more stock (+ expiry date for medicine)              needs Manage Inventory
//   take    — taken out for use (who, what for); soonest expiry first   any member
//   return  — put back (a borrowed tool)                                any member
//   throw   — thrown away: an expiry batch (batchId) or a quantity needs Manage Inventory
//   move    — stored somewhere else (placeId, blank = no place)    needs Manage Inventory
//   count   — counted: set the quantity to what is really there    needs Manage Inventory
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params
    const p = await prisma.businessProducts.findFirst({
      where: { id, businessType: HOME_TYPE, isActive: true },
      include: { product_variants: { select: { id: true, stockQuantity: true, reorderLevel: true }, take: 1 } },
    })
    if (!p) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
    const v = p.product_variants[0]
    if (!v) return NextResponse.json({ error: 'This item has no stock record' }, { status: 400 })
    const a = await getHomeAccess(p.businessId)
    if (a instanceof NextResponse) return a

    const body = await request.json()
    const action = String(body.action || '')
    if (['add', 'throw', 'move', 'count'].includes(action)) {
      const denied = needManage(a)
      if (denied) return denied
    } else if (!['take', 'return'].includes(action)) {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    }

    const stock = Number(v.stockQuantity)
    const qty = Math.floor(Number(body.quantity) || 0)
    const person = String(body.person || '').trim() || null
    const reason = String(body.reason || '').trim() || null
    const by = a.user.name || a.user.email || null
    const employeeId = await employeeIdOf(a.user.id)
    const base = { businessId: p.businessId, businessProductId: p.id, productVariantId: v.id, employeeId, businessType: HOME_TYPE }
    const now = new Date()

    /** Takes qty out of the open expiry batches, soonest expiry first */
    const drawBatches = async (tx: any, n: number) => {
      let left = n
      const open = await tx.itemExpiryBatch.findMany({ where: { productVariantId: v.id, isResolved: false, quantity: { gt: 0 } }, orderBy: { expiryDate: 'asc' } })
      for (const b of open) {
        if (left <= 0) break
        const use = Math.min(left, b.quantity)
        left -= use
        const rest = b.quantity - use
        await tx.itemExpiryBatch.update({ where: { id: b.id }, data: rest > 0 ? { quantity: rest } : { quantity: 0, isResolved: true, resolvedAt: now } })
      }
    }

    let newStock = stock
    if (action === 'add') {
      if (qty <= 0) return NextResponse.json({ error: 'How many? Enter a number above 0' }, { status: 400 })
      const expiryDate = body.expiryDate ? parseDateOnly(body.expiryDate) : null
      if (body.expiryDate && !expiryDate) return NextResponse.json({ error: 'Expiry date is not valid' }, { status: 400 })
      newStock = stock + qty
      await prisma.$transaction(async tx => {
        await tx.productVariants.update({ where: { id: v.id }, data: { stockQuantity: { increment: qty }, updatedAt: now } })
        await tx.businessStockMovements.create({ data: { ...base, movementType: 'PURCHASE_RECEIVED', quantity: qty, unitCost: p.costPrice, reason, attributes: { by } } })
        if (expiryDate) await tx.itemExpiryBatch.create({ data: { businessId: p.businessId, productVariantId: v.id, quantity: qty, expiryDate, createdBy: a.user.id, batchNote: reason } })
      })
    } else if (action === 'take') {
      if (qty <= 0) return NextResponse.json({ error: 'How many? Enter a number above 0' }, { status: 400 })
      if (qty > stock) return NextResponse.json({ error: `Only ${stock} left` }, { status: 400 })
      newStock = stock - qty
      await prisma.$transaction(async tx => {
        await tx.productVariants.update({ where: { id: v.id }, data: { stockQuantity: { decrement: qty }, updatedAt: now } })
        await tx.businessStockMovements.create({ data: { ...base, movementType: 'INTERNAL_USE', quantity: -qty, reason, attributes: { by, person: person || by } } })
        await drawBatches(tx, qty)
      })
    } else if (action === 'return') {
      if (qty <= 0) return NextResponse.json({ error: 'How many? Enter a number above 0' }, { status: 400 })
      newStock = stock + qty
      await prisma.$transaction(async tx => {
        await tx.productVariants.update({ where: { id: v.id }, data: { stockQuantity: { increment: qty }, updatedAt: now } })
        await tx.businessStockMovements.create({ data: { ...base, movementType: 'RETURN_IN', quantity: qty, reason, attributes: { by, person: person || by } } })
      })
    } else if (action === 'throw') {
      let n = qty
      let batch: any = null
      if (body.batchId) {
        batch = await prisma.itemExpiryBatch.findFirst({ where: { id: body.batchId, productVariantId: v.id, isResolved: false } })
        if (!batch) return NextResponse.json({ error: 'That batch was not found' }, { status: 400 })
        n = Math.min(batch.quantity, stock)
      }
      if (n <= 0 && !batch) return NextResponse.json({ error: 'How many? Enter a number above 0' }, { status: 400 })
      if (n > stock) return NextResponse.json({ error: `Only ${stock} left` }, { status: 400 })
      newStock = stock - n
      await prisma.$transaction(async tx => {
        if (n > 0) {
          await tx.productVariants.update({ where: { id: v.id }, data: { stockQuantity: { decrement: n }, updatedAt: now } })
          await tx.businessStockMovements.create({
            data: { ...base, movementType: batch ? 'EXPIRED' : 'DAMAGE', quantity: -n, reason: reason || (batch ? 'Expired' : null), attributes: { by, ...(batch ? { batchId: batch.id, expiryDate: batch.expiryDate } : {}) } },
          })
        }
        if (batch) await tx.itemExpiryBatch.update({ where: { id: batch.id }, data: { quantity: 0, isResolved: true, resolvedAt: now } })
        else await drawBatches(tx, n)
      })
    } else if (action === 'move') {
      const to = body.placeId || null
      if (to) {
        const place = await prisma.businessLocations.findFirst({ where: { id: to, businessId: p.businessId }, select: { id: true } })
        if (!place) return NextResponse.json({ error: 'That place was not found' }, { status: 400 })
      }
      if (to === p.locationId) return NextResponse.json({ error: 'It is already kept there' }, { status: 400 })
      await prisma.$transaction(async tx => {
        await tx.businessProducts.update({ where: { id: p.id }, data: { locationId: to, updatedAt: now } })
        await tx.businessStockMovements.create({ data: { ...base, movementType: 'ADJUSTMENT', quantity: 0, reference: 'Moved', reason, attributes: { by, move: true, fromPlaceId: p.locationId, toPlaceId: to } } })
      })
    } else if (action === 'count') {
      if (qty < 0 || body.quantity === '' || body.quantity === undefined) return NextResponse.json({ error: 'Enter how many are really there (0 or more)' }, { status: 400 })
      const diff = qty - stock
      if (diff === 0) return NextResponse.json({ error: `The count is already ${stock}` }, { status: 400 })
      newStock = qty
      await prisma.$transaction(async tx => {
        await tx.productVariants.update({ where: { id: v.id }, data: { stockQuantity: qty, updatedAt: now } })
        await tx.businessStockMovements.create({ data: { ...base, movementType: 'ADJUSTMENT', quantity: diff, reference: 'Counted', reason, attributes: { by, counted: qty, was: stock } } })
        if (diff < 0) await drawBatches(tx, -diff)
      })
    }

    // Low stock: tell the household's members, once, when the item drops to its level
    const level = Number(v.reorderLevel || 0)
    if (level > 0 && newStock <= level && stock > level) {
      try {
        const members = await prisma.businessMemberships.findMany({ where: { businessId: p.businessId, isActive: true }, select: { userId: true } })
        const places = await loadPlaces(p.businessId)
        const where = p.locationId ? places.get(p.locationId)?.path : null
        if (members.length) {
          await emitNotification({
            userIds: members.map(m => m.userId),
            type: 'LOW_STOCK',
            title: newStock === 0 ? `Run out: ${p.name}` : `Running low: ${p.name}`,
            message: `${p.name}: ${newStock} left (low at ${level})${where ? ` · kept in ${where}` : ''}.`,
            linkUrl: '/home/low-stock',
            metadata: { businessId: p.businessId, productId: p.id, currentStock: newStock, reorderLevel: level },
          })
        }
      } catch (e) {
        console.error('[home-stock] low-stock notice failed:', e)
      }
    }

    return NextResponse.json({ success: true, quantity: newStock })
  } catch (error) {
    console.error('[home-stock] stock action failed:', error)
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
  }
}
