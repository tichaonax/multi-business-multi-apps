/**
 * MBM-384 phase 8: the one-time step that makes today's database the default
 * organization (HXI). Run by deploy/server/adopt-organizations.ps1 (backup
 * first), compiled into the release as dist/scripts/adopt-default-organization.js.
 *
 *   node -r tsconfig-paths/register dist/scripts/adopt-default-organization.js --name HXI --slug hxi [--by <who>] [--verify] [--report <file>]
 *   (TS_NODE_BASEURL=./dist, as `npm start`)
 *
 * No data moves: the organization simply points at the DATABASE_URL database;
 * every module is licensed (perpetual); the sign-in directory is filled from
 * its users. Refuses if any organization exists already. --verify only checks
 * and reports (also after the step, any time).
 *
 * The verification report: the organization row (default, on, this
 * database), every module licensed, every user in the sign-in directory, the
 * main database's counts unchanged, requests routed to it, and whether a
 * system administrator exists yet (scripts/create-system-admin.js).
 * Exit 0 all checks passed, 1 a check failed or the step was refused.
 */
import { loadEnvConfig } from '@next/env'
import { writeFileSync, mkdirSync } from 'fs'
import { dirname } from 'path'

loadEnvConfig(process.cwd()) // .env.local, as the server

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }
const COUNTED = ['users', 'businesses', 'employees', 'business_orders', 'business_products', 'images'] as const

async function main(): Promise<number> {
  // Loaded after the settings, so the database clients see DATABASE_URL
  const { prisma } = await import('@/lib/prisma')
  const { systemDb } = await import('@/lib/system-db')
  const { loadOrganizations, listOrganizations, organizationMode } = await import('@/lib/organizations')
  const { runForOrganization } = await import('@/lib/organization-context')
  const { adoptDefaultOrganization } = await import('@/lib/system/default-organization')
  const { LICENSABLE_MODULES } = await import('@/lib/licensing/licences')

  const verifyOnly = process.argv.includes('--verify')
  const name = arg('name') ?? 'HXI', slug = arg('slug') ?? 'hxi', by = arg('by') ?? 'adopt-organizations.ps1'
  const lines: string[] = []
  const say = (s: string) => { lines.push(s); console.log(s) }
  let failed = 0
  const check = (label: string, ok: boolean, detail = '') => { if (!ok) failed++; say(`  ${ok ? 'OK  ' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`) }
  const mainDb = decodeURIComponent(new URL(process.env.DATABASE_URL!).pathname.slice(1))
  // The main database's reads: inside the default organization once one exists
  // (with two or more, nothing reaches a database outside an organization)
  const inMain = <T>(fn: () => Promise<T>): Promise<T> => {
    const d = listOrganizations().find(o => o.isDefault)
    return d ? runForOrganization(d.id, fn) : fn()
  }
  const counts = () => inMain(async () => {
    const out: Record<string, number> = {}
    for (const t of COUNTED) {
      try { out[t] = Number((await (prisma as any).$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${t}"`))[0].n) } catch { /* table not here */ }
    }
    return out
  })

  say(`MBM-384 default organization — ${new Date().toISOString()} — database ${mainDb}`)
  const modeBefore = await loadOrganizations()
  const before = await counts()
  say(`  before: mode ${modeBefore}; ${Object.entries(before).map(([k, v]) => `${k} ${v}`).join(', ')}`)

  if (!verifyOnly) {
    if (listOrganizations().length) {
      say(`  STOP  organizations exist already (${listOrganizations().map(o => o.slug).join(', ')}): the step is done once only. Checking instead:`)
      failed++
    } else {
      const r = await adoptDefaultOrganization({ name, slug, actorEmail: by })
      say(`  done: organization ${r.organization.name} (${r.organization.slug}); ${r.licences} module licences; directory ${r.directory.synced} users${r.directory.conflicts.length ? `, ${r.directory.conflicts.length} conflicts` : ''}`)
      for (const c of r.directory.conflicts) say(`    conflict: ${c}`)
    }
  }

  // ── verification ──
  const mode = await loadOrganizations()
  const org = listOrganizations().find(o => o.isDefault)
  say('\nVerification')
  // A second organization may have been registered since: then the mode is "multi"
  check('the default organization exists', (mode === 'single' || mode === 'multi') && !!org, `mode ${mode}, ${listOrganizations().length} organization(s)`)
  if (org) {
    check('it is switched on and uses this database', org.isActive && org.databaseName === mainDb, `${org.slug} → ${org.databaseName}`)
    const lic = await systemDb().organizationLicenses.findMany({ where: { organizationId: org.id } })
    const active = lic.filter(l => l.status === 'ACTIVE').length
    check('every module licensed', active >= LICENSABLE_MODULES.length, `${active} of ${LICENSABLE_MODULES.length} active`)
    const users = await inMain(() => prisma.users.findMany({ select: { id: true, email: true, username: true } }))
    const dir = await systemDb().userDirectory.findMany({ where: { organizationId: org.id }, select: { userId: true } })
    const inDir = new Set(dir.map(d => d.userId))
    const missing = users.filter(u => (u.email || u.username) && !inDir.has(u.id))
    check('every user can sign in (sign-in directory)', missing.length === 0, `${dir.length} entries for ${users.length} users${missing.length ? `; missing: ${missing.slice(0, 5).map(u => u.email || u.username).join(', ')}` : ''}`)
    const routed = await runForOrganization(org.id, () => prisma.users.count())
    check('requests for the organization reach this database', routed === users.length, `${routed} users through the organization`)
  }
  const after = await counts()
  const changed = COUNTED.filter(t => before[t] !== after[t])
  check("the main database's data is unchanged", changed.length === 0, changed.length ? `changed: ${changed.map(t => `${t} ${before[t]}→${after[t]}`).join(', ')}` : Object.entries(after).map(([k, v]) => `${k} ${v}`).join(', '))
  const admins = await systemDb().systemAdmins.count({ where: { isActive: true } })
  say(`  ${admins ? 'OK  ' : 'NOTE'}  system administrators: ${admins}${admins ? '' : ' — create one (node scripts/create-system-admin.js) before using /system'}`)
  say(`\n${failed ? `${failed} check(s) FAILED` : 'All checks passed'}`)

  const report = arg('report')
  if (report) { mkdirSync(dirname(report), { recursive: true }); writeFileSync(report, lines.join('\r\n') + '\r\n'); console.log(`(report saved: ${report})`) }
  return failed ? 1 : 0
}

main().then(code => process.exit(code), err => { console.error(`  STOP  ${err?.message ?? err}`); process.exit(1) })
