/**
 * MBM-384 phase 4: the signed-in user's organization's licence states, for
 * the menu, Find a page and the grace-period warning. The server enforces
 * licences itself (server.ts); this only lets the screens match it.
 * GET → { enforced, states: { moduleKey: ON | GRACE | OFF }, grace: [{ key, name, graceEndsAt }] }
 */
import { NextResponse } from 'next/server'
import { getServerUser } from '@/lib/get-server-user'
import { currentOrganizationId } from '@/lib/organization-context'
import { organizationMode, fallbackOrganization } from '@/lib/organizations'
import { licenceStatesFor } from '@/lib/licensing/licence-cache'

export async function GET() {
  const user = await getServerUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (organizationMode() === 'legacy') return NextResponse.json({ enforced: false, states: {}, grace: [] })
  const organizationId = currentOrganizationId() ?? fallbackOrganization()?.id
  if (!organizationId) return NextResponse.json({ enforced: false, states: {}, grace: [] })
  const { states, grace } = await licenceStatesFor(organizationId)
  return NextResponse.json({ enforced: true, states, grace })
}
