import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isSystemAdmin } from '@/lib/permission-utils'
import { randomBytes } from 'crypto'
import { hash } from 'bcryptjs'
import { BUSINESS_PERMISSION_PRESETS, BusinessPermissions, UserLevelPermissions } from '@/types/permissions'
import { getServerUser } from '@/lib/get-server-user'
import { createAuditLog } from '@/lib/audit'

interface UserUpdateRequest {
  basicInfo: {
    name: string
    // Optional structured name + photo — when provided, these drive `name`
    // and sync to a linked Employee record. Omit to leave name/photo as-is.
    firstName?: string
    lastName?: string
    profilePhotoUrl?: string | null
    email: string
    systemRole: string
    isActive: boolean
    defaultBusinessId?: string | null
  }
  userLevelPermissions: Partial<UserLevelPermissions>
  businessMemberships: {
    businessId: string
    businessName: string
    role: keyof typeof BUSINESS_PERMISSION_PRESETS
    isActive: boolean
    useCustomPermissions: boolean
    customPermissions: Partial<BusinessPermissions>
    selectedTemplate?: string
  }[]
  // Password management fields
  newPassword?: string
  forcePasswordReset?: boolean
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { userId } = await params
    if (!userId) {
      return NextResponse.json({ error: 'User ID is required' }, { status: 400 })
    }

    // Check permissions - system admins can view any user
    if (user.role !== 'admin') {
      const userMemberships = await prisma.businessMemberships.findMany({
        where: {
          userId: user.id,
          isActive: true,
        }
      })

      const hasBusinessAdminPermission = userMemberships.some(membership => {
        const permissions = membership.permissions as any
        return permissions?.canManageBusinessUsers
      })

      if (!hasBusinessAdminPermission) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
      }
    }

    // Fetch target user with business memberships
    const targetUser = await prisma.users.findUnique({
      where: { id: userId },
      include: {
        business_memberships: {
          include: {
            businesses: {
              select: {
                id: true,
                name: true,
                type: true
              }
            }
          }
        }
      }
    })

    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    // Format response for the modal
    const formattedUser = {
      id: targetUser.id,
      name: targetUser.name,
      email: targetUser.email,
      role: targetUser.role,
      isActive: targetUser.isActive,
      passwordResetRequired: targetUser.passwordResetRequired || false,
      defaultBusinessId: targetUser.defaultBusinessId || null,
      permissions: targetUser.permissions,
      createdAt: targetUser.createdAt,
      updatedAt: targetUser.updatedAt,
      // NOTE: Prisma returns snake_case field names matching schema (business_memberships)
      businessMemberships: ((targetUser as any).business_memberships || []).map((membership: any) => ({
        businessId: membership.businessId,
        businessName: membership.businesses.name,
        businessType: membership.businesses.type,
        role: membership.role,
        permissions: membership.permissions,
        templateId: membership.templateId,
        isActive: membership.isActive,
        businesses: {
          id: membership.businesses.id,
          name: membership.businesses.name,
          type: membership.businesses.type
        }
      }))
    }

    return NextResponse.json(formattedUser)

  } catch (error) {
    console.error('Error fetching user:', error)
    return NextResponse.json(
      { error: 'Failed to fetch user' },
      { status: 500 }
    )
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { userId } = await params
    if (!userId) {
      return NextResponse.json({ error: 'User ID is required' }, { status: 400 })
    }

    // Check if current user has permission to edit users
    // System admins can edit any user
    if (user.role !== 'admin') {
      const userMemberships = await prisma.businessMemberships.findMany({
        where: {
          userId: user.id,
          isActive: true,
        },
        include: {
          businesses: true,
        }
      })

      const hasBusinessAdminPermission = userMemberships.some(membership => {
        const permissions = membership.permissions as any
        return permissions?.canManageBusinessUsers
      })

      if (!hasBusinessAdminPermission) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
      }
    }

    const { basicInfo, userLevelPermissions, businessMemberships, newPassword, forcePasswordReset }: UserUpdateRequest = await req.json()

    // Validate required fields
    if (!basicInfo.name || !basicInfo.email) {
      return NextResponse.json(
        { error: 'Name and email are required' },
        { status: 400 }
      )
    }

    // Validate password if provided
    if (newPassword && newPassword.length < 6) {
      return NextResponse.json(
        { error: 'Password must be at least 6 characters' },
        { status: 400 }
      )
    }

    // Validate that the user has permission to assign users to the requested businesses
    if (user.role !== 'admin') {
      const userMemberships = await prisma.businessMemberships.findMany({
        where: {
          userId: user.id,
          isActive: true,
        }
      })
      
      const userBusinessIds = userMemberships.map(m => m.businessId)
      const requestedBusinessIds = businessMemberships.map(a => a.businessId)
      
      for (const businessId of requestedBusinessIds) {
        if (!userBusinessIds.includes(businessId)) {
          return NextResponse.json(
            { error: `You don't have permission to manage users in business ${businessId}` },
            { status: 403 }
          )
        }
      }
    }

    // Check if user exists
    const existingUser = await prisma.users.findUnique({
      where: { id: userId },
      include: {
        employees: { select: { id: true } },
        business_memberships: {
          include: {
            businesses: {
              select: { name: true }
            }
          }
        }
      }
    })

    if (!existingUser) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      )
    }

    // Derive structured name fields — prefer explicit firstName/lastName from
    // the shared identity component; fall back to splitting `name` on the
    // first space so the structured columns never go stale either way.
    const derivedFirstName = basicInfo.firstName?.trim() || basicInfo.name.trim().split(' ')[0] || basicInfo.name.trim()
    const derivedLastName = basicInfo.lastName?.trim() ?? basicInfo.name.trim().split(' ').slice(1).join(' ')
    const derivedFullName = derivedLastName ? `${derivedFirstName} ${derivedLastName}` : derivedFirstName

    // Update user and business memberships with transaction
    const result = await prisma.$transaction(async (tx) => {
      // Build update data
      const updateData: any = {
        name: derivedFullName,
        firstName: derivedFirstName,
        lastName: derivedLastName || null,
        email: basicInfo.email,
        role: basicInfo.systemRole,
        isActive: basicInfo.isActive,
        permissions: userLevelPermissions || {},
      }
      if (basicInfo.profilePhotoUrl !== undefined) {
        updateData.profilePhotoUrl = basicInfo.profilePhotoUrl || null
      }

      // Default business is a cross-business, account-level setting —
      // only a system admin may set it (business managers are scoped to
      // their own business and shouldn't be able to redirect a user
      // system-wide on login).
      if (user.role === 'admin' && basicInfo.defaultBusinessId !== undefined) {
        updateData.defaultBusinessId = basicInfo.defaultBusinessId || null
      }

      // Handle password update if provided
      if (newPassword) {
        updateData.passwordHash = await hash(newPassword, 12)
        // Clear password reset flag when setting new password (unless explicitly forcing reset)
        updateData.passwordResetRequired = forcePasswordReset === true
      } else if (forcePasswordReset !== undefined) {
        // Allow setting password reset flag without changing password
        updateData.passwordResetRequired = forcePasswordReset
      }

      // Update basic user info and user-level permissions
      const updatedUser = await tx.users.update({
        where: { id: userId },
        data: updateData
      })

      // SYNC: name/photo → linked Employee record, if any
      if (existingUser.employees) {
        await tx.employees.update({
          where: { id: existingUser.employees.id },
          data: {
            firstName: derivedFirstName,
            lastName: derivedLastName || '',
            fullName: derivedFullName,
            ...(basicInfo.profilePhotoUrl !== undefined ? { profilePhotoUrl: basicInfo.profilePhotoUrl || null } : {}),
          }
        })
      }

      // Get current business memberships
      const currentMemberships = await tx.businessMemberships.findMany({
        where: { userId }
      })

      // Delete existing memberships that are not in the new list
      const newBusinessIds = businessMemberships.map(m => m.businessId)
      await tx.businessMemberships.deleteMany({
        where: {
          userId,
          businessId: {
            notIn: newBusinessIds
          }
        }
      })

      // Update or create business memberships
        const updatedMemberships = []
        const warnings: string[] = []
      for (const membershipData of businessMemberships) {
  // Determine permissions to use
  let finalPermissions: Partial<BusinessPermissions>
        let finalTemplateId: string | null = null
        
        if (membershipData.useCustomPermissions) {
          // Only store the custom overrides (differences from preset)
          // mergeWithBusinessPermissions() will apply preset as base at runtime
          finalPermissions = membershipData.customPermissions || {}
          // Keep template ID if provided
          finalTemplateId = membershipData.selectedTemplate || null
        } else {
          // Store empty — mergeWithBusinessPermissions() uses role preset at runtime
          finalPermissions = {}
          finalTemplateId = null
        }

        // Enforce: canResetExportedPayrollToPreview may only be granted to business-manager or business-owner roles
        if ((finalPermissions as any)?.canResetExportedPayrollToPreview) {
          if (!(membershipData.role === 'business-manager' || membershipData.role === 'business-owner')) {
            // strip it and record a warning
            delete (finalPermissions as any).canResetExportedPayrollToPreview
            warnings.push(`canResetExportedPayrollToPreview removed from permissions for business ${membershipData.businessId} because role ${membershipData.role} is not manager/owner`)
          }
        }

        const membership = await tx.businessMemberships.upsert({
          where: {
            userId_businessId: {
              userId,
              businessId: membershipData.businessId
            }
          },
          create: {
            id: randomBytes(12).toString('hex'),
            userId,
            businessId: membershipData.businessId,
            role: membershipData.role,
            permissions: finalPermissions as any,
            templateId: finalTemplateId,
            isActive: membershipData.isActive,
            invitedBy: user.id,
            joinedAt: new Date(),
            lastAccessedAt: new Date(),
          },
          update: {
            role: membershipData.role,
            permissions: finalPermissions as any,
            templateId: finalTemplateId,
            isActive: membershipData.isActive,
            lastAccessedAt: new Date(),
          },
          include: {
            businesses: {
              select: { name: true }
            }
          }
        })

        updatedMemberships.push(membership)
      }

      return { user: updatedUser, memberships: updatedMemberships, warnings }
    })

    if (existingUser.role !== result.user.role) {
      await createAuditLog({
        userId: user.id,
        action: 'ROLE_CHANGED',
        entityType: 'User',
        entityId: userId,
        oldValues: { role: existingUser.role },
        newValues: { role: result.user.role },
        metadata: { userName: result.user.name, userEmail: result.user.email },
      }).catch(err => console.error('[admin/users PATCH] audit log error (non-blocking):', err))
    }

    return NextResponse.json({
      success: true,
      message: `User updated successfully`,
      user: {
        id: result.user.id,
        name: result.user.name,
        email: result.user.email,
        systemRole: result.user.role,
        isActive: result.user.isActive,
        businessMemberships: result.memberships.map(m => ({
          businessId: m.businessId,
          businessName: m.businesses.name,
          role: m.role,
          isActive: m.isActive
        }))
      },
      warnings: result.warnings || []
    })

  } catch (error) {
    console.error('Error updating user:', error)
    // MBM-392: the email / username belongs to another organization (sign-in directory)
    if ((error as any)?.code === 'DIRECTORY_CONFLICT') return NextResponse.json({ error: (error as Error).message, code: 'DIRECTORY_CONFLICT' }, { status: 409 })
    return NextResponse.json(
      { error: 'Failed to update user' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { userId } = await params
    if (!userId) {
      return NextResponse.json({ error: 'User ID is required' }, { status: 400 })
    }

    // Check permissions - system admins can delete any user
    if (user.role !== 'admin') {
      const userMemberships = await prisma.businessMemberships.findMany({
        where: {
          userId: user.id,
          isActive: true,
        }
      })

      const hasBusinessAdminPermission = userMemberships.some(membership => {
        const permissions = membership.permissions as any
        return permissions?.canManageBusinessUsers
      })

      if (!hasBusinessAdminPermission) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
      }
    }

    // Defense-in-depth: this route isn't currently called from any UI (the
    // admin users page uses the richer /deactivate endpoint instead, which
    // has the same guard plus a typed confirmation), but it performs the
    // same soft-deactivation, so it gets the same last-active-admin
    // protection regardless of caller.
    const targetUser = await prisma.users.findUnique({ where: { id: userId }, select: { role: true, isActive: true } })
    if (targetUser?.role === 'admin' && targetUser.isActive) {
      const otherActiveAdmins = await prisma.users.count({
        where: { role: 'admin', isActive: true, id: { not: userId } }
      })
      if (otherActiveAdmins === 0) {
        return NextResponse.json(
          { error: 'Cannot deactivate the last active admin account. Create or reactivate another admin account first.' },
          { status: 409 }
        )
      }
    }

    // Soft delete user (set inactive instead of actual deletion)
    await prisma.users.update({
      where: { id: userId },
      data: { isActive: false }
    })

    // Also deactivate all business memberships
    await prisma.businessMemberships.updateMany({
      where: { userId },
      data: { isActive: false }
    })

    return NextResponse.json({
      success: true,
      message: 'User deactivated successfully'
    })

  } catch (error) {
    console.error('Error deleting user:', error)
    return NextResponse.json(
      { error: 'Failed to delete user' },
      { status: 500 }
    )
  }
}