'use client'

// MBM-381 — "About MBM": this server's version and the POS app / R710 agent
// versions it goes with (tills must run exactly these: the update gate,
// MBM-352). Opened from the avatar menu; the version also shows at the
// bottom of the side menu (MbmVersionLine).

import { useEffect, useState } from 'react'

export interface MbmVersion {
  version: string
  build: string
  commit: string | null
  builtAt: string | null
  packaged: boolean
  migrations: { count: number; last: string } | null
  posApp: string | null
  r710Agent: string | null
}

// fetched once per page load, shared by the footer and the modal
let cached: Promise<MbmVersion | null> | null = null
function loadVersion(): Promise<MbmVersion | null> {
  if (!cached) {
    cached = fetch('/api/version')
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j?.data as MbmVersion) ?? null)
      .catch(() => null)
    // try again next time: failed, or signed out (no commit; sign-in doesn't reload the page)
    cached.then(v => { if (!v || !v.commit) cached = null })
  }
  return cached
}

export function useMbmVersion(): MbmVersion | null {
  const [v, setV] = useState<MbmVersion | null>(null)
  useEffect(() => { let on = true; loadVersion().then(x => { if (on) setV(x) }); return () => { on = false } }, [])
  return v
}

/** "MBM 2.0.0" — small, for the bottom of the side menu */
export function MbmVersionLine({ onClick }: { onClick?: () => void }) {
  const v = useMbmVersion()
  if (!v) return null
  return (
    <button type="button" onClick={onClick} className="block w-full text-left text-[11px] text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 py-1" title="About MBM">
      MBM {v.version}{v.packaged ? '' : ' (development build)'}
    </button>
  )
}

/** The sign-in page: "MBM 2.0.0 · POS app 1.0.45 · R710 agent 0.4.23", opening About MBM */
export function LandingVersion() {
  const v = useMbmVersion()
  const [open, setOpen] = useState(false)
  if (!v) return null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="mt-2 text-xs text-secondary opacity-70 hover:opacity-100" title="About MBM">
        MBM {v.version}{v.packaged ? '' : ' (development build)'}
        {v.posApp && <> · POS app {v.posApp}</>}
        {v.r710Agent && <> · R710 agent {v.r710Agent}</>}
      </button>
      <AboutMbmModal isOpen={open} onClose={() => setOpen(false)} isAdmin={false} />
    </>
  )
}

interface Agent { id: string; label: string; hostLabel: string | null; agentVersion: string | null; connectionStatus: string }

function Mark({ ok }: { ok: boolean | null }) {
  if (ok === null) return null
  return <span className={ok ? 'text-green-600 dark:text-green-400' : 'text-amber-600 dark:text-amber-400'}>{ok ? '✅' : '⚠️'}</span>
}

export function AboutMbmModal({ isOpen, onClose, isAdmin }: { isOpen: boolean; onClose: () => void; isAdmin: boolean }) {
  const v = useMbmVersion()
  const [tillVersion, setTillVersion] = useState<string | null>(null)
  const [agents, setAgents] = useState<Agent[] | null>(null)

  useEffect(() => {
    if (!isOpen) return
    // this till's POS app, when opened in it (older POS apps lack getAppVersion)
    const el = (window as any).electron
    if (el?.isElectron && typeof el.getAppVersion === 'function') el.getAppVersion().then(setTillVersion).catch(() => {})
    if (isAdmin) {
      fetch('/api/admin/r710/agents').then(r => (r.ok ? r.json() : null)).then(j => setAgents(j?.data ?? [])).catch(() => setAgents([]))
    }
  }, [isOpen, isAdmin])

  if (!isOpen) return null
  const row = 'flex items-start justify-between gap-3 py-1.5 text-sm'
  const label = 'text-gray-500 dark:text-gray-400'
  const value = 'text-gray-900 dark:text-gray-100 font-medium text-right'

  return (
    <div className="fixed inset-0 z-[10300] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-xl p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-3">
          <div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">About MBM</h2>
            <p className="text-3xl font-bold text-blue-600 dark:text-blue-400 mt-1">{v ? v.version : '…'}</p>
            {v && !v.packaged && <p className="text-xs text-amber-600 dark:text-amber-400">Development build (from a checkout, not a release)</p>}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xl leading-none" aria-label="Close">×</button>
        </div>

        {v && (
          <>
            <div className="border-t border-gray-200 dark:border-gray-700 pt-2">
              <div className={row}><span className={label}>Build</span><span className={`${value} break-all`}>{v.build}</span></div>
              {v.builtAt && <div className={row}><span className={label}>Built</span><span className={value}>{new Date(v.builtAt).toLocaleString()}</span></div>}
              {v.commit && <div className={row}><span className={label}>Commit</span><span className={`${value} font-mono`}>{v.commit.slice(0, 8)}</span></div>}
              {v.migrations && <div className={row}><span className={label}>Database</span><span className={value}>{v.migrations.count} migrations</span></div>}
            </div>

            <h3 className="mt-4 mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">Goes with</h3>
            <div className="border-t border-gray-200 dark:border-gray-700 pt-2">
              <div className={row}><span className={label}>POS app (tills)</span><span className={value}>{v.posApp ?? '—'}</span></div>
              {tillVersion && (
                <div className={row}>
                  <span className={label}>This till&apos;s POS app</span>
                  <span className={value}>{tillVersion} <Mark ok={v.posApp ? tillVersion === v.posApp : null} /></span>
                </div>
              )}
              <div className={row}><span className={label}>R710 agent</span><span className={value}>{v.r710Agent ?? '—'}</span></div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Tills must run exactly these versions. The R710 agent comes with the POS app, and a till asks to update when it&apos;s behind.</p>
            </div>

            {isAdmin && (
              <>
                <h3 className="mt-4 mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">Paired R710 agents</h3>
                <div className="border-t border-gray-200 dark:border-gray-700 pt-2">
                  {agents === null && <p className="text-sm text-gray-500">Loading…</p>}
                  {agents?.length === 0 && <p className="text-sm text-gray-500">None paired.</p>}
                  {agents?.map(a => (
                    <div key={a.id} className={row}>
                      <span className={label}>
                        {a.label}{a.hostLabel ? ` (${a.hostLabel})` : ''}
                        <span className={`ml-1 text-xs ${a.connectionStatus === 'ONLINE' ? 'text-green-600 dark:text-green-400' : 'text-gray-400'}`}>{a.connectionStatus.toLowerCase()}</span>
                      </span>
                      <span className={value}>{a.agentVersion ?? '?'} <Mark ok={a.agentVersion && v.r710Agent ? a.agentVersion === v.r710Agent : null} /></span>
                    </div>
                  ))}
                </div>
              </>
            )}

            <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
              Version numbers: the last number goes up for fixes, the middle one for new features or database changes, the first one when tills or servers need something done before updating.
            </p>
          </>
        )}
      </div>
    </div>
  )
}
