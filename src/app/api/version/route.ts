/**
 * MBM-381 — "About MBM": which version this server runs, and the POS app
 * (Electron) and R710 agent versions it goes with. Tills must run exactly
 * these (the update gate, MBM-352), so they are the target versions.
 *
 * Version numbers (package.json, MAJOR.MINOR.PATCH): PATCH = fixes only;
 * MINOR = new features/pages or a database migration; MAJOR = needs something
 * done outside MBM first (a new POS app / R710 agent, a server step).
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { NextResponse } from 'next/server'
import { getServerUser } from '@/lib/get-server-user'
import { getReleaseInfo } from '@/lib/release-info'
import { expectedVersions } from '@/lib/pos-app-installer'

function migrations(): { count: number; last: string } | null {
  try {
    const rel = JSON.parse(readFileSync(join(process.cwd(), 'release.json'), 'utf8'))
    return rel.migrations ?? null
  } catch { return null }
}

// Public: the sign-in page shows the version too. Version numbers only, as
// /api/public/electron/latest-version already gives; the commit and the
// migrations count are for signed-in users.
export async function GET() {
  const user = await getServerUser()
  const release = getReleaseInfo()
  let pos: { version: string; agentVersion: string | null } | null = null
  try { pos = expectedVersions() } catch { /* not shipped */ }

  return NextResponse.json({
    success: true,
    data: {
      version: release.version.split('+')[0], // e.g. 2.0.0
      build: release.version,                 // e.g. 2.0.0+20261130-0412.1a2b3c4d
      commit: user ? release.commit : null,
      builtAt: release.builtAt,
      packaged: release.source === 'release.json', // false: a build from a checkout (workstation)
      migrations: user ? migrations() : null,
      posApp: pos?.version ?? null,
      r710Agent: pos?.agentVersion ?? null,
    },
  })
}
