/**
 * MBM-405: the existing customer with this phone number (any format), so the cashier sees who was matched
 * before saving. Same organization only (each organization has its own database).
 * GET ?businessId=&phone=
 */
import { NextRequest, NextResponse } from 'next/server'
import { getServerUser } from '@/lib/get-server-user'
import { requestAccess, findCustomerByPhone, phoneKey } from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = request.nextUrl.searchParams
  const businessId = sp.get('businessId') || ''
  const phone = sp.get('phone') || ''
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  if (!requestAccess(user, businessId).member) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!phoneKey(phone)) return NextResponse.json({ success: true, data: null })
  const c = await findCustomerByPhone(businessId, phone)
  return NextResponse.json({
    success: true,
    data: c ? { id: c.id, name: c.name, customerNumber: c.customerNumber, otherBusiness: c.businessId !== businessId ? c.businessName : null } : null,
  })
}
