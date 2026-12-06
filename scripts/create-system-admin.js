#!/usr/bin/env node
/**
 * MBM-384: create the overall system administrator (or reset their password).
 * MBM-389: the FIRST one is normally created in the app (an admin of the default
 * organization: dashboard note → /admin/system-administrator); this script stays
 * for later ones and for a forgotten password (--reset).
 * Run it yourself — it asks for the password and never prints it:
 *   node scripts/create-system-admin.js            → new system administrator
 *   node scripts/create-system-admin.js --reset    → new password for an existing one
 * Writes to the SYSTEM database (address as scripts/system-db.js), with an
 * entry in the audit trail. The email must not belong to any organization user.
 */
const readline = require('readline')
const { existsSync, readFileSync } = require('fs')
const { join } = require('path')
const bcrypt = require('bcryptjs')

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
  if (!main) throw new Error('No DATABASE_URL / SYSTEM_DATABASE_URL found')
  const u = new URL(main)
  u.pathname = '/' + decodeURIComponent(u.pathname.replace(/^\//, '')) + '_system'
  return u.toString()
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
const ask = q => new Promise(res => rl.question(q, a => res(a.trim())))
// Password typed without echo
function askHidden(q) {
  return new Promise(res => {
    const out = rl.output
    const write = out.write.bind(out)
    out.write = s => { if (s.includes(q)) write(s); else write('') }
    rl.question(q, a => { out.write = write; write('\n'); res(a) })
  })
}

async function main() {
  const reset = process.argv.includes('--reset')
  const { PrismaClient } = require(join(root, 'node_modules', '.prisma', 'system-client'))
  const db = new PrismaClient({ datasources: { db: { url: systemDatabaseUrl() } } })
  try {
    const email = (await ask('System administrator email: ')).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('That is not an email address')
    const existing = await db.systemAdmins.findUnique({ where: { email } })
    if (reset && !existing) throw new Error('No system administrator with that email')
    if (!reset && existing) throw new Error('That system administrator exists already (use --reset for a new password)')
    if (!reset && (await db.userDirectory.findUnique({ where: { email } }))) throw new Error('That email belongs to a user in an organization; use a different one')
    const name = reset ? existing.name : await ask('Name: ')
    if (!name) throw new Error('A name is required')
    const password = await askHidden('Password (12+ characters, not shown): ')
    if (password.length < 12) throw new Error('The password must have at least 12 characters')
    if ((await askHidden('Password again: ')) !== password) throw new Error('The passwords differ')
    const passwordHash = await bcrypt.hash(password, 12)

    const admin = reset
      ? await db.systemAdmins.update({ where: { id: existing.id }, data: { passwordHash, isActive: true } })
      : await db.systemAdmins.create({ data: { email, name, passwordHash, createdBy: 'scripts/create-system-admin.js' } })
    await db.systemAuditLog.create({
      data: {
        actorType: 'SYSTEM', actorEmail: process.env.USERNAME || process.env.USER || null,
        action: reset ? 'SYSTEM_ADMIN_PASSWORD_RESET' : 'SYSTEM_ADMIN_CREATE',
        targetType: 'system-admin', targetId: admin.id, outcome: 'SUCCESS',
        details: { email, via: 'scripts/create-system-admin.js' },
      },
    })
    console.log(reset ? `Password changed for ${email}.` : `System administrator ${email} created. Sign in with it at the usual address; you land on /system.`)
  } finally {
    rl.close()
    await db.$disconnect()
  }
}

main().catch(e => { console.error('Not done:', e.message); process.exit(1) })
