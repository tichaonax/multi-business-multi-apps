/**
 * MBM-384 phase 5: system administrator backups.
 * POST            — back up everything (every switched-on organization, then the system database) → { jobs, skipped }
 * GET ?id=…       — a job's progress (any organization's job, or the system database's)
 * GET ?download=… — a finished backup file
 */
import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs'
import { requireSystemAdmin, systemErrorResponse } from '@/lib/system/system-auth'
import { backUpEverything, systemJobProgress } from '@/lib/system/system-backups'

export const runtime = 'nodejs'

export async function GET(req: NextRequest) {
  const auth = await requireSystemAdmin()
  if ('response' in auth) return auth.response
  const url = new URL(req.url)
  const download = url.searchParams.get('download')
  if (download) {
    const p = systemJobProgress(download)
    if (!p || p.model !== 'completed' || !p.filePath || !p.filename) {
      return NextResponse.json({ error: 'Backup not found or not ready yet' }, { status: 404 })
    }
    const file = await fs.promises.readFile(p.filePath)
    return new NextResponse(file, {
      headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${p.filename}"` },
    })
  }
  const id = url.searchParams.get('id')
  const p = id ? systemJobProgress(id) : null
  if (!p) return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  const { filePath: _hidden, ...progress } = p
  return NextResponse.json({ progress })
}

export async function POST() {
  const auth = await requireSystemAdmin()
  if ('response' in auth) return auth.response
  try {
    return NextResponse.json(backUpEverything(auth.admin))
  } catch (err) {
    return systemErrorResponse(err, 'Could not start the backups')
  }
}
