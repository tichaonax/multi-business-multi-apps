/**
 * MBM-384 step 5b: files the app saves on disk (documents, display ads,
 * payroll exports), per organization.
 *
 *  - With no organizations (today) they stay where they always were, under
 *    public/ — nothing changes.
 *  - Once organizations exist, new files go to data/orgs/<slug>/…, and
 *    server.ts serves the old public links (/uploads/<kind>/…, /exports/…)
 *    itself: only to signed-in users of that organization, from its folder.
 *    The default organization's (HXI's) files from before stay in public/ and
 *    are still found — for its users only.
 *  - An organization's backup carries its files; a restore writes them back.
 * The links stored in the database never change.
 */
import fs from 'fs'
import path from 'path'
import type { ServerResponse } from 'http'
import { organizationMode, findOrganization, fallbackOrganization, type OrganizationInfo } from './organizations'
import { currentOrganizationId } from './organization-context'

/** The upload folders under /uploads/ that belong to an organization */
export const UPLOAD_KINDS = ['customer-display-ads', 'employee-documents', 'driver-documents', 'vehicle-license-documents', 'vehicle-documents'] as const
export type UploadKind = (typeof UPLOAD_KINDS)[number]
/** Folders (relative to an organization's root) that hold its files */
const FILE_DIRS = [...UPLOAD_KINDS.map(k => `uploads/${k}`), 'exports/payroll']

const PUBLIC_ROOT = path.join(process.cwd(), 'public')
export const ORGS_ROOT = path.join(process.cwd(), 'data', 'orgs')

/** The organization of the current request / job (null with no organizations) */
function currentOrg(): OrganizationInfo | null {
  if (organizationMode() === 'legacy') return null
  const id = currentOrganizationId()
  return id ? findOrganization(id) : fallbackOrganization()
}

/** Where an organization's files live (public/ with no organizations) */
export function filesRoot(org: OrganizationInfo | null = currentOrg()): string {
  return org ? path.join(ORGS_ROOT, org.slug) : PUBLIC_ROOT
}

/** Folder for new uploads of this kind (created if missing) */
export async function uploadDir(kind: UploadKind): Promise<string> {
  const dir = path.join(filesRoot(), 'uploads', kind)
  await fs.promises.mkdir(dir, { recursive: true })
  return dir
}

/** Folder for new payroll exports (created if missing) */
export async function payrollExportsDir(): Promise<string> {
  const dir = path.join(filesRoot(), 'exports', 'payroll')
  await fs.promises.mkdir(dir, { recursive: true })
  return dir
}

/** `/uploads/x/y.pdf` or `exports/payroll/z.xlsx` → a safe relative path, or null */
function safeRelative(p: string): string | null {
  const rel = path.posix.normalize(decodeURIComponent(p).replace(/\\/g, '/')).replace(/^\/+/, '')
  if (!rel || rel.startsWith('..') || rel.includes('\0')) return null
  return FILE_DIRS.some(d => rel.startsWith(d + '/')) && !rel.slice(rel.lastIndexOf('/') + 1).startsWith('.') ? rel : null
}

/**
 * Where a stored file (its link, e.g. /uploads/employee-documents/a.pdf, or
 * exports/payroll/b.xlsx) is on disk for this organization: its own folder,
 * else (default organization only) the older copy in public/. Null when it
 * doesn't exist.
 */
export function findStoredFile(link: string, org: OrganizationInfo | null = currentOrg()): string | null {
  const rel = safeRelative(link)
  if (!rel) return null
  const roots = org ? [filesRoot(org), ...(org.isDefault ? [PUBLIC_ROOT] : [])] : [PUBLIC_ROOT]
  for (const root of roots) {
    const p = path.join(root, rel)
    try { if (fs.statSync(p).isFile()) return p } catch { /* not here */ }
  }
  return null
}

/** Is this one of the paths server.ts serves itself once organizations exist? */
export const isOrganizationFilePath = (p: string) => p.startsWith('/exports/') || UPLOAD_KINDS.some(k => p.startsWith(`/uploads/${k}/`))

const TYPES: Record<string, string> = {
  '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.json': 'application/json',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.csv': 'text/csv',
}

/** server.ts: send one organization file (never cached by shared caches) */
export function sendOrganizationFile(res: ServerResponse, filePath: string): void {
  const type = TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': fs.statSync(filePath).size,
    'Cache-Control': 'private, max-age=3600',
    // an uploaded SVG / HTML-ish file must not run as a page of this site
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
    'X-Content-Type-Options': 'nosniff',
  })
  fs.createReadStream(filePath).on('error', () => res.end()).pipe(res)
}

export interface OrganizationFile { path: string; size: number; data: string /* base64 */ }

/** Every file of the organization (relative path + absolute path); its own folder wins over public/ */
export function listOrganizationFiles(org: OrganizationInfo | null = currentOrg()): { rel: string; abs: string; size: number }[] {
  const roots = org ? [filesRoot(org), ...(org.isDefault ? [PUBLIC_ROOT] : [])] : [PUBLIC_ROOT]
  const seen = new Map<string, { rel: string; abs: string; size: number }>()
  for (const root of roots) {
    for (const dir of FILE_DIRS) {
      let names: string[] = []
      try { names = fs.readdirSync(path.join(root, dir)) } catch { continue }
      for (const name of names) {
        const rel = `${dir}/${name}`
        if (seen.has(rel) || name.startsWith('.')) continue
        const abs = path.join(root, dir, name)
        try { const st = fs.statSync(abs); if (st.isFile()) seen.set(rel, { rel, abs, size: st.size }) } catch { /* gone */ }
      }
    }
  }
  return [...seen.values()]
}

/**
 * Restore: write the backup's files into the current organization's folder
 * (public/ with no organizations). An existing file with the same name and
 * size is left alone. Returns how many were written.
 */
export async function restoreOrganizationFiles(files: OrganizationFile[]): Promise<{ written: number; unchanged: number; refused: number }> {
  const root = filesRoot()
  let written = 0, unchanged = 0, refused = 0
  for (const f of files ?? []) {
    const rel = typeof f?.path === 'string' ? safeRelative(f.path) : null
    if (!rel || typeof f.data !== 'string') { refused++; continue }
    const abs = path.join(root, rel)
    try { if (fs.statSync(abs).size === f.size) { unchanged++; continue } } catch { /* missing */ }
    await fs.promises.mkdir(path.dirname(abs), { recursive: true })
    await fs.promises.writeFile(abs, Buffer.from(f.data, 'base64'))
    written++
  }
  return { written, unchanged, refused }
}
