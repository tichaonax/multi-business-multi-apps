/**
 * MBM-384 phase 5: system administrator backups.
 * POST            — back up everything (every switched-on organization, then the system database) → { jobs, skipped }
 * GET ?id=…       — a job's progress (any organization's job, or the system database's)
 * GET ?download=… — a finished backup file
 */
import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs'
import { Readable } from 'stream'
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
    // MBM-393: streamed, with its size (not held whole in memory)
    const stat = await fs.promises.stat(p.filePath)
    const body = Readable.toWeb(fs.createReadStream(p.filePath)) as unknown as ReadableStream
    return new NextResponse(body, {
      headers: { 'Content-Type': 'application/gzip', 'Content-Length': String(stat.size), 'Content-Disposition': `attachment; filename="${p.filename}"` },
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
