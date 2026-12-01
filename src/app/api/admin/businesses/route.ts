import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isSystemAdmin} from '@/lib/permission-utils'
import { getServerUser } from '@/lib/get-server-user'
import { businessRegistrationClosedResponse } from '@/lib/business-registration'
import { createBusinessWithAccounts, CreateBusinessError } from '@/lib/businesses/create-business'

export async function GET() {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    // System admins can see all active businesses
    if (isSystemAdmin(user)) {
      const businesses = await prisma.businesses.findMany({
        where: { isActive: true },
        orderBy: { createdAt: 'desc' }
      })
      return NextResponse.json(businesses)
    }

    // Regular users see only their businesses
    const userMemberships = await prisma.businessMemberships.findMany({
      where: {
        userId: user.id,
        isActive: true
      },
      include: {
        businesses: true
      }
    })

    const businesses = userMemberships.map(membership => membership.businesses)
    return NextResponse.json(businesses)
  } catch (error) {
    console.error('Error fetching businesses:', error)
    return NextResponse.json({ error: 'Failed to fetch businesses' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    // MBM-384: inside an organization, only the system administrator registers businesses
    const closed = businessRegistrationClosedResponse()
    if (closed) return closed
    // Only system admins can create businesses
    if (!isSystemAdmin(user)) {
      return NextResponse.json({ error: 'Only system administrators can create businesses' }, { status: 403 })
    }

    const body = await req.json()
    if (!body?.name || !body?.type) {
      return NextResponse.json({ error: 'Business name and type are required' }, { status: 400 })
    }

    // Ensure session user exists in DB before creating FK references
    const dbUser = await prisma.users.findUnique({ where: { id: user.id } })
    if (!dbUser) {
      console.warn('⚠️  Session user not found in users table - aborting business create:', user.id)
      return NextResponse.json({ error: 'Unauthorized - user not found' }, { status: 401 })
    }

    // Create business, business account, and default expense account in a transaction
    const result = await createBusinessWithAccounts(body, dbUser.id)

    return NextResponse.json({
      message: 'Business created successfully',
      business: result
    })
  } catch (error) {
    if (error instanceof CreateBusinessError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    console.error('Error creating business:', error)
    return NextResponse.json({ error: 'Failed to create business' }, { status: 500 })
  }
}
