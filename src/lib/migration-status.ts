/**
 * MBM-390: does every database of this server (system, main, each organization)
 * have every migration of this release? Checked when the server starts, with
 * scripts/organizations-db.js (the same script the deploy migrates with).
 * On a release server a database that is behind is caught up at once, before
 * requests are taken; on the workstation (dev) it is only reported.
 * The result is kept on globalThis for /system (shared with the Next.js bundle).
 */
import { execFile } from 'child_process'
import { join } from 'path'

export interface DatabaseMigrationState {
  database: string // 'system', 'main' or an organization's slug
  name: string
  total: number
  applied: number
  missing: number
  firstMissing?: string | null
  error?: string
}

export interface MigrationStatus {
  checkedAt: string
  upToDate: boolean
  databases: DatabaseMigrationState[]
  /** set when a catch-up ran at start */
  catchUp?: { ok: boolean; at: string; output?: string }
  /** the check itself could not run */
  error?: string
}

const g = globalThis as unknown as { __mbmMigrationStatus?: MigrationStatus }

export function getMigrationStatus(): MigrationStatus | null {
  return g.__mbmMigrationStatus ?? null
}

const script = () => join(process.cwd(), 'scripts', 'organizations-db.js')

function run(args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, [script(), ...args], { cwd: process.cwd(), env: process.env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err: any, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}${stderr || ''}` }))
  })
}

async function check(): Promise<MigrationStatus> {
  const { code, out } = await run(['status', '--json'], 120_000)
  const line = out.split(/\r?\n/).find(l => l.startsWith('{"upToDate"'))
  if (!line) return { checkedAt: new Date().toISOString(), upToDate: false, databases: [], error: (out.trim() || `exit ${code}`).slice(-2000) }
  const r = JSON.parse(line)
  return { checkedAt: new Date().toISOString(), upToDate: !!r.upToDate, databases: r.databases }
}

const behindText = (s: MigrationStatus) =>
  s.error ? `the check failed: ${s.error}` : s.databases.filter(d => d.missing || d.error)
    .map(d => `${d.database} (${d.name}) ${d.error ? d.error : `${d.missing} of ${d.total} behind, from ${d.firstMissing}`}`).join('; ')

/** Never throws: a failure is logged and kept for /system, and the server starts anyway */
export async function checkMigrationsAtStart({ catchUp }: { catchUp: boolean }): Promise<MigrationStatus> {
  let status: MigrationStatus
  try {
    status = await check()
    if (status.upToDate) {
      console.log(`[Server] databases: all ${status.databases.length} up to date (${status.databases.map(d => `${d.database} ${d.applied}`).join(', ')})`)
    } else if (!catchUp) {
      console.warn(`[Server] databases BEHIND: ${behindText(status)}. Run: npm run db:deploy`)
    } else {
      console.warn(`[Server] databases behind: ${behindText(status)}. Catching up (organizations-db.js migrate) before taking requests…`)
      const m = await run(['migrate'], 30 * 60_000)
      const caught = { ok: m.code === 0, at: new Date().toISOString(), output: m.out.slice(-4000) }
      status = { ...(await check()), catchUp: caught }
      if (caught.ok && status.upToDate) console.log(`[Server] databases: caught up, all ${status.databases.length} up to date`)
      else console.error(`[Server] databases: the catch-up ${caught.ok ? 'ran but some are still behind' : 'failed'}: ${behindText(status) || '(see below)'}\n${caught.output}`)
    }
  } catch (err: any) {
    status = { checkedAt: new Date().toISOString(), upToDate: false, databases: [], error: String(err?.message || err) }
    console.error('[Server] databases: could not check the migrations:', status.error)
  }
  g.__mbmMigrationStatus = status
  return status
}
