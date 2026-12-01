/**
 * MBM-384 phase 6: a device (POS till, …) enrols with a one-time code from
 * /system and gets its key, shown once. Reachable without signing in.
 * POST { code, name } → { key, deviceId, deviceType, organization: { id, name } }
 */
import { NextRequest, NextResponse } from 'next/server'
import { enrolDevice, EnrolmentError } from '@/lib/system/devices'

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  try {
    return NextResponse.json(await enrolDevice({ code: body.code, name: body.name }), { status: 201 })
  } catch (err: any) {
    if (err instanceof EnrolmentError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('[devices/enrol] failed:', err)
    return NextResponse.json({ error: 'Enrolment failed; try again' }, { status: 500 })
  }
}
