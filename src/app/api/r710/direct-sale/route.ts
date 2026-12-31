/**
 * R710 Direct Token Sale API
 *
 * Generate and sell an R710 token on-the-fly (not from pool)
 * Creates token directly on R710 device and saves to database
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isSystemAdmin } from '@/lib/permission-utils'
import { generateAndSellR710Token } from '@/lib/r710/generate-and-sell-token'
import { getServerUser } from '@/lib/get-server-user'
import { recordDirectWifiSaleOrder } from '@/lib/r710/record-direct-sale-order'

export async function POST(request: NextRequest) {
  try {
    const user = await getServerUser()

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await request.json()
    const { businessId, tokenConfigId, saleAmount, paymentMethod, ecocashFeeAmount, ecocashTransactionCode, saleGroupId, forOrderId } = body

    if (!businessId || !tokenConfigId) {
      return NextResponse.json(
        { error: 'businessId and tokenConfigId are required' },
        { status: 400 }
      )
    }
    // Check if user has access to this business (admins have access to all businesses)
    if (!isSystemAdmin(user)) {
      const membership = await prisma.businessMemberships.findFirst({
        where: {
          businessId,
          userId: user.id,
          isActive: true
        }
      })

      if (!membership) {
        return NextResponse.json({ error: 'Access denied to this business' }, { status: 403 })
      }
    }

    // Admin-issued (long-term, zero-fee) configs are only issuable via the
    // dedicated /api/r710/tokens/issue-admin endpoint (MBM-274).
    const tokenConfig = await prisma.r710TokenConfigs.findUnique({
      where: { id: tokenConfigId },
      select: { isAdminIssued: true }
    })
    if (tokenConfig?.isAdminIssued) {
      return NextResponse.json(
        { error: 'This WiFi package is admin-issued only and cannot be sold through Direct Sale' },
        { status: 400 }
      )
    }

    // MBM-406: a free pass can be saved with the sale it was given with (picked by the cashier).
    // The sale must be in this business, not cancelled, not a WiFi-only sale, and from the last day.
    let orderId: string | undefined
    if (forOrderId && !(Number(saleAmount) > 0)) {
      const forOrder = await prisma.businessOrders.findFirst({
        where: { id: String(forOrderId), businessId, status: { not: 'CANCELLED' }, createdAt: { gte: new Date(Date.now() - 24 * 3600000) } },
        select: { id: true, attributes: true },
      })
      if (!forOrder || (forOrder.attributes as any)?.directWifiSale) {
        return NextResponse.json({ error: 'That sale cannot be used for this WiFi pass' }, { status: 400 })
      }
      orderId = forOrder.id
    }

    // Use shared utility to generate and sell token
    const result = await generateAndSellR710Token({
      businessId,
      tokenConfigId,
      saleAmount: saleAmount || 0,
      paymentMethod: paymentMethod || 'CASH',
      soldBy: user.id,
      saleChannel: 'DIRECT',
      ...(orderId ? { orderId } : {}),
      ...(ecocashFeeAmount != null ? { ecocashFeeAmount } : {}),
      ...(ecocashTransactionCode ? { ecocashTransactionCode } : {})
    })

    // MBM-338: also record it as a paid order so it counts as a business sale
    // (reports, EOD, Receipt History). Never fails the sale itself.
    let order: { id: string; orderNumber: string } | null = null
    try {
      order = await recordDirectWifiSaleOrder({
        businessId,
        user,
        saleGroupId: typeof saleGroupId === 'string' ? saleGroupId : null,
        tokenId: result.token.id,
        code: result.token.password,
        packageName: result.token.tokenConfig.name,
        tokenConfigId,
        amount: Number(saleAmount) || 0,
        paymentMethod: paymentMethod || 'CASH',
        ...(ecocashFeeAmount != null ? { ecocashFeeAmount } : {}),
        ...(ecocashTransactionCode ? { ecocashTransactionCode } : {}),
      })
    } catch (orderErr) {
      console.error('[R710 Direct Sale] could not record the sale as an order:', orderErr)
    }

    return NextResponse.json({ ...result, order }, { status: 200 })

  } catch (error) {
    console.error('[R710 Direct Sale] POST error:', error)
    const code = (error as any)?.code
    return NextResponse.json(
      {
        error: code === 'AGENT_OFFLINE' || code === 'TIMEOUT' ? error instanceof Error ? error.message : 'Device unavailable' : 'Failed to complete sale',
        code,
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    )
  }
}
