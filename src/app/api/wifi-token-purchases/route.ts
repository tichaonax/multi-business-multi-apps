/**
 * MBM-406: WiFi tokens given with purchases (complimentary and paid), one row per token.
 * GET ?businessId=<id>|all &from=YYYY-MM-DD &to=YYYY-MM-DD &kind=all|complimentary|paid
 *     &linked=purchase|all &package=<name> &accessPoint=<name>
 * Permission: View WiFi Reports (admins: every business). businessId=all = every business where the user has it.
 *
 * Token sales made at the POS since MBM-406 carry their orderId. Older ones are matched here, nothing written:
 * the order line that lists the token (MBM-338 tokenIds), else the same cashier's order in the same business
 * closest in time within 5 minutes ("matched by time"). A paid quick-sell's own WiFi-only order (MBM-338,
 * attributes.directWifiSale) is never treated as the purchase. Free passes from the quick-sell are saved with the
 * sale the cashier picked (POST /api/r710/direct-sale forOrderId).
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerUser } from '@/lib/get-server-user'
import { getEffectivePermissions } from '@/lib/permission-utils'

export const dynamic = 'force-dynamic'

const MAX_ROWS = 5000
const MATCH_SECONDS = 300 // older passes: the same cashier's sale within 5 minutes (user decision 2026-12-31)

function canView(user: any, businessId: string) {
  if (user?.role === 'admin') return true
  const member = (user?.businessMemberships || []).some((m: any) => m.isActive && m.businessId === businessId)
  return member && !!(getEffectivePermissions(user, businessId) as any)?.canViewWifiReports
}

// 'hour_Hours' + 1 -> '1 hour'; 'day_Days' + 30 -> '30 days'
function r710Duration(value: number | null | undefined, unit: string | null | undefined) {
  if (!value) return ''
  const base = String(unit || '').split('_')[0] || 'hour'
  return `${value} ${base}${value === 1 ? '' : 's'}`
}
function minutesDuration(min: number | null | undefined) {
  if (!min) return ''
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`
  return `${min} min`
}

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = request.nextUrl.searchParams
  const scope = sp.get('businessId') || ''
  if (!scope) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })

  let businessIds: string[]
  if (scope === 'all') {
    const candidates = user.role === 'admin'
      ? (await prisma.businesses.findMany({ where: { isActive: true }, select: { id: true } })).map(b => b.id)
      : (user.businessMemberships || []).filter((m: any) => m.isActive && m.businessId).map((m: any) => m.businessId as string)
    businessIds = candidates.filter(id => canView(user, id))
  } else {
    businessIds = canView(user, scope) ? [scope] : []
  }
  if (!businessIds.length) return NextResponse.json({ error: 'Needs the View WiFi Reports permission' }, { status: 403 })

  const from = sp.get('from'), to = sp.get('to')
  const soldAt: any = {}
  if (from) soldAt.gte = new Date(from + 'T00:00:00')
  if (to) soldAt.lte = new Date(to + 'T23:59:59.999')
  const kind = sp.get('kind') || 'all'
  const amountWhere = kind === 'complimentary' ? { saleAmount: 0 } : kind === 'paid' ? { saleAmount: { gt: 0 } } : {}
  const baseWhere: any = { businessId: { in: businessIds }, ...(from || to ? { soldAt } : {}), ...amountWhere }

  const [r710, esp32, portals] = await Promise.all([
    prisma.r710TokenSales.findMany({
      where: baseWhere, orderBy: { soldAt: 'desc' }, take: MAX_ROWS,
      include: {
        businesses: { select: { name: true } },
        users: { select: { name: true } },
        r710_tokens: {
          select: {
            username: true, password: true, status: true, expiresAtR710: true, firstUsedAt: true, connectedMac: true,
            r710_token_configs: { select: { name: true, durationValue: true, durationUnit: true, deviceLimit: true, isAdminIssued: true } },
            r710_wlans: { select: { ssid: true, device_registry: { select: { description: true, ipAddress: true, model: true } } } },
            r710_device_tokens: { select: { macAddress: true }, orderBy: { lastSeen: 'desc' }, take: 3 },
          },
        },
      },
    }),
    prisma.wifiTokenSales.findMany({
      where: baseWhere, orderBy: { soldAt: 'desc' }, take: MAX_ROWS,
      include: {
        businesses: { select: { name: true } },
        users: { select: { name: true } },
        wifi_tokens: {
          select: {
            token: true, status: true, expiresAt: true, firstUsedAt: true, primaryMac: true,
            token_configurations: { select: { name: true, durationMinutes: true, ssid: true } },
            business_token_menu_items: { select: { durationMinutesOverride: true } },
          },
        },
      },
    }),
    prisma.portalIntegrations.findMany({ where: { businessId: { in: businessIds } }, select: { businessId: true, portalIpAddress: true } }),
  ])
  const portalIp = new Map(portals.map(p => [p.businessId, p.portalIpAddress]))

  // ---- order links: stored, else the order line listing the token, else by time ----
  type Link = { orderId: string; how: 'linked' | 'order-line' | 'time' }
  const link = new Map<string, Link>() // sale id -> order
  for (const s of [...r710, ...esp32]) if (s.orderId) link.set(s.id, { orderId: s.orderId, how: 'linked' })

  const r710Unlinked = r710.filter(s => !s.orderId)
  if (r710Unlinked.length) {
    const lineRows = await prisma.$queryRaw<{ tid: string; orderId: string }[]>`
      SELECT t.tid, i."orderId" FROM business_order_items i
      JOIN business_orders o ON o.id = i."orderId",
      LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(i.attributes->'tokenIds') = 'array' THEN i.attributes->'tokenIds' ELSE '[]'::jsonb END) AS t(tid)
      WHERE o."businessId" = ANY(${businessIds}) AND i.attributes ? 'tokenIds'
        AND t.tid = ANY(${r710Unlinked.map(s => s.tokenId)})`
    const byToken = new Map(lineRows.map(r => [r.tid, r.orderId]))
    for (const s of r710Unlinked) { const o = byToken.get(s.tokenId); if (o) link.set(s.id, { orderId: o, how: 'order-line' }) }
  }
  // Since MBM-406 every POS sale stores its order, so later sales without one (direct sales from the WiFi portal,
  // admin passes) are not guessed: only sales from before the migration ran are matched by time.
  const cut = await prisma.$queryRaw<{ finished_at: Date }[]>`SELECT finished_at FROM _prisma_migrations
    WHERE migration_name = '20261231090000_mbm406_wifi_token_sale_order' AND finished_at IS NOT NULL LIMIT 1`
  const cutover = cut[0]?.finished_at ? new Date(cut[0].finished_at).getTime() : Infinity
  const timeCandidates = [...r710, ...esp32].filter(s => !link.has(s.id) && s.soldAt.getTime() < cutover)
  const timeTable = (t: 'r710' | 'esp32') => t === 'r710' ? 'r710_token_sales' : 'wifi_token_sales'
  for (const t of ['r710', 'esp32'] as const) {
    const ids = timeCandidates.filter(s => (t === 'r710') === ('tokenId' in s)).map(s => s.id)
    if (!ids.length) continue
    const rows = await prisma.$queryRawUnsafe<{ id: string; orderId: string }[]>(
      `SELECT s.id, o.id AS "orderId" FROM ${timeTable(t)} s
       JOIN LATERAL (
         SELECT o.id FROM business_orders o
         WHERE o."businessId" = s."businessId" AND o."createdBy" = s."soldBy"
           AND coalesce(o.attributes->>'directWifiSale', '') <> 'true' AND o.status <> 'CANCELLED'
           AND o."createdAt" BETWEEN s."soldAt" - make_interval(secs => $2) AND s."soldAt" + make_interval(secs => $2)
         ORDER BY abs(extract(epoch FROM o."createdAt" - s."soldAt")) LIMIT 1
       ) o ON true
       WHERE s.id = ANY($1::text[])`, ids, MATCH_SECONDS)
    for (const r of rows) link.set(r.id, { orderId: r.orderId, how: 'time' })
  }

  const orderIds = [...new Set([...link.values()].map(l => l.orderId))]
  const orders = orderIds.length ? await prisma.businessOrders.findMany({
    where: { id: { in: orderIds } },
    select: {
      id: true, orderNumber: true, totalAmount: true, paymentMethod: true, createdAt: true, attributes: true, status: true,
      business_customers: { select: { name: true, customerNumber: true } },
      business_order_items: { select: { quantity: true, totalPrice: true, attributes: true } },
    },
  }) : []
  const orderById = new Map(orders.map(o => [o.id, o]))

  const now = Date.now()
  const rows = [
    ...r710.map(s => {
      const t = s.r710_tokens, cfg = t?.r710_token_configs, ap = t?.r710_wlans?.device_registry
      const expired = t?.status === 'EXPIRED' || (!!t?.expiresAtR710 && t.expiresAtR710.getTime() < now && !!t.firstUsedAt)
      return {
        id: s.id, system: 'R710', tokenId: s.tokenId, businessId: s.businessId, business: s.businesses?.name || '',
        soldAt: s.soldAt, soldBy: s.users?.name || '', amount: Number(s.saleAmount), paymentMethod: s.paymentMethod,
        packageName: cfg?.name || '', duration: r710Duration(cfg?.durationValue, cfg?.durationUnit), deviceLimit: cfg?.deviceLimit ?? null,
        adminIssued: !!cfg?.isAdminIssued,
        ssid: t?.r710_wlans?.ssid || '', accessPoint: ap ? `${ap.description || ap.model || 'R710'} (${ap.ipAddress})` : '',
        code: t?.password || '', username: t?.username || '',
        status: expired ? 'EXPIRED' : t?.firstUsedAt ? 'USED' : (t?.status || ''),
        firstUsedAt: t?.firstUsedAt || null, expiresAt: t?.expiresAtR710 || null,
        devices: [...new Set([...(t?.r710_device_tokens || []).map(d => d.macAddress), ...(t?.connectedMac ? [t.connectedMac] : [])])],
        tokenInOrderLine: false,
      }
    }),
    ...esp32.map(s => {
      const t = s.wifi_tokens, cfg = t?.token_configurations
      const minutes = t?.business_token_menu_items?.durationMinutesOverride || cfg?.durationMinutes
      return {
        id: s.id, system: 'ESP32', tokenId: s.wifiTokenId, businessId: s.businessId, business: s.businesses?.name || '',
        soldAt: s.soldAt, soldBy: s.users?.name || '', amount: Number(s.saleAmount), paymentMethod: s.paymentMethod,
        packageName: cfg?.name || '', duration: minutesDuration(minutes), deviceLimit: null, adminIssued: false,
        ssid: cfg?.ssid || '', accessPoint: portalIp.get(s.businessId) ? `ESP32 portal (${portalIp.get(s.businessId)})` : 'ESP32 portal',
        code: t?.token || '', username: '',
        status: t?.status === 'EXPIRED' || (t?.expiresAt && t.expiresAt.getTime() < now) ? 'EXPIRED' : t?.firstUsedAt ? 'USED' : (t?.status || ''),
        firstUsedAt: t?.firstUsedAt || null, expiresAt: t?.expiresAt || null,
        devices: t?.primaryMac ? [t.primaryMac] : [],
        tokenInOrderLine: false,
      }
    }),
  ].map(r => {
    const l0 = link.get(r.id)
    const o0 = l0 ? orderById.get(l0.orderId) : undefined
    // A paid quick-sell's own WiFi-only order is not a purchase the pass came with
    const wifiOnly = !!(o0?.attributes as any)?.directWifiSale
    const l = wifiOnly ? undefined : l0
    const o = wifiOnly ? undefined : o0
    const lines = o?.business_order_items || []
    const tokenLine = lines.find(i => Array.isArray((i.attributes as any)?.tokenIds) && (i.attributes as any).tokenIds.includes(r.tokenId))
    const items = lines
      .filter(i => !(i.attributes as any)?.r710Token && !(i.attributes as any)?.wifiToken)
      .map(i => `${Number(i.quantity)}× ${(i.attributes as any)?.productName || 'item'}`)
    // How the token was given
    let given: string
    if (r.adminIssued) given = 'Long-term pass (admin)'
    else if (!o) given = r.amount > 0 ? 'Sold on its own' : 'Free, no purchase found'
    else if (tokenLine) given = r.amount > 0 ? 'Bought with the purchase'
      : /today's special/i.test(String((tokenLine.attributes as any)?.productName || '')) ? "With today's special" : 'Complimentary package'
    else if (r.amount > 0) given = 'Bought with the purchase'
    else if ((o.attributes as any)?.rewardCouponCode) given = 'Loyalty reward'
    else if (lines.some(i => (i.attributes as any)?.isCombo)) given = 'With a combo'
    else given = 'Complimentary'
    return {
      ...r,
      given,
      complimentary: r.amount === 0,
      match: l?.how || null, // linked | order-line | time | null
      order: o ? {
        id: o.id, orderNumber: o.orderNumber, total: Number(o.totalAmount), paymentMethod: o.paymentMethod, createdAt: o.createdAt,
        status: o.status, customer: o.business_customers ? `${o.business_customers.name}${o.business_customers.customerNumber ? ` (${o.business_customers.customerNumber})` : ''}` : null,
        items,
      } : null,
    }
  })

  // Filters that need the joined data
  const linked = sp.get('linked') || 'purchase'
  const pkg = sp.get('package') || '', ap = sp.get('accessPoint') || ''
  const data = rows
    .filter(r => linked === 'all' || !!r.order)
    .filter(r => !pkg || r.packageName === pkg)
    .filter(r => !ap || r.accessPoint === ap)
    .sort((a, b) => +new Date(b.soldAt) - +new Date(a.soldAt))

  const purchaseIds = new Set(data.filter(r => r.order).map(r => r.order!.id))
  const summary = {
    tokens: data.length,
    complimentary: data.filter(r => r.complimentary).length,
    paid: data.filter(r => !r.complimentary).length,
    wifiRevenue: data.reduce((n, r) => n + r.amount, 0),
    purchases: purchaseIds.size,
    purchasesValue: Array.from(data.filter(r => r.order).reduce((m, r) => m.set(r.order!.id, r.order!.total), new Map<string, number>())
      .values()).reduce((n, v) => n + v, 0),
    matchedByTime: data.filter(r => r.match === 'time').length,
    truncated: r710.length >= MAX_ROWS || esp32.length >= MAX_ROWS,
  }
  // Choices for the filters (from every row in range, before the package/access point filters)
  const packages = [...new Set(rows.map(r => r.packageName).filter(Boolean))].sort()
  const accessPoints = [...new Set(rows.map(r => r.accessPoint).filter(Boolean))].sort()
  const businesses = scope === 'all'
    ? await prisma.businesses.findMany({ where: { id: { in: businessIds } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
    : []

  return NextResponse.json({ data, summary, packages, accessPoints, businesses })
}
