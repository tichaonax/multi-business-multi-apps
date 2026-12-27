#!/usr/bin/env node
/**
 * MBM-384 phase 8: every database of this server, for deploys and backups.
 *
 *   node scripts/organizations-db.js databases
 *       One line per database, names only (never an address or password):
 *         main     <name>                  DATABASE_URL's database (HXI's)
 *         system   <name>                  the system database (if it exists)
 *         org      <slug>  <name>          each other organization's database
 *
 *   node scripts/organizations-db.js migrate
 *       1. creates the system database if it's missing (empty = no
 *          organizations, everything works as before);
 *       2. migrates it (prisma-system), then the main database, then every other
 *          organization's database (prisma migrate deploy — never db push);
 *       stops at the first failure (exit 1), saying which database; ends with
 *       one line per database (MBM-390).
 *
 *   node scripts/organizations-db.js status [--json]
 *       MBM-390: for every database, how many of this release's migrations it
 *       has (read only). Exit 0 when all are up to date, 2 when one is behind.
 *
 *   node scripts/organizations-db.js can-create-databases
 *       MBM-401 (read only): exit 0 when DATABASE_URL's login may create
 *       databases (superuser or CREATEDB), else 1 with the fix.
 *
 * Addresses come from the environment, else .env.local, else .env (as
 * system-db.js): SYSTEM_DATABASE_URL, else DATABASE_URL with "_system" added
 * to the database name. Organization databases are on the same PostgreSQL
 * server, with the same login, as DATABASE_URL.
 */
const { spawnSync } = require('child_process')
const { existsSync, readFileSync, readdirSync } = require('fs')
const { join } = require('path')
const { Client } = require('pg')

const root = join(__dirname, '..')
const fromFile = (name, key) => {
  const p = join(root, name)
  if (!existsSync(p)) return undefined
  const m = readFileSync(p, 'utf8').match(new RegExp(`^\\s*${key}\\s*=\\s*"?([^"\\r\\n]+)"?`, 'm'))
  return m ? m[1].trim() : undefined
}
const read = key => process.env[key] || fromFile('.env.local', key) || fromFile('.env', key)

const MAIN = read('DATABASE_URL')
if (!MAIN) { console.error('No DATABASE_URL found'); process.exit(1) }
const dbName = url => decodeURIComponent(new URL(url).pathname.replace(/^\//, ''))
const withDb = (url, name) => { const u = new URL(url); u.pathname = '/' + encodeURIComponent(name); return u.toString() }
// pg doesn't know Prisma's ?schema=… parameters
const forPg = url => { const u = new URL(url); u.search = ''; return u.toString() }
const SYSTEM = read('SYSTEM_DATABASE_URL') || withDb(MAIN, dbName(MAIN) + '_system')

async function query(url, sql, params = []) {
  const c = new Client({ connectionString: forPg(url) })
  await c.connect()
  try { return (await c.query(sql, params)).rows } finally { await c.end() }
}

async function databaseExists(name) {
  const rows = await query(withDb(MAIN, 'postgres'), 'SELECT 1 FROM pg_database WHERE datname = $1', [name])
  return rows.length > 0
}

/** The organizations' databases other than the main one (none if no system database / table yet) */
async function otherOrganizations() {
  if (!(await databaseExists(dbName(SYSTEM)))) return []
  const t = await query(SYSTEM, "SELECT to_regclass('public.organizations') AS t")
  if (!t[0].t) return []
  const rows = await query(SYSTEM, 'SELECT slug, "databaseName" AS name FROM organizations ORDER BY "createdAt"')
  return rows.filter(r => r.name !== dbName(MAIN))
}

/** This release's migrations (folders with a migration.sql) */
function releaseMigrations(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(join(dir, d.name, 'migration.sql')))
    .map(d => d.name).sort()
}

/** MBM-390: one database's state against this release's migrations (read only) */
async function migrationState(label, url, dir) {
  const want = releaseMigrations(dir)
  const name = dbName(url)
  const base = { database: label, name, total: want.length }
  try {
    if (!(await databaseExists(name))) return { ...base, applied: 0, missing: want.length, error: 'the database is missing' }
    const t = await query(url, "SELECT to_regclass('public._prisma_migrations') AS t")
    const done = new Set(t[0].t
      ? (await query(url, 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')).map(r => r.migration_name)
      : [])
    const missing = want.filter(m => !done.has(m))
    return { ...base, applied: want.length - missing.length, missing: missing.length, firstMissing: missing[0] || null }
  } catch (err) {
    return { ...base, applied: 0, missing: want.length, error: err.message }
  }
}

async function migrationStates() {
  const mainDir = join(root, 'prisma', 'migrations')
  const states = [
    await migrationState('system', SYSTEM, join(root, 'prisma-system', 'migrations')),
    await migrationState('main', MAIN, mainDir),
  ]
  for (const o of await otherOrganizations()) states.push(await migrationState(o.slug, withDb(MAIN, o.name), mainDir))
  return states
}

const stateLine = s => `${s.database} ${s.applied}/${s.total}${s.error ? ` (${s.error})` : s.missing ? ` (${s.missing} behind)` : ' up to date'}`

function prisma(args, env) {
  const cli = join(root, 'node_modules', 'prisma', 'build', 'index.js')
  const r = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', cwd: root, env: { ...process.env, ...env } })
  return r.status === 0
}

async function main() {
  const cmd = process.argv[2]
  if (cmd === 'databases') {
    console.log(`main\t${dbName(MAIN)}`)
    if (await databaseExists(dbName(SYSTEM))) console.log(`system\t${dbName(SYSTEM)}`)
    for (const o of await otherOrganizations()) console.log(`org\t${o.slug}\t${o.name}`)
    return 0
  }
  if (cmd === 'migrate') {
    const sysName = dbName(SYSTEM)
    if (!(await databaseExists(sysName))) {
      // Name comes from our own setting; quote it as an identifier
      await query(withDb(MAIN, 'postgres'), `CREATE DATABASE "${sysName.replace(/"/g, '""')}"`)
      console.log(`  OK    created the system database ${sysName} (empty: no organizations yet)`)
    }
    console.log(`\n-- system database ${sysName}`)
    if (!prisma(['migrate', 'deploy', '--schema', join(root, 'prisma-system', 'schema.prisma')], { SYSTEM_DATABASE_URL: SYSTEM })) {
      console.error(`  STOP  the system database's migrations failed (above)`); return 1
    }
    console.log(`\n-- main database ${dbName(MAIN)}`)
    if (!prisma(['migrate', 'deploy', '--schema', join(root, 'prisma', 'schema.prisma')], { DATABASE_URL: MAIN })) {
      console.error(`  STOP  the main database's migrations failed (above)`); return 1
    }
    const others = await otherOrganizations()
    for (const o of others) {
      console.log(`\n-- organization ${o.slug}: ${o.name}`)
      // prisma migrate deploy would quietly create an empty one: a registered
      // organization's database missing means it must be restored, not recreated
      if (!(await databaseExists(o.name))) {
        console.error(`  STOP  ${o.slug}'s database ${o.name} is missing (restore it: restore.ps1 -Database ${o.name}); organizations after it were not migrated`); return 1
      }
      if (!prisma(['migrate', 'deploy', '--schema', join(root, 'prisma', 'schema.prisma')], { DATABASE_URL: withDb(MAIN, o.name) })) {
        console.error(`  STOP  ${o.slug}'s migrations failed (above); organizations after it were not migrated`); return 1
      }
    }
    console.log(`\n  OK    migrations applied: system, main${others.length ? `, ${others.map(o => o.slug).join(', ')}` : ''}`)
    // MBM-390: what each database now has (the deploy summary shows this line)
    const states = await migrationStates()
    const behind = states.filter(x => x.missing || x.error)
    // a warning, not a failure: every migrate deploy above succeeded; the server's own check (and /system) shows it too
    console.log(`  ${behind.length ? 'WARN' : 'OK  '}  databases: ${states.map(stateLine).join(', ')}`)
    return 0
  }
  if (cmd === 'status') {
    const states = await migrationStates()
    const behind = states.some(x => x.missing || x.error)
    const json = JSON.stringify({ upToDate: !behind, databases: states })
    // MBM-398: also to a file when asked — under prod's service the server got
    // no stdout back from this (it then re-ran every migration at each start)
    const outAt = process.argv.indexOf('--out')
    if (outAt > 0 && process.argv[outAt + 1]) require('fs').writeFileSync(process.argv[outAt + 1], json)
    if (process.argv.includes('--json')) console.log(json)
    else console.log(`${behind ? 'BEHIND' : 'OK'}  databases: ${states.map(stateLine).join(', ')}`)
    return behind ? 2 : 0
  }
  if (cmd === 'can-create-databases') {
    // MBM-401 (read only): organizations need a login that may create
    // databases (the system database, one per new organization)
    const rows = await query(withDb(MAIN, 'postgres'), 'SELECT current_user AS u, rolsuper, rolcreatedb FROM pg_roles WHERE rolname = current_user')
    const r = rows[0] || {}
    if (r.rolsuper || r.rolcreatedb) {
      console.log(`  OK    database login ${r.u} may create databases${r.rolsuper ? ' (superuser)' : ''}`)
      return 0
    }
    console.error(`  STOP  database login ${r.u} may not create databases; organizations need it. As the postgres superuser:`)
    console.error(`        psql -U postgres -h localhost -c "ALTER ROLE ${r.u} CREATEDB;"`)
    return 1
  }
  console.error('Usage: node scripts/organizations-db.js databases | migrate | status [--json] | can-create-databases')
  return 1
}

main().then(code => process.exit(code), err => { console.error(`  STOP  ${err.message}`); process.exit(1) })
