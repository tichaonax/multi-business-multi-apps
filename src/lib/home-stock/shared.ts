/**
 * MBM-408: Home / Household stock — shared server helpers.
 *
 * Household items are ordinary BusinessProducts (one ProductVariant holds the
 * quantity) in a business of type 'home'. Where an item is kept is its
 * BusinessLocations place (places nest: House › Garage › Shelf 2). Stock in
 * and out is BusinessStockMovements; medicine expiry dates are ItemExpiryBatch
 * rows on the variant. No tables of its own.
 */
import { NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { isSystemAdmin, hasPermission, type SessionUser } from '@/lib/permission-utils'

export const HOME_TYPE = 'home'
/** "Expiring soon" means within this many days */
export const EXPIRING_DAYS = 30

export type HomeAccess = { user: SessionUser; canManage: boolean; businessId: string; businessName: string }

/**
 * The signed-in user's access to a Home business: any member may look and take
 * things out; adding and editing items needs Manage Inventory (or admin).
 */
export async function getHomeAccess(businessId: string | null | undefined): Promise<HomeAccess | NextResponse> {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  const business = await prisma.businesses.findUnique({ where: { id: businessId }, select: { id: true, name: true, type: true } })
  if (!business || business.type !== HOME_TYPE) return NextResponse.json({ error: 'Not a Home business' }, { status: 404 })
  const admin = isSystemAdmin(user)
  if (!admin) {
    const membership = await prisma.businessMemberships.findFirst({ where: { userId: user.id, businessId, isActive: true }, select: { id: true } })
    if (!membership) return NextResponse.json({ error: 'Access denied to this business' }, { status: 403 })
  }
  return { user, businessId, businessName: business.name, canManage: admin || hasPermission(user, 'canManageInventory', businessId) }
}

export function needManage(a: HomeAccess): NextResponse | null {
  return a.canManage ? null : NextResponse.json({ error: 'Needs the Manage Inventory permission' }, { status: 403 })
}

export type PlaceInfo = { id: string; name: string; emoji: string | null; parentId: string | null; code: string; path: string; names: string[]; isActive: boolean }

/** Every place of the business, with its full path ("House › Garage › Shelf 2") */
export async function loadPlaces(businessId: string): Promise<Map<string, PlaceInfo>> {
  const rows = await prisma.businessLocations.findMany({
    where: { businessId },
    select: { id: true, name: true, emoji: true, parentLocationId: true, locationCode: true, isActive: true },
  })
  const byId = new Map(rows.map(r => [r.id, r]))
  const out = new Map<string, PlaceInfo>()
  for (const r of rows) {
    const names: string[] = []
    let cur: typeof r | undefined = r
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) { seen.add(cur.id); names.unshift(cur.name); cur = cur.parentLocationId ? byId.get(cur.parentLocationId) : undefined }
    out.set(r.id, { id: r.id, name: r.name, emoji: r.emoji, parentId: r.parentLocationId, code: r.locationCode, path: names.join(' › '), names, isActive: r.isActive })
  }
  return out
}

/** A place and every place inside it (any depth) */
export function placeAndInside(places: Map<string, PlaceInfo>, placeId: string): Set<string> {
  const ids = new Set([placeId])
  let grew = true
  while (grew) {
    grew = false
    for (const p of places.values()) if (p.parentId && ids.has(p.parentId) && !ids.has(p.id)) { ids.add(p.id); grew = true }
  }
  return ids
}

/** What the item screens need from a product */
export const ITEM_INCLUDE = {
  business_categories: { select: { id: true, name: true, emoji: true } },
  product_variants: { select: { id: true, stockQuantity: true, reorderLevel: true }, take: 1 },
  product_images: { select: { id: true, imageUrl: true, isPrimary: true, sortOrder: true }, orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
} satisfies Prisma.BusinessProductsInclude

export type ExpiryBatchRow = { id: string; productVariantId: string | null; quantity: number; expiryDate: Date | null; isResolved: boolean }

export function toItem(p: any, places: Map<string, PlaceInfo>, batches: ExpiryBatchRow[] = []) {
  const v = p.product_variants?.[0]
  const qty = Number(v?.stockQuantity ?? 0)
  const low = Number(v?.reorderLevel ?? 0)
  const attrs = (p.attributes && typeof p.attributes === 'object' ? p.attributes : {}) as Record<string, any>
  const value = p.costPrice === null || p.costPrice === undefined ? null : Number(p.costPrice)
  const place = p.locationId ? places.get(p.locationId) : undefined
  const now = Date.now()
  const soon = now + EXPIRING_DAYS * 86400000
  const open = batches.filter(b => !b.isResolved && b.quantity > 0 && b.expiryDate)
  const nextExpiry = open.map(b => b.expiryDate!.getTime()).sort((a, b) => a - b)[0]
  const photo = p.product_images?.[0]?.imageUrl || null
  return {
    id: p.id,
    variantId: v?.id || null,
    name: p.name,
    categoryId: p.categoryId,
    category: p.business_categories ? { id: p.business_categories.id, name: p.business_categories.name, emoji: p.business_categories.emoji } : null,
    unit: attrs.unit || 'pcs',
    serialNumber: attrs.serialNumber || '',
    model: attrs.model || '',
    notes: p.description || '',
    quantity: qty,
    lowLevel: low,
    isLow: low > 0 && qty <= low,
    value,
    totalValue: value === null ? null : Math.round(value * qty * 100) / 100,
    placeId: p.locationId || null,
    placeName: place?.name || null,
    placePath: place?.path || null,
    photoUrl: photo,
    photos: (p.product_images || []).map((i: any) => ({ id: i.id, url: i.imageUrl, isPrimary: i.isPrimary })),
    nextExpiry: nextExpiry ? new Date(nextExpiry).toISOString() : null,
    expiredQty: open.filter(b => b.expiryDate!.getTime() < now).reduce((s, b) => s + b.quantity, 0),
    expiringQty: open.filter(b => { const t = b.expiryDate!.getTime(); return t >= now && t <= soon }).reduce((s, b) => s + b.quantity, 0),
    updatedAt: p.updatedAt,
  }
}

export async function loadBatches(variantIds: string[]): Promise<Map<string, ExpiryBatchRow[]>> {
  const map = new Map<string, ExpiryBatchRow[]>()
  if (variantIds.length === 0) return map
  const rows = await prisma.itemExpiryBatch.findMany({
    where: { productVariantId: { in: variantIds }, isResolved: false },
    select: { id: true, productVariantId: true, quantity: true, expiryDate: true, isResolved: true },
    orderBy: { expiryDate: 'asc' },
  })
  for (const r of rows) {
    const k = r.productVariantId!
    if (!map.has(k)) map.set(k, [])
    map.get(k)!.push(r)
  }
  return map
}

/** The employee record of the user, if any (movements link to employees) */
export async function employeeIdOf(userId: string): Promise<string | null> {
  const e = await prisma.employees.findFirst({ where: { userId }, select: { id: true } })
  return e?.id ?? null
}

export function parseDateOnly(s: unknown): Date | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  // noon UTC so the calendar day is the same in every time zone
  const d = new Date(s + 'T12:00:00Z')
  return isNaN(d.getTime()) ? null : d
}
