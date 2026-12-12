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
import { readFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'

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

function run(args: string[], timeoutMs: number): Promise<{ code: number; out: string; detail: string }> {
  const started = Date.now()
  return new Promise(resolve => {
    execFile(process.execPath, [script(), ...args], { cwd: process.cwd(), env: process.env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err: any, stdout, stderr) => resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        out: `${stdout || ''}${stderr || ''}`,
        // MBM-398: enough to tell why a check came back empty
        detail: `exit ${err ? err.code ?? '?' : 0}${err?.signal ? `, signal ${err.signal}` : ''}${err?.killed ? ', killed' : ''}, ${Date.now() - started} ms, stdout ${String(stdout || '').length} / stderr ${String(stderr || '').length} chars`,
      }))
  })
}

async function check(): Promise<MigrationStatus> {
  // MBM-398: the result also comes back in a file — on prod the service got no stdout from this
  const file = join(tmpdir(), `mbm-migration-status-${process.pid}-${Date.now()}.json`)
  try {
    const { out, detail } = await run(['status', '--json', '--out', file], 120_000)
    let line: string | undefined
    try { line = readFileSync(file, 'utf8') } catch { line = out.split(/\r?\n/).find(l => l.startsWith('{"upToDate"')) }
    if (!line) return { checkedAt: new Date().toISOString(), upToDate: false, databases: [], error: `${detail}${out.trim() ? `: ${out.trim()}` : ''}`.slice(-2000) }
    const r = JSON.parse(line)
    return { checkedAt: new Date().toISOString(), upToDate: !!r.upToDate, databases: r.databases }
  } finally {
    try { unlinkSync(file) } catch { /* not written */ }
  }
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
    } else if (status.error) {
      // MBM-398: the check itself didn't run — not a sign a database is behind.
      // The deploy migrated before this start (and stops if that fails), so
      // re-running every migration here only held the port shut for minutes.
      console.warn(`[Server] databases: the migration check could not run (${status.error}). Starting without a catch-up; npm run db:deploy migrates by hand.`)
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
