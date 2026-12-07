#!/usr/bin/env node
/**
 * MBM-394: copy an organization's backup key (organizations.backupSealKey,
 * MBM-393) from one server to another, so that organization's backups restore
 * sealed on both. Needed when the other server set up the same organization
 * on its own (for example a workstation upgraded to organizations by itself),
 * instead of copying the system database with restore-set.ps1.
 *
 *   node scripts/organization-seal-key.js fingerprint <slug>
 *       A short fingerprint of the key (never the key), to compare servers.
 *
 *   node scripts/organization-seal-key.js export <slug>
 *       Writes the key out, only into a pipe (refuses to print it on a screen).
 *
 *   node scripts/organization-seal-key.js import <slug>
 *       Reads a key from a pipe and sets it on this server's organization.
 *       Backups made on this server before then, sealed with the old key,
 *       count as unsealed here afterwards.
 *
 *   From a workstation: deploy\workstation\copy-seal-key.ps1 -From prod -Organization hxi
 *
 * The system database comes from the environment, else .env.local, else .env
 * (as organizations-db.js): SYSTEM_DATABASE_URL, else DATABASE_URL + "_system".
 */
const crypto = require('crypto')
const { existsSync, readFileSync } = require('fs')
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

const fingerprint = key => crypto.createHash('sha256').update(`mbm-backup-key-fingerprint:${key}`).digest('hex').slice(0, 12)

function systemUrl() {
  const sys = read('SYSTEM_DATABASE_URL')
  const main = read('DATABASE_URL')
  if (!sys && !main) throw new Error('No SYSTEM_DATABASE_URL or DATABASE_URL found')
  const u = new URL(sys || main)
  if (!sys) u.pathname = '/' + encodeURIComponent(decodeURIComponent(u.pathname.replace(/^\//, '')) + '_system')
  u.search = '' // pg doesn't know Prisma's ?schema=…
  return u.toString()
}

async function withSystem(fn) {
  const c = new Client({ connectionString: systemUrl() })
  await c.connect()
  try { return await fn(c) } finally { await c.end() }
}

async function keyOf(c, slug) {
  const rows = (await c.query('SELECT "backupSealKey" AS k FROM organizations WHERE slug = $1', [slug])).rows
  if (!rows.length) throw new Error(`no organization "${slug}" on this server`)
  return rows[0].k
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let s = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', d => { s += d; if (s.length > 4096) reject(new Error('input too long: not a key')) })
    process.stdin.on('end', () => resolve(s))
    process.stdin.on('error', reject)
  })
}

async function main() {
  const [cmd, slug] = process.argv.slice(2)
  if (!['fingerprint', 'export', 'import'].includes(cmd) || !/^[a-z0-9][a-z0-9-]*$/.test(slug || '')) {
    console.error('Usage: node scripts/organization-seal-key.js fingerprint|export|import <organization code>')
    return 1
  }

  if (cmd === 'fingerprint') {
    const key = await withSystem(c => keyOf(c, slug))
    console.log(`${slug}  key ${fingerprint(key)}`)
    return 0
  }

  if (cmd === 'export') {
    if (process.stdout.isTTY) {
      console.error('Refused: export only writes into a pipe (... export hxi | ... import hxi), never on a screen.')
      return 1
    }
    const key = await withSystem(c => keyOf(c, slug))
    process.stdout.write(key + '\n')
    return 0
  }

  // import
  if (process.stdin.isTTY) {
    console.error('Refused: import reads the key from a pipe (... export hxi | ... import hxi).')
    return 1
  }
  const key = (await readStdin()).trim()
  if (!/^[0-9a-f]{64}$/.test(key)) {
    console.error('Refused: the input is not a backup key (expected 64 hex characters). Nothing changed.')
    return 1
  }
  return withSystem(async c => {
    const old = await keyOf(c, slug)
    if (old === key) {
      console.log(`${slug}: already the same key (${fingerprint(key)}). Nothing changed.`)
      return 0
    }
    await c.query('UPDATE organizations SET "backupSealKey" = $1, "updatedAt" = now() WHERE slug = $2', [key, slug])
    console.log(`${slug}: backup key ${fingerprint(old)} -> ${fingerprint(key)}.`)
    console.log(`  This server's earlier ${slug} backups (sealed with ${fingerprint(old)}) now count as unsealed here.`)
    return 0
  })
}

main().then(code => process.exit(code), err => { console.error(`  STOP  ${err.message}`); process.exit(1) })
