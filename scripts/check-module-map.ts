/**
 * MBM-384: apply the module map (src/lib/licensing/modules.ts) to every API
 * route, page and menu link, and report.
 *   npx tsx scripts/check-module-map.ts            → summary + catch-all areas
 *   npx tsx scripts/check-module-map.ts --md FILE  → also writes the full table as Markdown
 * Exit code 1 when a path falls through to the catch-all ('/' or '/api'), so
 * every new area has to be placed in a module on purpose.
 * Read-only: no database, no network.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join, sep } from 'path'
import { MODULES, matchPath } from '../src/lib/licensing/modules'

const APP = join(__dirname, '..', 'src', 'app')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}
// src/app/api/foo/[id]/route.ts → /api/foo/[id];  (group) folders drop out of the URL
const toUrl = (file: string) => '/' + file.slice(APP.length + 1).split(sep).slice(0, -1).filter(s => !/^\(.*\)$/.test(s)).join('/')

const files = walk(APP)
const apis = files.filter(f => f.endsWith(`${sep}route.ts`) && f.includes(`${sep}api${sep}`)).map(toUrl)
const pages = files.filter(f => /[\\/]page\.tsx?$/.test(f)).map(toUrl).map(u => (u === '/' ? '/' : u))

// Menu links: one per line in nav-items.ts ({ id: '…', … href: '…' or href: c => …)
const navSrc = readFileSync(join(__dirname, '..', 'src', 'lib', 'navigation', 'nav-items.ts'), 'utf8')
const nav = [...navSrc.matchAll(/\{ id: '([^']+)'[^\n]*?href: (?:'([^']+)'|`([^`]+)`|([^,]+),)/g)].map(m => ({ id: m[1], href: (m[2] || m[3] || m[4] || '').replace(/\$\{[^}]+\}/g, '*') }))

type Row = { kind: string; path: string; module: string; rule: string }
const rows: Row[] = [
  ...apis.map(p => ({ kind: 'api', path: p, ...matchPath(p) })),
  ...pages.map(p => ({ kind: 'page', path: p, ...matchPath(p) })),
  ...nav.map(n => ({ kind: 'menu', path: `${n.id} → ${n.href}`, ...(n.href.startsWith('/') ? matchPath(n.href) : { module: '?', rule: '(computed href)' }) })),
]

const known = new Set(MODULES.map(m => m.key))
const badModule = rows.filter(r => r.module !== '?' && !known.has(r.module))
// The home page ('/') is core on purpose; anything else matching only '/' or '/api' was never placed
const catchAll = rows.filter(r => (r.rule === '/' && !(r.kind === 'page' && r.path === '/')) || r.rule === '/api')

console.log(`API routes ${apis.length}, pages ${pages.length}, menu links ${nav.length}\n`)
console.log('module'.padEnd(18), 'api'.padStart(5), 'pages'.padStart(6), 'menu'.padStart(5))
for (const m of MODULES) {
  const c = (k: string) => rows.filter(r => r.kind === k && r.module === m.key).length
  console.log(m.key.padEnd(18), String(c('api')).padStart(5), String(c('page')).padStart(6), String(c('menu')).padStart(5))
}
const unresolvedMenu = rows.filter(r => r.module === '?')
if (unresolvedMenu.length) console.log(`\nmenu links with a computed href (check by hand): ${unresolvedMenu.map(r => r.path).join('; ')}`)
if (badModule.length) console.log(`\nUNKNOWN MODULE KEYS: ${badModule.map(r => `${r.path} → ${r.module}`).join('; ')}`)

// Catch-all paths grouped by their first two segments, so each area can be placed on purpose
const groups = new Map<string, Row[]>()
for (const r of catchAll) {
  const p = r.kind === 'menu' ? r.path.split(' → ')[1] : r.path
  const k = `${r.kind} ${p.split('/').slice(0, r.kind === 'api' ? 3 : 2).join('/')}`
  groups.set(k, [...(groups.get(k) || []), r])
}
console.log(`\nfalling through to the catch-all (core by default): ${catchAll.length} in ${groups.size} areas`)
for (const [k, rs] of [...groups].sort()) console.log(`  ${k} (${rs.length})`)

const mdArg = process.argv.indexOf('--md')
if (mdArg > 0) {
  const lines = ['| Kind | Path | Module | Rule |', '|---|---|---|---|', ...rows.map(r => `| ${r.kind} | \`${r.path}\` | ${r.module} | \`${r.rule}\` |`)]
  writeFileSync(process.argv[mdArg + 1], lines.join('\n') + '\n')
  console.log(`\nfull table written to ${process.argv[mdArg + 1]}`)
}
process.exit(catchAll.length || badModule.length ? 1 : 0)
