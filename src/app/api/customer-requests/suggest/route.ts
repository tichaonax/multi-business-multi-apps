/**
 * MBM-405: while typing an item at the POS, the business's open requests with similar wording, so the
 * customer can be added to one instead of starting a duplicate.
 * GET ?businessId=&q=
 */
import { NextRequest, NextResponse } from 'next/server'
import { getServerUser } from '@/lib/get-server-user'
import { requestAccess, suggestRequests } from '@/lib/customer-requests'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = request.nextUrl.searchParams
  const businessId = sp.get('businessId') || ''
  if (!businessId) return NextResponse.json({ error: 'businessId is required' }, { status: 400 })
  if (!requestAccess(user, businessId).member) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const data = await suggestRequests(businessId, (sp.get('q') || '').slice(0, 200))
  return NextResponse.json({ success: true, data })
}
