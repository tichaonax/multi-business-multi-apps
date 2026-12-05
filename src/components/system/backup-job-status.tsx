'use client'

/**
 * MBM-384 phase 5: follows one backup / restore job on /system (polls
 * /api/system/backup?id=…) and offers the file once a backup is finished.
 */
import { useEffect, useState } from 'react'

const LABEL: Record<string, string> = {
  waiting: 'Waiting for the one before', starting: 'Starting…', creating: 'Working…', restoring: 'Restoring…',
  completed: 'Done', error: 'Failed', cancelled: 'Stopped',
}

export function BackupJobStatus({ progressId, label, kind = 'backup', onFinished }: {
  progressId: string; label: string; kind?: 'backup' | 'restore'; onFinished?: (model: string) => void
}) {
  const [p, setP] = useState<any>(null)
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const r = await fetch(`/api/system/backup?id=${progressId}`).then(x => x.json()).catch(() => null)
      if (stop) return
      if (r?.progress) setP(r.progress)
      const m = r?.progress?.model
      if (m === 'completed' || m === 'error' || m === 'cancelled') { onFinished?.(m); return }
      timer = setTimeout(poll, 1500)
    }
    poll()
    return () => { stop = true; clearTimeout(timer) }
  }, [progressId]) // eslint-disable-line react-hooks/exhaustive-deps

  const model: string = p?.model || 'starting'
  const finished = model === 'completed' || model === 'error' || model === 'cancelled'
  // MBM-387: a few extra sections (images, files) are counted too: never past the total
  const tables = Math.min(p?.counts ? Object.keys(p.counts).length : 0, p?.totalTables ?? Infinity)
  const detail = finished ? '' : kind === 'backup'
    ? (p?.totalTables ? ` ${tables}/${p.totalTables} tables` : '')
    : (p?.total ? ` ${Object.values(p.counts || {}).reduce((n: number, c: any) => n + (c.processed || 0), 0)}/${p.total} records` : '')
  const mb = p?.sizeBytes ? ` · ${(p.sizeBytes / 1048576).toFixed(1)} MB` : ''
  const records = kind === 'restore' && model === 'completed' ? ` · ${p.processed} records, ${p.skipped ?? 0} skipped` : ''
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm py-1">
      <span className="text-primary font-medium">{label}</span>
      <span className={model === 'error' ? 'text-red-600' : model === 'completed' ? 'text-green-700 dark:text-green-400' : 'text-secondary'}>
        {LABEL[model] ?? `${kind === 'backup' ? 'Backing up' : 'Restoring'} ${model}…`}{detail}{mb}{records}
      </span>
      {model === 'error' && p?.errors?.[0] && <span className="text-red-600">{String(p.errors[0]).slice(0, 200)}</span>}
      {kind === 'backup' && model === 'completed' && (
        <a href={`/api/system/backup?download=${progressId}`} className="text-blue-600 underline">Download {p?.filename}</a>
      )}
    </div>
  )
}
