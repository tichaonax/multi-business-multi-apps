import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isSystemAdmin} from '@/lib/permission-utils'
import { getServerUser } from '@/lib/get-server-user'
import { businessRegistrationClosedResponse } from '@/lib/business-registration'

// Admin PUT/DELETE for /api/admin/businesses/[id]
interface RouteParams {
  params: Promise<{ id: string }>
}

export async function PUT(req: NextRequest, { params }: RouteParams) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    if (!id) return NextResponse.json({ error: 'Missing business id' }, { status: 400 })

    // Allow system admins OR the owner of this specific business
    if (!isSystemAdmin(user)) {
      const membership = await prisma.businessMemberships.findFirst({
        where: { businessId: id, userId: user.id, isActive: true }
      })
      const canEdit = membership?.role === 'owner' ||
        (membership?.permissions as any)?.canEditBusiness === true
      if (!canEdit) {
        return NextResponse.json({ error: 'Only system administrators or business owners can update this business' }, { status: 403 })
      }
    }

    const payload = await req.json()
    const name = typeof payload.name === 'string' ? payload.name.trim() : undefined
    const type = typeof payload.type === 'string' ? payload.type.trim() : undefined
    const description = payload.description == null ? null : String(payload.description).trim()

    const updateData: any = {}
    if (name) updateData.name = name
    if (type) updateData.type = type
    if (payload.hasOwnProperty('description')) updateData.description = description
    if (payload.hasOwnProperty('isActive')) updateData.isActive = !!payload.isActive
    if (payload.hasOwnProperty('wifiIntegrationEnabled')) updateData.wifiIntegrationEnabled = !!payload.wifiIntegrationEnabled
    // MBM-287: consistent business colour identification across the
    // dashboard, Cash Bucket, and reports. Nullable — clearing it back to
    // null reverts to the deterministic hash-of-id fallback palette.
    if (payload.hasOwnProperty('displayColor')) {
      const color = payload.displayColor || null // '' from a cleared colour picker means "no override", same as null
      if (color !== null && !/^#[0-9A-Fa-f]{6}$/.test(color)) {
        return NextResponse.json({ error: 'displayColor must be a hex colour like #2563eb, or null' }, { status: 400 })
      }
      updateData.displayColor = color
    }

    // Business contact information
    if (payload.hasOwnProperty('address')) {
      updateData.address = payload.address?.trim() || null
    }
    if (payload.hasOwnProperty('phone')) {
      updateData.phone = payload.phone?.trim() || null
    }
    if (payload.hasOwnProperty('ecocashEnabled')) {
      updateData.ecocashEnabled = !!payload.ecocashEnabled
    }
    if (payload.hasOwnProperty('ecocashFeeType')) {
      updateData.ecocashFeeType = payload.ecocashFeeType || 'FIXED'
    }
    if (payload.hasOwnProperty('ecocashFeeValue')) {
      updateData.ecocashFeeValue = payload.ecocashFeeValue !== undefined && payload.ecocashFeeValue !== '' ? parseFloat(payload.ecocashFeeValue) : null
    }
    if (payload.hasOwnProperty('ecocashMinimumFee')) {
      updateData.ecocashMinimumFee = payload.ecocashMinimumFee !== undefined && payload.ecocashMinimumFee !== '' ? parseFloat(payload.ecocashMinimumFee) : 0
    }
    if (payload.hasOwnProperty('cashRoundingEnabled')) {
      updateData.cashRoundingEnabled = !!payload.cashRoundingEnabled
    }
    if (payload.hasOwnProperty('cashRoundingStep')) {
      updateData.cashRoundingStep = payload.cashRoundingStep !== undefined && payload.cashRoundingStep !== '' ? parseFloat(payload.cashRoundingStep) : 0.50
    }
    if (payload.hasOwnProperty('cashRoundingUpThreshold')) {
      updateData.cashRoundingUpThreshold = payload.cashRoundingUpThreshold !== undefined && payload.cashRoundingUpThreshold !== '' ? parseFloat(payload.cashRoundingUpThreshold) : 0.05
    }
    if (payload.hasOwnProperty('cashRoundingMaxDownDiscount')) {
      updateData.cashRoundingMaxDownDiscount = payload.cashRoundingMaxDownDiscount !== undefined && payload.cashRoundingMaxDownDiscount !== '' ? parseFloat(payload.cashRoundingMaxDownDiscount) : 0.10
    }
    // MBM-403: drawer float (cash always left in the drawer when internal loans are repaid)
    if (payload.hasOwnProperty('drawerFloat')) {
      const f = payload.drawerFloat === undefined || payload.drawerFloat === '' ? 100 : Math.round(parseFloat(payload.drawerFloat) * 100) / 100
      if (!Number.isFinite(f) || f < 0) return NextResponse.json({ error: 'Drawer float must be an amount of 0 or more' }, { status: 400 })
      updateData.drawerFloat = f
    }
    if (payload.hasOwnProperty('transportCostEnabled')) {
      updateData.transportCostEnabled = !!payload.transportCostEnabled
    }
    if (payload.hasOwnProperty('transportDistanceKm')) {
      updateData.transportDistanceKm = payload.transportDistanceKm !== undefined && payload.transportDistanceKm !== '' ? parseFloat(payload.transportDistanceKm) : null
    }
    if (payload.hasOwnProperty('transportCostPerKm')) {
      updateData.transportCostPerKm = payload.transportCostPerKm !== undefined && payload.transportCostPerKm !== '' ? parseFloat(payload.transportCostPerKm) : 0.30
    }
    if (payload.hasOwnProperty('requireSalespersonEod')) {
      updateData.requireSalespersonEod = !!payload.requireSalespersonEod
    }
    if (payload.hasOwnProperty('eodDeadlineTime')) {
      updateData.eodDeadlineTime = payload.eodDeadlineTime?.trim() || '20:00'
    }
    if (payload.hasOwnProperty('couponsEnabled')) {
      updateData.couponsEnabled = !!payload.couponsEnabled
    }
    if (payload.hasOwnProperty('promosEnabled')) {
      updateData.promosEnabled = !!payload.promosEnabled
    }
    if (payload.hasOwnProperty('showTestData')) {
      updateData.showTestData = !!payload.showTestData
    }

    // Receipt configuration fields
    if (payload.hasOwnProperty('receiptReturnPolicy')) {
      updateData.receiptReturnPolicy = payload.receiptReturnPolicy?.trim() || null
    }
    if (payload.hasOwnProperty('taxEnabled')) {
      updateData.taxEnabled = !!payload.taxEnabled
    }
    if (payload.hasOwnProperty('taxIncludedInPrice')) {
      updateData.taxIncludedInPrice = !!payload.taxIncludedInPrice
    }
    if (payload.hasOwnProperty('taxRate')) {
      updateData.taxRate = payload.taxRate ? parseFloat(payload.taxRate) : null
    }
    if (payload.hasOwnProperty('taxLabel')) {
      updateData.taxLabel = payload.taxLabel?.trim() || null
    }

    // Default page and slogan fields
    if (payload.hasOwnProperty('defaultPage')) {
      updateData.defaultPage = payload.defaultPage?.trim() || null
    }
    if (payload.hasOwnProperty('slogan')) {
      updateData.slogan = payload.slogan?.trim() || 'Where Customer Is King'
    }
    if (payload.hasOwnProperty('showSlogan')) {
      updateData.showSlogan = !!payload.showSlogan
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'No updatable fields provided' }, { status: 400 })
    }

    const existing = await prisma.businesses.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ error: 'Business not found' }, { status: 404 })

    // MBM-384: switching a business on or off is the system administrator's (from /system)
    if ('isActive' in updateData && updateData.isActive !== existing.isActive) {
      const closed = businessRegistrationClosedResponse()
      if (closed) return closed
    }

    const updated = await prisma.businesses.update({ where: { id }, data: updateData })

    // Best-effort audit log
    try {
      // Determine if this is a reactivation (inactive -> active)
      const isReactivation = !existing.isActive && updateData.isActive === true
      
      await prisma.auditLogs.create({
        data: {
          action: isReactivation ? 'BUSINESS_REACTIVATED' : 'BUSINESS_UPDATED',
          entityType: 'Business',
          entityId: updated.id,
          userId: user.id,
          details: {
            before: { 
              name: existing.name, 
              type: existing.type, 
              description: existing.description || null,
              isActive: existing.isActive
            },
            after: { 
              name: updated.name, 
              type: updated.type, 
              description: updated.description || null,
              isActive: updated.isActive
            }
          }
        } as any
      })
    } catch (e) {
      console.warn('Failed to create audit log', e)
    }

    return NextResponse.json({ message: 'Business updated', business: updated })
  } catch (error) {
    console.error('Error updating business:', error)
    return NextResponse.json({ error: 'Failed to update business' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest, { params }: RouteParams) {
  try {
    const user = await getServerUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isSystemAdmin(user)) return NextResponse.json({ error: 'Only system administrators can delete businesses' }, { status: 403 })
    // MBM-384: deactivating (or deleting) a business is the system administrator's (from /system)
    const closed = businessRegistrationClosedResponse()
    if (closed) return closed

    const { id } = await params
    if (!id) return NextResponse.json({ error: 'Missing business id' }, { status: 400 })

    // Check if hard delete is requested (only for demo businesses)
    const { searchParams } = new URL(req.url)
    const hardDelete = searchParams.get('hardDelete') === 'true'

    const existing = await prisma.businesses.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ error: 'Business not found' }, { status: 404 })

    const isDemoBusiness = existing.name.includes('[Demo]')

    // Verify the user exists in database (handle stale sessions after DB reset)
    const userExists = await prisma.users.findUnique({ where: { id: user.id } })
    const validUserId = userExists ? user.id : null

    // Hard delete (permanent) - only for demo businesses
    if (hardDelete) {
      if (!isDemoBusiness) {
        return NextResponse.json({ 
          error: 'Hard delete is only allowed for demo businesses. Use soft delete (deactivation) for real businesses.' 
        }, { status: 400 })
      }

      // Import deletion service
      const { deleteBusinessHard } = await import('@/lib/business-deletion-service')
      const result = await deleteBusinessHard(id, validUserId)

      if (!result.success) {
        return NextResponse.json({ error: result.error }, { status: 400 })
      }

      return NextResponse.json({ 
        message: 'Business permanently deleted', 
        deletedCounts: result.deletedCounts 
      })
    }

    // Soft delete (deactivation) - for all businesses
    const { deleteBusinessSoft } = await import('@/lib/business-deletion-service')
    const result = await deleteBusinessSoft(id, validUserId)

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    return NextResponse.json({
      message: 'Business deactivated',
      warning: result.warning // Include warning if employees remain
    })
  } catch (error) {
    console.error('Error deleting business:', error)
    return NextResponse.json({ error: 'Failed to delete business' }, { status: 500 })
  }
}
