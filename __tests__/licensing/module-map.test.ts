/**
 * @jest-environment node
 *
 * MBM-384 phase 4: every API route, page and menu link belongs to a module on
 * purpose. The server refuses calls to modules an organization isn't licensed
 * for, so a route that only falls through to the catch-all would silently be
 * "core" (always on). Add a rule to PATH_RULES in src/lib/licensing/modules.ts.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, sep } from 'path'
import { MODULES, PATH_RULES, matchPath, modulesForPath, missingModuleForPath } from '@/lib/licensing/modules'

const APP = join(__dirname, '..', '..', 'src', 'app')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}
const toUrl = (file: string) => '/' + file.slice(APP.length + 1).split(sep).slice(0, -1).filter(s => !/^\(.*\)$/.test(s)).join('/')
const files = walk(APP)
const apis = files.filter(f => f.endsWith(`${sep}route.ts`) && f.includes(`${sep}api${sep}`)).map(toUrl)
const pages = files.filter(f => /[\\/]page\.tsx?$/.test(f)).map(toUrl)
const navSrc = readFileSync(join(__dirname, '..', '..', 'src', 'lib', 'navigation', 'nav-items.ts'), 'utf8')
const menuHrefs = [...navSrc.matchAll(/href: '(\/[^']*)'/g)].map(m => m[1].split('?')[0])

const known = new Set(MODULES.map(m => m.key))
const unplaced = (paths: string[]) => paths.filter(p => p !== '/' && ['/', '/api'].includes(matchPath(p).rule))

describe('module map (MBM-384)', () => {
  it('finds the app', () => {
    expect(apis.length).toBeGreaterThan(1000)
    expect(pages.length).toBeGreaterThan(400)
    expect(menuHrefs.length).toBeGreaterThan(100)
  })
  it('places every API route in a module', () => expect(unplaced(apis)).toEqual([]))
  it('places every page in a module', () => expect(unplaced(pages)).toEqual([]))
  it('places every menu link in a module', () => expect(unplaced(menuHrefs)).toEqual([]))
  it('uses only known module keys', () => expect(PATH_RULES.filter(([, m]) => !known.has(m))).toEqual([]))
  it('keeps sign-in, the dashboard, the POS and the licence pages always on', () => {
    for (const p of ['/api/auth/session', '/auth/signin', '/dashboard', '/universal/pos', '/unlicensed', '/api/organization/licences']) {
      expect(missingModuleForPath(p, {})).toBeNull()
    }
  })
  it('needs both licences for a feature page inside a business-type folder', () => {
    expect(modulesForPath('/restaurant/coupons').sort()).toEqual(['couponsPromos', 'restaurant'])
    expect(missingModuleForPath('/restaurant/coupons', { couponsPromos: 'ON' })).toBe('restaurant')
    expect(missingModuleForPath('/restaurant/coupons', { couponsPromos: 'ON', restaurant: 'GRACE' })).toBeNull()
  })
  it('never licenses system tools to an organization', () => {
    expect(missingModuleForPath('/api/admin/seed-test-data', Object.fromEntries(MODULES.map(m => [m.key, 'ON'])))).toBe('system')
  })
})
