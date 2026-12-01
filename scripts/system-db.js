#!/usr/bin/env node
/**
 * MBM-384: run Prisma against the SYSTEM database schema (prisma-system/).
 *   node scripts/system-db.js generate
 *   node scripts/system-db.js migrate dev --name <name>     (never db push)
 *   node scripts/system-db.js migrate deploy
 *   node scripts/system-db.js --print-name                  (the database name only)
 *
 * The address is SYSTEM_DATABASE_URL if set, otherwise DATABASE_URL with
 * "_system" added to the database name (same server and login). Both are read
 * from the environment, then .env.local, then .env. Nothing secret is printed.
 */
const { spawnSync } = require('child_process')
const { existsSync, readFileSync } = require('fs')
const { join } = require('path')

const root = join(__dirname, '..')
const fromFile = (name, key) => {
  const p = join(root, name)
  if (!existsSync(p)) return undefined
  const m = readFileSync(p, 'utf8').match(new RegExp(`^\\s*${key}\\s*=\\s*"?([^"\\r\\n]+)"?`, 'm'))
  return m ? m[1].trim() : undefined
}
const read = key => process.env[key] || fromFile('.env.local', key) || fromFile('.env', key)

function systemDatabaseUrl() {
  const explicit = read('SYSTEM_DATABASE_URL')
  if (explicit) return explicit
  const main = read('DATABASE_URL')
  if (!main) return undefined
  const u = new URL(main)
  u.pathname = '/' + decodeURIComponent(u.pathname.replace(/^\//, '')) + '_system'
  return u.toString()
}

const args = process.argv.slice(2)
const url = systemDatabaseUrl()
if (args[0] === '--print-name') {
  if (!url) { console.error('No DATABASE_URL / SYSTEM_DATABASE_URL found'); process.exit(1) }
  console.log(decodeURIComponent(new URL(url).pathname.slice(1)))
  process.exit(0)
}
// `generate` needs no database; anything else does
if (!url && args[0] !== 'generate') { console.error('No DATABASE_URL / SYSTEM_DATABASE_URL found'); process.exit(1) }
if (args.includes('push')) { console.error('db push is not allowed: use migrate dev / migrate deploy'); process.exit(1) }

// prisma.config.ts seeds the MAIN database after migrate dev / reset — never for the system schema
if ((args[0] === 'migrate' && ['dev', 'reset'].includes(args[1])) && !args.includes('--skip-seed')) args.push('--skip-seed')
const env = { ...process.env, SYSTEM_DATABASE_URL: url || 'postgresql://unused@localhost/unused' }
const prismaCli = join(root, 'node_modules', 'prisma', 'build', 'index.js')
const r = spawnSync(process.execPath, [prismaCli, ...args, '--schema', join(root, 'prisma-system', 'schema.prisma')], { stdio: 'inherit', env, cwd: root })
process.exit(r.status ?? 1)
