import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'

// Disable verbose logging in production for performance
const VERBOSE_LOGGING = process.env.VERBOSE_BACKUP_LOGGING === 'true'

const _progressDir = path.join(os.tmpdir(), 'mbma-backup-progress')
try {
  if (!fs.existsSync(_progressDir)) {
    fs.mkdirSync(_progressDir)
  }
} catch (e) {
  // ignore
}
export type ProgressEntry = {
  model?: string;
  recordId?: number | string | null;
  processed?: number;
  skipped?: number;
  total?: number;
  startedAt?: string;
  updatedAt?: string;
  counts?: Record<string, { processed?: number; total?: number }>
  errors?: string[]
  // Track the highest processed value to prevent backward progress
  _maxProcessed?: number;
  // Backup creation only (model: 'completed') — where the finished file
  // landed, so GET /api/backup?download=<id> can serve it.
  filePath?: string;
  filename?: string;
  sizeBytes?: number;
  // Backup creation only — total record count isn't known upfront (unlike
  // restore, which reads it from the uploaded file before starting), so the
  // progress bar tracks tables completed out of this fixed, known-upfront
  // count instead of records processed out of a total.
  totalTables?: number;
  // MBM-384: the organization the job belongs to (null = no organizations
  // yet; '__system__' = the system database backup). Only that
  // organization can see, stop or download it.
  organizationId?: string | null;
}

const _progress = new Map<string, ProgressEntry>()
const _cleanupTimers = new Map<string, NodeJS.Timeout>()

export function createProgressId(organizationId: string | null = null) {
  // MBM-384: long and random — the id is all a download needs
  const id = crypto.randomBytes(16).toString('hex')
  const startedAt = new Date().toISOString()
  const entry = { processed: 0, total: 0, startedAt, updatedAt: startedAt, counts: {}, errors: [], organizationId }
  _progress.set(id, entry)
  try {
    const filePath = path.join(_progressDir, `progress-${id}.json`)
    fs.writeFileSync(filePath, JSON.stringify(entry), { encoding: 'utf-8' })
  } catch (e) {
    console.warn('[backup-progress] createProgressId file write failed', e)
  }
  if (VERBOSE_LOGGING) console.log(`[backup-progress] createProgressId: id=${id}, pid=${process.pid}, startedAt=${startedAt}`)
  return id
}

export function updateProgress(id: string, entry: Partial<ProgressEntry>) {
  const cur = _progress.get(id) ?? { processed: 0, total: 0, startedAt: new Date().toISOString() }
  // Exclude 'counts' from the object spread to prevent a per-model entry.counts
  // (e.g. { businessProducts: { processed: 10, total: 2000 } }) from overwriting
  // cur.counts (which holds ALL accumulated model counts). Counts are merged below.
  const { counts: _entryCounts, ...entryWithoutCounts } = entry
  const merged: ProgressEntry = { ...cur, ...entryWithoutCounts, updatedAt: new Date().toISOString() }
  // update counts map if model, processed or total are present
  try {
    // Always start from cur.counts so previously completed models are preserved
    merged.counts = cur.counts ? { ...cur.counts } : {}
    // Accept either `entry.model` or `entry.counts` as update signals
    if (entry.counts && typeof entry.counts === 'object') {
      for (const [k, v] of Object.entries(entry.counts)) {
        merged.counts[k] = merged.counts[k] ?? {}
        if (typeof v.processed === 'number') merged.counts[k].processed = v.processed
        if (typeof v.total === 'number') merged.counts[k].total = v.total
      }
    } else if (entry.model) {
      merged.counts[entry.model] = merged.counts[entry.model] ?? {}
      if (typeof entry.processed === 'number') merged.counts[entry.model].processed = entry.processed
      if (typeof entry.total === 'number') merged.counts[entry.model].total = entry.total
    }

    // Aggregate total processed from all model counts for top-level progress
    let aggregatedProcessed = 0
    for (const countEntry of Object.values(merged.counts)) {
      aggregatedProcessed += (countEntry as any).processed ?? 0
    }

    // Track max processed to ensure progress only moves forward (never backward)
    const currentMax = merged._maxProcessed ?? 0

    // Only update top-level processed if not explicitly set by caller
    if (typeof entry.processed !== 'number' || entry.model !== 'completed') {
      // Ensure progress only increases - use max of current and aggregated
      const newProcessed = Math.max(currentMax, aggregatedProcessed)
      merged.processed = newProcessed
      merged._maxProcessed = newProcessed
    } else {
      // For completion, include skipped records in progress to reach 100%
      const skipped = (entry as any).skipped ?? 0
      const finalProcessed = (entry.processed ?? 0) + skipped
      merged.processed = Math.max(currentMax, finalProcessed)
      merged._maxProcessed = merged.processed
    }
  } catch (e) {
    console.warn('[backup-progress] updateProgress counts update failed', e)
  }
  // update errors array
  try {
    merged.errors = Array.isArray(merged.errors) ? merged.errors : []
    if (Array.isArray(entry.errors) && entry.errors.length > 0) {
      merged.errors = [...merged.errors, ...entry.errors]
    }
  } catch (e) {
    console.warn('[backup-progress] updateProgress errors update failed', e)
  }
  _progress.set(id, merged)
  if (VERBOSE_LOGGING) {
    try {
      console.log(`[backup-progress] updateProgress: id=${id}, pid=${process.pid}, processed=${merged.processed}, total=${merged.total}, model=${merged.model}`)
    } catch (_) {}
  }
  try {
    const filePath = path.join(_progressDir, `progress-${id}.json`)
    fs.writeFileSync(filePath, JSON.stringify(merged), { encoding: 'utf-8' })
  } catch (e) {
    console.warn('[backup-progress] updateProgress file write failed', e)
  }
  try {
    // If we are complete, delete the file to keep things clean
    if ((merged.total ?? 0) > 0 && (merged.processed ?? 0) >= (merged.total ?? 0)) {
      // schedule deletion in 5 minutes to allow file rehydration for late GETs
      const cleanupDelayMs = 1000 * 60 * 5
      if (_cleanupTimers.has(id)) {
        clearTimeout(_cleanupTimers.get(id)!)
      }
      const timer = setTimeout(() => {
        try {
          const filePath = path.join(_progressDir, `progress-${id}.json`)
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath)
            console.log(`[backup-progress] delete progress file id=${id}`)
          }
        } catch (e) {
          console.warn('[backup-progress] cleaning up progress file failed', e)
        }
        _cleanupTimers.delete(id)
        _progress.delete(id)
      }, cleanupDelayMs)
      _cleanupTimers.set(id, timer)
    }
  } catch (e) {
    console.warn('[backup-progress] updateProgress cleanup failed', e)
  }
}

export function getProgress(id: string) {
  if (!/^[a-z0-9]{1,64}$/i.test(id)) return null // ids name files below
  const res = _progress.get(id) ?? null
  // If we have an in-memory entry, consider rehydrating from file if file has newer updatedAt
  try {
    const filePath = path.join(_progressDir, `progress-${id}.json`)
    if (fs.existsSync(filePath)) {
      const txt = fs.readFileSync(filePath, { encoding: 'utf-8' })
      const parsed = JSON.parse(txt) as ProgressEntry
      if (res) {
        const resUpdated = res.updatedAt ? Date.parse(res.updatedAt) : 0
        const fileUpdated = parsed.updatedAt ? Date.parse(parsed.updatedAt) : 0
        if (fileUpdated > resUpdated) {
          _progress.set(id, parsed)
          if (VERBOSE_LOGGING) console.log(`[backup-progress] getProgress: id=${id} rehydrated from file (pid=${process.pid})`)
          return parsed
        }
      }
    }
  } catch (e) {
    console.warn('[backup-progress] getProgress file read failed', e)
  }
  if (!res) {
    // Try file fallback
    try {
      const filePath = path.join(_progressDir, `progress-${id}.json`)
      if (fs.existsSync(filePath)) {
        const txt = fs.readFileSync(filePath, { encoding: 'utf-8' })
        const parsed = JSON.parse(txt) as ProgressEntry
        _progress.set(id, parsed)
        if (VERBOSE_LOGGING) console.log(`[backup-progress] getProgress: id=${id} rehydrated from file (pid=${process.pid})`)
        return parsed
      }
    } catch (e) {
      console.warn('[backup-progress] getProgress file read failed', e)
    }
    if (VERBOSE_LOGGING) console.log(`[backup-progress] getProgress: id=${id} not found`)
  } else {
    if (VERBOSE_LOGGING) console.log(`[backup-progress] getProgress: id=${id} found, processed=${res.processed}/${res.total}`)
  }
  return res
}

// ---------------------------------------------------------------------------
// MBM-334: stopping a running backup / restore. The request is kept in memory
// and as a marker file (like the progress itself) so it is seen even if the
// stop request lands on a different server worker. The running job checks it
// through isCancelRequested(), which reads the file at most every 500ms.
// ---------------------------------------------------------------------------
export class OperationCancelledError extends Error {
  constructor() { super('Stopped by the user'); this.name = 'OperationCancelledError' }
}

const _cancelled = new Set<string>()
const _cancelCheckedAt = new Map<string, number>()
const cancelFile = (id: string) => path.join(_progressDir, `cancel-${id}`)

export function requestCancel(id: string) {
  _cancelled.add(id)
  try { fs.writeFileSync(cancelFile(id), new Date().toISOString(), { encoding: 'utf-8' }) } catch { /* memory flag still set */ }
}

export function isCancelRequested(id: string): boolean {
  if (_cancelled.has(id)) return true
  const now = Date.now()
  if (now - (_cancelCheckedAt.get(id) ?? 0) < 500) return false
  _cancelCheckedAt.set(id, now)
  try {
    if (fs.existsSync(cancelFile(id))) { _cancelled.add(id); return true }
  } catch { /* ignore */ }
  return false
}

/** Throws OperationCancelledError when a stop was requested for this job. */
export function throwIfCancelled(id: string) {
  if (isCancelRequested(id)) throw new OperationCancelledError()
}

export function clearCancel(id: string) {
  _cancelled.delete(id)
  _cancelCheckedAt.delete(id)
  try { if (fs.existsSync(cancelFile(id))) fs.unlinkSync(cancelFile(id)) } catch { /* ignore */ }
}
