'use client';

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useConfirm, useAlert, usePrompt } from '@/components/ui/confirm-modal'
import { UNSEALED_CONFIRMATION as UNSEALED_PHRASE } from '@/lib/backup-seal-phrase' // MBM-388
import { useToastContext } from '@/components/ui/toast'
import { Button } from '@/components/ui/button';
import {
  Download,
  Upload,
  Database,
  AlertTriangle,
  CheckCircle,
  HardDrive,
  Users,
  Building,
  UserCheck,
  Loader2,
  Trash2,
  Package,
  ShoppingCart,
  Users as UsersIcon,
  Boxes,
} from 'lucide-react';

interface BackupOptions {
  type: 'full' | 'users' | 'business-data' | 'employees' | 'reference-data' | 'demo-only';
  includeAuditLogs: boolean;
  includeDemoData: boolean;
  includeBusinessData: boolean;
  selectedDemoBusinessId?: string;
  selectedRealBusinessId?: string;
}

interface DemoBusiness {
  id: string;
  name: string;
  type: string;
  description: string | null;
  createdAt: string;
  counts: {
    products: number;
    variants: number;
    categories: number;
    suppliers: number;
    customers: number;
    employees: number;
    members: number;
    stockMovements: number;
  };
}

interface RealBusiness {
  id: string;
  name: string;
  type: string;
  description: string | null;
  createdAt: string;
  counts: {
    products: number;
    variants: number;
    categories: number;
    suppliers: number;
    customers: number;
    employees: number;
    members: number;
    stockMovements: number;
  };
}

interface RestoreResult {
  message: string;
  results: {
    restored: {
      users: number;
      businesses: number;
      employees: number;
      businessMemberships: number;
      auditLogs: number;
      referenceData: number;
    };
    errors: string[];
  };
}

interface DataBackupProps {
  canRestore?: boolean;
}

/**
 * MBM-393: a backup file's metadata, read in the browser (nothing uploaded).
 * Streamed backups end with `,"metadata":{…}}`, so the file is unzipped
 * locally and only its last 256 KB is kept. Older files (metadata first, or
 * plain JSON) give null: the restore still checks them on the server.
 */
async function readBackupMetadataLocally(file: File): Promise<any | null> {
  try {
    let stream: ReadableStream<Uint8Array> = file.stream()
    if (file.name.endsWith('.gz')) stream = stream.pipeThrough(new DecompressionStream('gzip') as any)
    const reader = stream.pipeThrough(new TextDecoderStream() as any).getReader() as ReadableStreamDefaultReader<string>
    const KEEP = 256 * 1024
    const tail: string[] = []
    let tailLength = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      tail.push(value)
      tailLength += value.length
      while (tail.length > 1 && tailLength - tail[0].length >= KEEP) tailLength -= tail.shift()!.length
    }
    const text = tail.join('').trimEnd()
    const at = text.lastIndexOf(',"metadata":')
    if (at < 0 || !text.endsWith('}')) return null
    return JSON.parse(text.slice(at + ',"metadata":'.length, -1))
  } catch {
    return null
  }
}

function RestoreProgressLog({
  entries,
  currentModel,
  isComplete,
}: {
  entries: [string, { processed?: number; total?: number }][];
  currentModel?: string;
  isComplete: boolean;
}) {
  const activeRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [currentModel]);

  return (
    <div className="max-h-48 overflow-y-auto rounded border border-green-200 dark:border-green-800 bg-green-100 dark:bg-green-900 font-mono text-xs">
      {entries.map(([model, stats]) => {
        const p = stats.processed ?? 0;
        const t = stats.total ?? 0;
        const done = t > 0 && p >= t;
        const isActive = !isComplete && model === currentModel;
        return (
          <div
            key={model}
            ref={isActive ? activeRowRef : undefined}
            className={`flex items-center justify-between px-3 py-0.5 border-b border-green-200 dark:border-green-800 last:border-0 ${
              isActive ? 'bg-blue-100 dark:bg-blue-900 border-blue-200 dark:border-blue-700' : ''
            }`}
          >
            <span className={`truncate mr-2 ${isActive ? 'text-blue-900 dark:text-blue-100 font-semibold' : 'text-green-900 dark:text-green-100'}`}>{model}</span>
            <span className={`shrink-0 ${isActive ? 'text-blue-700 dark:text-blue-300' : done ? 'text-green-700 dark:text-green-300' : 'text-amber-700 dark:text-amber-300'}`}>
              {isActive && !done ? '↻ ' : done ? '✓ ' : ''}{p}{t > 0 ? ` / ${t}` : ''}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function DataBackup({ canRestore = true }: DataBackupProps) {
  const [loading, setLoading] = useState(false);
  const [backupOptions, setBackupOptions] = useState<BackupOptions>({
    type: 'full',
    includeAuditLogs: false,
    includeDemoData: false, // Demo data excluded by default (production setting)
    includeBusinessData: true, // Business data included by default
    selectedDemoBusinessId: undefined,
  });
  // Incremental backup (Phase 5, MBM-294 §3.5) — only Images created after
  // `since` are included; everything else stays a full snapshot. `since`
  // defaults to the last full backup's own timestamp, read from that file
  // rather than typed in by hand, so there's no risk of picking the wrong
  // watermark.
  const [incrementalEnabled, setIncrementalEnabled] = useState(false);
  const [baseBackupFile, setBaseBackupFile] = useState<File | null>(null);
  const [baseBackupMeta, setBaseBackupMeta] = useState<{ timestamp: string; sourceNodeId: string } | null>(null);
  const [readingBaseBackup, setReadingBaseBackup] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [restoreProgressId, setRestoreProgressId] = useState<string | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<any | null>(null);
  const pollingRef = useRef<number | null>(null);
  const polling404Count = useRef<number>(0);
  const [backupProgressId, setBackupProgressId] = useState<string | null>(null);
  const [backupProgress, setBackupProgress] = useState<any | null>(null);
  // True only during the window between the server finishing the write and
  // the browser finishing fetching+saving the file — the server reporting
  // 'completed' is not the same as the file being in the user's hands, and
  // for a large backup this final fetch can itself take a long time.
  const [downloadingBackupFile, setDownloadingBackupFile] = useState(false);
  const backupPollingRef = useRef<number | null>(null);
  const backupPolling404Count = useRef<number>(0);
  const [demoBusinesses, setDemoBusinesses] = useState<DemoBusiness[]>([]);
  const [loadingDemos, setLoadingDemos] = useState(false);
  const [deletingDemo, setDeletingDemo] = useState<string | null>(null);
  const [realBusinesses, setRealBusinesses] = useState<RealBusiness[]>([]);
  const [loadingRealBusinesses, setLoadingRealBusinesses] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm()
  const customAlert = useAlert()
  const askText = usePrompt()
  const toast = useToastContext()
  // MBM-334: the whole app is locked while any of these run; only Stop works
  const validateAbortRef = useRef<AbortController | null>(null);
  const [stopping, setStopping] = useState(false);
  const [startingOp, setStartingOp] = useState<'backup' | 'restore'>('backup');
  // MBM-393: which organization, database and server this page backs up / restores into
  const [backupContext, setBackupContext] = useState<{ organization: { name: string; slug: string } | null; databaseName: string | null; server: string } | null>(null);
  // MBM-393: whose data the chosen restore file holds (from its metadata)
  const [restoreFileInfo, setRestoreFileInfo] = useState<{ organization: { name?: string; slug?: string; databaseName?: string } | null; server: string | null; timestamp: string | null } | null>(null);
  // MBM-393: the finished backup's download, so a slow line shows as slow, not stuck
  const [downloadBytes, setDownloadBytes] = useState<{ received: number; total: number; startedAt: number } | null>(null);

  useEffect(() => {
    fetch('/api/backup/context', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setBackupContext(d) })
      .catch(() => { /* the screens work without it */ })
  }, []);

  useEffect(() => {
    setRestoreFileInfo(null)
    if (!restoreFile) return
    let cancelled = false
    // Read here in the browser, not uploaded: the metadata is at the END of
    // the file, so the server would need the whole upload (slow to a remote server)
    readBackupMetadataLocally(restoreFile)
      .then(m => {
        if (cancelled || !m) return
        setRestoreFileInfo({ organization: m.organization ?? null, server: m.sourceHostname ?? null, timestamp: m.timestamp ?? null })
      })
      .catch(() => { /* the restore itself still checks the file */ })
    return () => { cancelled = true }
  }, [restoreFile]);

  const contextText = backupContext
    ? [
        backupContext.organization ? `Organization: ${backupContext.organization.name} (${backupContext.organization.slug})` : null,
        backupContext.databaseName ? `database ${backupContext.databaseName}` : null,
        `server ${backupContext.server}`,
      ].filter(Boolean).join(' · ')
    : null;
  const fileOrgText = restoreFileInfo
    ? [
        restoreFileInfo.organization?.slug ? `Organization: ${restoreFileInfo.organization.name ?? restoreFileInfo.organization.slug} (${restoreFileInfo.organization.slug})` : backupContext?.organization ? 'No organization recorded (made before organizations: the default organization\'s data)' : null,
        restoreFileInfo.organization?.databaseName ? `database ${restoreFileInfo.organization.databaseName}` : null,
        restoreFileInfo.server ? `server ${restoreFileInfo.server}` : null,
        restoreFileInfo.timestamp ? new Date(restoreFileInfo.timestamp).toLocaleString() : null,
      ].filter(Boolean).join(' · ')
    : null;
  // Another organization's file: the server refuses it; say so before anyone starts
  const restoreOrgMismatch = !!(backupContext?.organization && restoreFileInfo?.organization?.slug && restoreFileInfo.organization.slug !== backupContext.organization.slug);
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const busyOperation: 'backup' | 'restore' | 'validate' | null =
    validating ? 'validate'
    : (backupProgressId || downloadingBackupFile) ? 'backup'
    : restoreProgressId ? 'restore'
    : loading ? startingOp
    : null;
  // Stop needs the server job's id (validation is stopped in the browser)
  const canStop = !stopping && !downloadingBackupFile && (
    busyOperation === 'validate' || !!backupProgressId || !!restoreProgressId
  );

  useEffect(() => {
    if (!busyOperation) { setStopping(false); return }
    // Closing or reloading the tab while it runs asks first
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busyOperation]);

  const handleStop = async () => {
    if (busyOperation === 'validate') {
      setStopping(true)
      validateAbortRef.current?.abort()
      return
    }
    const id = backupProgressId ?? restoreProgressId
    if (!id) return
    if (restoreProgressId) {
      const ok = await confirm({
        title: 'Stop the restore?',
        description: 'The restore stops after the current record. Records restored so far stay in the database — there is no undo. Run the restore again with the same file to finish it.',
        confirmText: 'Stop restore',
        cancelText: 'Keep restoring',
      })
      if (!ok) return
    }
    setStopping(true)
    try {
      const res = await fetch(`/api/backup/progress?id=${encodeURIComponent(id)}`, { method: 'POST' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        toast.error(data.error || 'Could not stop it')
        setStopping(false)
      }
    } catch {
      toast.error('Could not stop it')
      setStopping(false)
    }
  };

  // Load demo and real businesses on component mount
  useEffect(() => {
    loadDemoBusinesses();
    loadRealBusinesses();
  }, []);

  // Show completion alert after successful restore
  useEffect(() => {
    if (restoreResult) {
      // Show alert and redirect when user clicks OK
      const showCompletionAlert = async () => {
        await customAlert({
          title: '✅ Restore Complete!',
          description: 'Your backup has been successfully restored. Click OK to reload the application and see your restored data.'
        });
        window.location.href = '/dashboard';
      };
      showCompletionAlert();
    }
  }, [restoreResult]);

  const loadDemoBusinesses = async () => {
    setLoadingDemos(true);
    try {
      const response = await fetch('/api/admin/demo-businesses');
      if (response.ok) {
        const data = await response.json();
        setDemoBusinesses(data.businesses || []);
      }
    } catch (error) {
      console.error('Failed to load demo businesses:', error);
    } finally {
      setLoadingDemos(false);
    }
  };

  const loadRealBusinesses = async () => {
    setLoadingRealBusinesses(true);
    try {
      const response = await fetch('/api/admin/real-businesses');
      if (response.ok) {
        const data = await response.json();
        setRealBusinesses(data.businesses || []);
      }
    } catch (error) {
      console.error('Failed to load real businesses:', error);
    } finally {
      setLoadingRealBusinesses(false);
    }
  };

  const handleDeleteDemoBusiness = async (businessId: string, businessName: string) => {
    const ok = await confirm({
      title: 'Delete Demo Business',
      description: `Are you sure you want to delete "${businessName}"? This will permanently delete all products, inventory, categories, suppliers, employees, and related data. This action cannot be undone.`,
      confirmText: 'Delete Demo Business',
      cancelText: 'Cancel'
    });

    if (!ok) return;

    setDeletingDemo(businessId);
    try {
      const response = await fetch(`/api/admin/demo-backup?businessId=${businessId}`, {
        method: 'DELETE',
      });

      if (response.ok) {
        await customAlert({
          title: 'Success',
          description: `Demo business "${businessName}" has been deleted successfully.`
        });
        // Reload demo businesses list
        await loadDemoBusinesses();
      } else {
        const data = await response.json();
        await customAlert({
          title: 'Delete Failed',
          description: data.error || 'Failed to delete demo business.'
        });
      }
    } catch (error) {
      await customAlert({
        title: 'Delete Failed',
        description: 'An error occurred while deleting the demo business.'
      });
    } finally {
      setDeletingDemo(null);
    }
  };

  const handleBackup = async () => {
    try {
      setStartingOp('backup');
      setLoading(true);

      const params = new URLSearchParams();
      params.set('type', backupOptions.type);
      params.set('includeAuditLogs', backupOptions.includeAuditLogs.toString());
      params.set('includeBusinessData', backupOptions.includeBusinessData.toString());
      
      // For demo-only backups, always include demo data
      if (backupOptions.type === 'demo-only') {
        params.set('includeDemoData', 'true');
        // If specific demo business is selected, add businessId
        if (backupOptions.selectedDemoBusinessId) {
          params.set('businessId', backupOptions.selectedDemoBusinessId);
        }
      } else {
        params.set('includeDemoData', backupOptions.includeDemoData.toString());
      }
      
      // Add businessId if specific real business is selected
      if (backupOptions.selectedRealBusinessId) {
        params.set('businessId', backupOptions.selectedRealBusinessId);
      }

      // Incremental backup (Phase 5, MBM-294 §3.5) — only sent once a base
      // full backup file has actually been read successfully.
      if (incrementalEnabled && baseBackupMeta) {
        params.set('since', baseBackupMeta.timestamp);
        params.set('baseBackupTimestamp', baseBackupMeta.timestamp);
        if (baseBackupMeta.sourceNodeId) params.set('baseSourceNodeId', baseBackupMeta.sourceNodeId);
      }

      const response = await fetch(`/api/backup?${params}`);

      if (!response.ok) {
        throw new Error('Backup failed');
      }

      const { progressId } = await response.json();
      if (!progressId) {
        throw new Error('Backup did not start correctly (no progress ID returned)');
      }
      // setLoading(false) happens once the poller below sees completion/error -
      // `loading` now covers the whole streamed creation, not just the initial request.
      setBackupProgress(null);
      setDownloadingBackupFile(false);
      setBackupProgressId(progressId as string);
    } catch (error) {
      await customAlert({ title: 'Backup Failed', description: 'The backup operation failed. Please try again.' });
      setLoading(false);
    }
  };

  // Poll progress for backup creation (mirrors the restore poller below) and
  // trigger the actual file download once the streamed write completes.
  useEffect(() => {
    if (!backupProgressId) {
      if (backupPollingRef.current) {
        window.clearInterval(backupPollingRef.current);
        backupPollingRef.current = null;
      }
      return;
    }

    const poll = async () => {
      try {
        const res = await fetch(`/api/backup/progress?id=${encodeURIComponent(backupProgressId)}`);
        if (res.status === 404) {
          backupPolling404Count.current += 1;
          if (backupPolling404Count.current >= 3) {
            if (backupPollingRef.current) {
              window.clearInterval(backupPollingRef.current);
              backupPollingRef.current = null;
            }
            setBackupProgressId(null);
            setLoading(false);
            await customAlert({ title: 'Backup Progress Unavailable', description: 'The backup progress ID could not be found on the server. The background backup may have failed or the server restarted. Please try again.' });
          }
          return;
        }
        backupPolling404Count.current = 0;
        if (res.ok) {
          const data = await res.json();
          const model = data?.progress?.model;

          if (model === 'completed') {
            if (backupPollingRef.current) {
              window.clearInterval(backupPollingRef.current);
              backupPollingRef.current = null;
            }
            // The server finishing the write is not the same as the file
            // being in the user's hands - for a large backup, fetching and
            // saving the blob below can itself take a long time. Don't mark
            // backupProgress as 'completed' (which flips the UI to "Backup
            // Completed") until that has actually finished, so the UI never
            // shows a completed state while the file is still transferring.
            setDownloadingBackupFile(true);
            try {
              const dlRes = await fetch(`/api/backup?download=${encodeURIComponent(backupProgressId)}`);
              if (!dlRes.ok || !dlRes.body) throw new Error(`The download failed (${dlRes.status})`);
              // MBM-393: read it in pieces, counting, so the screen shows MB and speed
              const total = Number(dlRes.headers.get('content-length')) || Number(data?.progress?.sizeBytes) || 0;
              const startedAt = Date.now();
              setDownloadBytes({ received: 0, total, startedAt });
              const reader = dlRes.body.getReader();
              const parts: Uint8Array[] = [];
              let received = 0;
              let shownAt = 0;
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                parts.push(value);
                received += value.length;
                if (Date.now() - shownAt > 500) { shownAt = Date.now(); setDownloadBytes({ received, total, startedAt }); }
              }
              const blob = new Blob(parts as BlobPart[], { type: 'application/gzip' });
              const url = window.URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = data?.progress?.filename || 'backup.json.gz';
              document.body.appendChild(a);
              a.click();
              window.URL.revokeObjectURL(url);
              document.body.removeChild(a);
            } catch (dlError: any) {
              // The backup itself is safe on the server; only the copy to this PC failed
              toast.error(`The backup was made, but downloading it failed: ${dlError?.message || 'connection lost'}. It is kept on the server (${data?.progress?.filename || 'backups folder'}).`);
            } finally {
              setDownloadBytes(null);
              setDownloadingBackupFile(false);
              setBackupProgress(data?.progress ?? null);
              setBackupProgressId(null);
              setLoading(false);
            }
          } else if (model === 'cancelled') {
            // MBM-334: stopped by the user — the partial file was deleted
            if (backupPollingRef.current) {
              window.clearInterval(backupPollingRef.current);
              backupPollingRef.current = null;
            }
            setBackupProgress(null);
            setBackupProgressId(null);
            setLoading(false);
            toast.push('Backup stopped — no file was saved', { type: 'warning' });
          } else if (model === 'error') {
            if (backupPollingRef.current) {
              window.clearInterval(backupPollingRef.current);
              backupPollingRef.current = null;
            }
            setBackupProgress(data?.progress ?? null);
            setBackupProgressId(null);
            setLoading(false);
            await customAlert({ title: 'Backup Failed', description: 'The backup operation encountered errors. Please check the logs.' });
          } else {
            setBackupProgress(data?.progress ?? null);
          }
        }
      } catch (err) {
        console.warn('Failed to poll backup creation progress', err);
      }
    };

    void poll();
    backupPollingRef.current = window.setInterval(poll, 2000) as unknown as number;

    return () => {
      if (backupPollingRef.current) {
        window.clearInterval(backupPollingRef.current);
        backupPollingRef.current = null;
      }
    };
  }, [backupProgressId]);

  // Incremental backup (Phase 5, MBM-294 §3.5) — reads the base full
  // backup's own metadata (timestamp/sourceNodeId) from the file itself,
  // rather than having the admin type in a date, so there's no risk of
  // picking the wrong watermark.
  const handleBaseBackupSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBaseBackupFile(file);
    setBaseBackupMeta(null);
    setReadingBaseBackup(true);
    try {
      const isCompressed = file.name.endsWith('.gz') || file.name.endsWith('.json.gz');
      const response = await fetch('/api/backup/metadata', {
        method: 'POST',
        headers: {
          'x-restore-stream': 'true',
          'x-restore-compressed': isCompressed ? 'true' : 'false',
          'Content-Type': isCompressed ? 'application/gzip' : 'application/json',
        },
        body: file,
      });
      const data = await response.json();
      if (!response.ok || !data.metadata?.timestamp) {
        throw new Error(data.error || 'Could not read this backup file');
      }
      setBaseBackupMeta({ timestamp: data.metadata.timestamp, sourceNodeId: data.metadata.sourceNodeId });
    } catch (error: any) {
      setBaseBackupFile(null);
      await customAlert({ title: 'Could not read backup', description: error.message || 'Please select a valid full backup file.' });
    } finally {
      setReadingBaseBackup(false);
    }
  };

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0];
    if (selectedFile) {
      // Accept both .json and .json.gz files
      const isJson = selectedFile.type === 'application/json' || selectedFile.name.endsWith('.json');
      const isGzip = selectedFile.type === 'application/gzip' || selectedFile.type === 'application/x-gzip' || selectedFile.name.endsWith('.gz') || selectedFile.name.endsWith('.json.gz');

      if (isJson || isGzip) {
        setRestoreFile(selectedFile);
        setRestoreResult(null);
      } else {
        await customAlert({ title: 'Invalid File', description: 'Please select a JSON or compressed (.json.gz) backup file.' });
      }
    }
  };

  const handleRestore = async () => {
    if (!restoreFile) return;

    const ok = await confirm({ title: 'Restore backup', description: 'Are you sure you want to restore from this backup? This will overwrite existing data and cannot be undone.', confirmText: 'Restore', cancelText: 'Cancel' })
    if (!ok) return

    try {
      setStartingOp('restore');
      setLoading(true);

      // Check if file is compressed
      const isCompressed = restoreFile.name.endsWith('.gz') || restoreFile.name.endsWith('.json.gz');

      console.log('[Restore] File:', restoreFile.name, 'Size:', restoreFile.size, 'Compressed:', isCompressed);

      // Show the user something concrete immediately instead of a bare
      // spinner: a real restore of a large backup can take a while just to
      // parse before the actual restore-progress panel exists (the server
      // only creates a progressId once the whole file has been parsed and
      // counted). A quick /api/backup/metadata read only touches the
      // metadata block at the top of the file (a few KB, regardless of
      // overall file size — see parseBackupMetadataOnly), so it comes back
      // almost instantly and lets us show "0 / <total records>" right away.
      // Best-effort only: if this fails, the real restore call below still
      // runs and will surface any real error itself.
      try {
        const metaResponse = await fetch('/api/backup/metadata', {
          method: 'POST',
          headers: {
            'x-restore-stream': 'true',
            'x-restore-compressed': isCompressed ? 'true' : 'false',
            'Content-Type': isCompressed ? 'application/gzip' : 'application/json',
          },
          body: restoreFile,
        });
        const metaData = await metaResponse.json();
        const totalRecords = metaData?.metadata?.stats?.totalRecords;
        const totalTables = metaData?.metadata?.stats?.totalTables;
        if (metaResponse.ok && typeof totalRecords === 'number') {
          setRestoreResult(null);
          setRestoreProgressId(null);
          setRestoreProgress({ model: 'starting', processed: 0, total: totalRecords, totalTables, counts: {}, errors: [] });
        }
      } catch (metaError) {
        console.warn('[Restore] Could not pre-read backup metadata (non-fatal):', metaError);
      }

      // Streaming upload (Increment 2 of the streaming backup/restore fix):
      // send the raw file body directly - no file.text()/JSON.parse() here,
      // no re-JSON.stringify-ing it for the request body. The old path did
      // both (plus base64-encoding the whole file for compressed uploads),
      // which could hang or crash the tab on a large backup before the
      // upload even started. The server streams-parses it as it arrives.
      const endpoint = '/api/backup';
      const baseHeaders: Record<string, string> = {
        'x-restore-stream': 'true',
        'x-restore-compressed': isCompressed ? 'true' : 'false',
        'Content-Type': isCompressed ? 'application/gzip' : 'application/json',
      };

      console.log('[Restore] Sending streamed request to:', endpoint);
      let response = await fetch(endpoint, {
        method: 'POST',
        headers: baseHeaders,
        body: restoreFile,
      });

      console.log('[Restore] Response status:', response.status);

      // Incremental backup (Phase 5, MBM-294 §3.5) — the server refuses to
      // apply it until the admin confirms its base full backup was already
      // restored, since an incremental restored on its own would leave
      // images older than its watermark missing.
      // MBM-388: an unsealed backup (default organization only) is asked about
      // first, then the incremental question; each answer re-sends the file.
      const answers: Record<string, string> = {};
      for (let round = 0; round < 2 && response.status === 409; round++) {
        const gate = await response.json().catch(() => null);
        if (gate?.requiresUnsealedConfirmation) {
          const typed = await askText({
            title: 'Unsealed backup',
            description: `${gate.error} Type "${UNSEALED_PHRASE}" to restore it.`,
            placeholder: UNSEALED_PHRASE,
            confirmText: 'Restore',
            validator: v => v.trim().toLowerCase() === UNSEALED_PHRASE ? null : `Type "${UNSEALED_PHRASE}"`,
          });
          if (typed === null) {
            setLoading(false);
            return;
          }
          answers['x-restore-unsealed-confirm'] = typed;
          response = await fetch(endpoint, { method: 'POST', headers: { ...baseHeaders, ...answers }, body: restoreFile });
          continue;
        }
        // MBM-384: a backup from another organization (or changed) is refused outright
        if (!gate?.requiresBaseConfirmation) throw new Error(gate?.error || 'Restore refused');
        if (gate?.requiresBaseConfirmation) {
          const baseWhen = gate.incremental?.baseBackupTimestamp
            ? new Date(gate.incremental.baseBackupTimestamp).toLocaleString()
            : 'its base backup';
          const proceed = await confirm({
            title: 'Incremental backup',
            description: `This backup only contains images added since ${new Date(gate.incremental.since).toLocaleString()}. Have you already restored the full backup from ${baseWhen} to this database? Only continue if you have — otherwise older images will be missing.`,
            confirmText: 'Yes, continue',
            cancelText: 'Cancel',
          });
          if (!proceed) {
            setLoading(false);
            return;
          }
          answers['x-restore-confirm-base'] = 'true';
          response = await fetch(endpoint, {
            method: 'POST',
            headers: { ...baseHeaders, ...answers },
            body: restoreFile,
          });
        }
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
        console.error('[Restore] API error:', errorData);
        throw new Error(errorData.error || errorData.details || 'Restore failed');
      }

      const result = await response.json();
      console.log('[Restore] Result:', result);

      // If the API returned a `results` object, it's a completed (wait=true) response
      if (result?.results) {
        setRestoreResult(result as RestoreResult);
        setRestoreProgressId(null);
        setRestoreProgress(null);
      } else if (result?.progressId) {
        // Background restore started - use progressId to poll
        setRestoreResult(null);
        setRestoreProgressId(result.progressId as string);
        setRestoreProgress(null);
      } else {
        // Fallback: may contain message only
        setRestoreResult(null);
        setRestoreProgressId(null);
        setRestoreProgress(null);
      }
    } catch (error: any) {
      console.error('[Restore] Error:', error);
      await customAlert({
        title: 'Restore Failed',
        description: error.message || 'The restore operation failed. Please check the backup file and try again.'
      });
    } finally {
      setLoading(false);
    }
  };

  const handleValidate = async () => {
    if (!restoreFile) return;

    try {
      setValidating(true);
      setValidationResult(null);
      validateAbortRef.current = new AbortController();

      // Check if file is compressed
      const isCompressed = restoreFile.name.endsWith('.gz') || restoreFile.name.endsWith('.json.gz');

      console.log('[Validate] File:', restoreFile.name, 'Size:', restoreFile.size, 'Compressed:', isCompressed);

      // Streaming upload (same fix as restore - see
      // ai-contexts/project-plans/review/projectplan-NOTKT-streaming-backup-restore-2026-09-13.md):
      // send the raw file directly instead of arrayBuffer()+base64-encoding
      // it (or text()+JSON.parse()) client-side.
      console.log('[Validate] Sending streamed validation request...');
      const response = await fetch('/api/backup/validate', {
        method: 'POST',
        headers: {
          'x-restore-stream': 'true',
          'x-restore-compressed': isCompressed ? 'true' : 'false',
          'Content-Type': isCompressed ? 'application/gzip' : 'application/json',
        },
        body: restoreFile,
        signal: validateAbortRef.current.signal,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
        throw new Error(errorData.error || errorData.details || 'Validation failed');
      }

      const result = await response.json();
      console.log('[Validate] Validation complete:', result);
      setValidationResult(result);

      // Show summary alert
      const summary = result.summary;
      const statusEmoji = {
        'success': '✅',
        'warning': '⚠️',
        'error': '❌'
      }[summary.overallStatus] || '📊';

      await customAlert({
        title: `${statusEmoji} Validation ${summary.overallStatus.toUpperCase()}`,
        description: result.message || 'Validation complete. See details below.'
      });
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        toast.push('Validation stopped', { type: 'warning' });
        return;
      }
      console.error('[Validate] Error:', error);
      await customAlert({
        title: 'Validation Failed',
        description: error.message || 'Failed to validate backup file.'
      });
    } finally {
      validateAbortRef.current = null;
      setValidating(false);
    }
  };

  // Drag and drop handlers
  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      // Validate file type
      const isJson = droppedFile.type === 'application/json' || droppedFile.name.endsWith('.json');
      const isGzip = droppedFile.type === 'application/gzip' || droppedFile.type === 'application/x-gzip' || droppedFile.name.endsWith('.gz') || droppedFile.name.endsWith('.json.gz');

      if (isJson || isGzip) {
        setRestoreFile(droppedFile);
        setRestoreResult(null);
      } else {
        await customAlert({ title: 'Invalid File', description: 'Please select a JSON or compressed (.json.gz) backup file.' });
      }
    }
  };

  // Poll progress endpoint when we have a progressId
  useEffect(() => {
    if (!restoreProgressId) {
      if (pollingRef.current) {
        window.clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
      return;
    }

    const poll = async () => {
      try {
        const res = await fetch(`/api/backup/progress?id=${encodeURIComponent(restoreProgressId)}`);
        if (res.status === 404) {
          polling404Count.current += 1;
          // After 3 consecutive 404s, stop polling and show alert
          if (polling404Count.current >= 3) {
            if (pollingRef.current) {
              window.clearInterval(pollingRef.current);
              pollingRef.current = null;
            }
            await customAlert({ title: 'Restore Progress Unavailable', description: 'The restore progress ID could not be found on the server. The background restore may have failed or the server restarted. Please try again or check server logs.' });
            setRestoreProgressId(null);
          }
          return
        }
        polling404Count.current = 0;
        if (res.ok) {
          const data = await res.json();
          setRestoreProgress(data?.progress ?? null);

          // Stop polling if model indicates completion or error
          const model = data?.progress?.model;
          if (model === 'cancelled') {
            // MBM-334: stopped by the user part-way
            if (pollingRef.current) {
              window.clearInterval(pollingRef.current);
              pollingRef.current = null;
            }
            setRestoreProgressId(null);
            customAlert({
              title: '⏹ Restore Stopped',
              description: 'The restore was stopped. Records restored before the stop were kept. Run the restore again with the same file to finish it.\n\nClick OK to reload the application.',
              onOK: () => { window.location.reload() },
            });
            return;
          }
          const isComplete = model === 'completed' ||
                           (data?.progress?.total && data?.progress?.processed &&
                            data.progress.processed >= data.progress.total);
          const isError = model === 'error';

          if (isComplete) {
            if (pollingRef.current) {
              window.clearInterval(pollingRef.current);
              pollingRef.current = null;
            }

            // Build detailed summary
            const progress = data?.progress;
            const totalProcessed = progress?.processed ?? 0;
            const totalSkipped = progress?.skipped ?? 0;
            const total = progress?.total ?? 0;

            let summary = `Successfully restored ${totalProcessed} records out of ${total} total.`;

            if (totalSkipped > 0) {
              summary += `\n\n⚠️ ${totalSkipped} records were skipped:`;
              if (progress?.skippedReasons) {
                if (progress.skippedReasons.foreignKeyErrors > 0) {
                  summary += `\n• ${progress.skippedReasons.foreignKeyErrors} foreign key constraint errors (missing referenced data)`;
                }
                if (progress.skippedReasons.validationErrors > 0) {
                  summary += `\n• ${progress.skippedReasons.validationErrors} validation errors (duplicate or invalid data)`;
                }
                if (progress.skippedReasons.otherErrors > 0) {
                  summary += `\n• ${progress.skippedReasons.otherErrors} other errors`;
                }
              }
            }

            summary += '\n\nClick OK to reload the application.';

            // Mark as finished
            setRestoreProgressId(null);
            // Show floating completion alert — reload fires synchronously on OK click
            customAlert({
              title: totalSkipped > 0 ? '⚠️ Restore Complete (with warnings)' : '✅ Restore Complete!',
              description: summary,
              onOK: () => { window.location.reload() },
            });
          } else if (isError) {
            if (pollingRef.current) {
              window.clearInterval(pollingRef.current);
              pollingRef.current = null;
            }
            setRestoreProgressId(null);
            await customAlert({ title: 'Restore Failed', description: 'The restore operation encountered errors. Please check the logs.' });
          }
        }
      } catch (err) {
        console.warn('Failed to poll backup progress', err);
      }
    };

    // Start immediate poll then interval
    void poll();
    pollingRef.current = window.setInterval(poll, 2000) as unknown as number;

    return () => {
      if (pollingRef.current) {
        window.clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };
  }, [restoreProgressId]);

  const backupTypes = [
    {
      id: 'full' as const,
      name: 'Full Backup (Production)',
      description: 'Complete database backup excluding demo businesses (recommended for production backups)',
      icon: Database,
    },
    {
      id: 'demo-only' as const,
      name: '🎭 Demo Businesses Only',
      description: 'Backup only demo businesses with all their data for restoration or migration',
      icon: Database,
    },
    {
      id: 'users' as const,
      name: 'Users & Permissions',
      description: 'User accounts, business memberships, and permission settings',
      icon: Users,
    },
    {
      id: 'business-data' as const,
      name: 'Business Data',
      description: 'Business information, settings, and business-specific data',
      icon: Building,
    },
    {
      id: 'employees' as const,
      name: 'Employee Data',
      description: 'Employee records, contracts, and employment information',
      icon: UserCheck,
    },
    {
      id: 'reference-data' as const,
      name: 'Reference Data',
      description: 'Job titles, compensation types, benefit types, and system templates',
      icon: HardDrive,
    },
  ];

  const busyLabel = busyOperation === 'validate' ? 'Validating backup'
    : busyOperation === 'restore' ? 'Restoring backup'
    : downloadingBackupFile ? 'Downloading backup file'
    : 'Creating backup';
  const busyProgress = busyOperation === 'restore' ? restoreProgress : busyOperation === 'backup' ? backupProgress : null;
  const busyModel: string | undefined = busyProgress?.model;
  const busyCounts = busyModel ? busyProgress?.counts?.[busyModel] : undefined;

  return (
    <div className="space-y-8">
      {/* MBM-334: lock the whole app (header, sidebar, page) while it runs */}
      {busyOperation && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[99990] flex items-center justify-center bg-slate-900 p-4"
          role="alertdialog"
          aria-modal="true"
          aria-label={busyLabel}
        >
          <div className="w-full max-w-md rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-6 shadow-xl text-center space-y-4">
            <Loader2 className="h-10 w-10 animate-spin text-blue-600 mx-auto" />
            <div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{busyLabel}…</h3>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                The app is locked until this finishes. Please don&apos;t close or reload this tab.
              </p>
            </div>
            {/* MBM-393: whose data this is */}
            {contextText && (
              <div className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-300 text-left space-y-1">
                <p><span className="font-semibold">{busyOperation === 'restore' ? 'Restoring into:' : busyOperation === 'validate' ? 'Checking against:' : 'Backing up:'}</span> {contextText}</p>
                {busyOperation !== 'backup' && fileOrgText && <p><span className="font-semibold">File:</span> {fileOrgText}</p>}
              </div>
            )}
            {downloadingBackupFile && downloadBytes && (
              <div className="space-y-1">
                <p className="text-xs font-mono text-slate-600 dark:text-slate-300">
                  {mb(downloadBytes.received)}{downloadBytes.total ? ` / ${mb(downloadBytes.total)}` : ''}
                  {(() => {
                    const secs = (Date.now() - downloadBytes.startedAt) / 1000
                    const rate = secs > 2 ? downloadBytes.received / secs : 0
                    if (!rate) return ''
                    const left = downloadBytes.total > downloadBytes.received ? Math.round((downloadBytes.total - downloadBytes.received) / rate / 60) : 0
                    return ` · ${(rate / 1024).toFixed(0)} KB/s${downloadBytes.total ? ` · ${left < 1 ? 'under a minute' : `about ${left} min`} left` : ''}`
                  })()}
                </p>
                {downloadBytes.total > 0 && (
                  <div className="w-full h-2 rounded bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div className="h-2 bg-blue-600 transition-all" style={{ width: `${Math.min(100, Math.round(100 * downloadBytes.received / downloadBytes.total))}%` }} />
                  </div>
                )}
              </div>
            )}
            {busyModel && !['starting', 'creating', 'restoring'].includes(busyModel) && !(downloadingBackupFile && downloadBytes) && (
              <p className="text-xs font-mono text-slate-600 dark:text-slate-300">
                {busyModel}{busyCounts?.total ? ` — ${busyCounts.processed ?? 0}/${busyCounts.total}` : ''}
              </p>
            )}
            {busyOperation === 'restore' && (restoreProgress?.total ?? 0) > 0 && (
              <div className="w-full h-2 rounded bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div
                  className="h-2 bg-blue-600 transition-all"
                  style={{ width: `${Math.min(100, Math.round(100 * Object.values(restoreProgress?.counts ?? {}).reduce((s: number, c: any) => s + (c?.processed ?? 0), 0) / restoreProgress.total))}%` }}
                />
              </div>
            )}
            <Button
              type="button"
              variant="destructive"
              onClick={handleStop}
              disabled={!canStop}
              title={!canStop && !stopping ? 'Stop becomes available once the job has started on the server' : undefined}
            >
              {stopping ? 'Stopping…' : busyOperation === 'validate' ? 'Stop validation' : busyOperation === 'restore' ? 'Stop restore' : 'Stop backup'}
            </Button>
            {!canStop && !stopping && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {downloadingBackupFile ? 'The backup is finished; the file is downloading.' : 'Preparing — Stop is available in a moment.'}
              </p>
            )}
          </div>
        </div>,
        document.body
      )}
      {/* Backup Section */}
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-2">
            Create Backup
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Create a backup of your database for safekeeping or migration purposes.
            Choose the type of data to include in your backup.
          </p>
          {contextText && (
            <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">
              <span className="font-semibold">Backs up:</span> {contextText}
            </p>
          )}
        </div>

        {/* Backup Type Selection */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {backupTypes.map((type) => {
            const Icon = type.icon;
            return (
              <div
                key={type.id}
                className={`p-4 border rounded-lg cursor-pointer transition-colors ${backupOptions.type === type.id
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-950'
                    : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                onClick={() =>
                  setBackupOptions({ ...backupOptions, type: type.id })
                }
              >
                <div className="flex items-start gap-3">
                  <Icon className="h-5 w-5 text-blue-600 mt-0.5" />
                  <div>
                    <h4 className="font-medium text-slate-900 dark:text-slate-100">
                      {type.name}
                    </h4>
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      {type.description}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Demo Business Selector */}
        {backupOptions.type === 'demo-only' && (
          <div className="p-4 bg-purple-50 border border-purple-200 rounded-lg dark:bg-purple-950 dark:border-purple-800">
            <h4 className="text-sm font-medium text-purple-900 dark:text-purple-100 mb-3">
              Select Demo Business to Backup
            </h4>
            <select
              value={backupOptions.selectedDemoBusinessId || ''}
              onChange={(e) =>
                setBackupOptions({
                  ...backupOptions,
                  selectedDemoBusinessId: e.target.value || undefined,
                })
              }
              className="w-full p-2 border border-purple-300 rounded-md bg-white dark:bg-slate-800 dark:border-purple-700 text-slate-900 dark:text-slate-100"
            >
              <option value="">All Demo Businesses ({demoBusinesses.length})</option>
              {demoBusinesses.map((business) => (
                <option key={business.id} value={business.id}>
                  {business.name} ({business.type}) - {business.counts.products} products, {business.counts.categories} categories
                </option>
              ))}
            </select>
            {loadingDemos && (
              <p className="text-xs text-purple-600 dark:text-purple-400 mt-2">
                Loading demo businesses...
              </p>
            )}
          </div>
        )}

        {/* Real Business Selector - for users, business-data, and employees backups */}
        {(backupOptions.type === 'users' || backupOptions.type === 'business-data' || backupOptions.type === 'employees') && realBusinesses.length > 0 && (
          <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg dark:bg-blue-950 dark:border-blue-800">
            <h4 className="text-sm font-medium text-blue-900 dark:text-blue-100 mb-3">
              Select Business to Backup (Optional)
            </h4>
            <select
              value={backupOptions.selectedRealBusinessId || ''}
              onChange={(e) =>
                setBackupOptions({
                  ...backupOptions,
                  selectedRealBusinessId: e.target.value || undefined,
                })
              }
              className="w-full p-2 border border-blue-300 rounded-md bg-white dark:bg-slate-800 dark:border-blue-700 text-slate-900 dark:text-slate-100"
            >
              <option value="">All Businesses ({realBusinesses.length})</option>
              {realBusinesses.map((business) => (
                <option key={business.id} value={business.id}>
                  {business.name} ({business.type}) - {business.counts.products} products, {business.counts.employees} employees
                </option>
              ))}
            </select>
            <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">
              Leave blank to backup all businesses, or select a specific business to backup only its data
            </p>
            {loadingRealBusinesses && (
              <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">
                Loading businesses...
              </p>
            )}
          </div>
        )}

        {/* Backup Options */}
        <div className="space-y-3">
          {backupOptions.type === 'full' && (
            <>
              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="includeBusinessData"
                  checked={backupOptions.includeBusinessData}
                  onChange={(e) =>
                    setBackupOptions({
                      ...backupOptions,
                      includeBusinessData: e.target.checked,
                    })
                  }
                  className="mr-2"
                />
                <label
                  htmlFor="includeBusinessData"
                  className="text-sm text-slate-700 dark:text-slate-300"
                >
                  Include business data (products, inventory, categories, suppliers, customers)
                </label>
              </div>
              
              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="includeAuditLogs"
                  checked={backupOptions.includeAuditLogs}
                  onChange={(e) =>
                    setBackupOptions({
                      ...backupOptions,
                      includeAuditLogs: e.target.checked,
                    })
                  }
                  className="mr-2"
                />
                <label
                  htmlFor="includeAuditLogs"
                  className="text-sm text-slate-700 dark:text-slate-300"
                >
                  Include audit logs (last 10,000 entries)
                </label>
              </div>
            </>
          )}
          
          {backupOptions.type !== 'demo-only' && backupOptions.type !== 'reference-data' && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg dark:bg-amber-950 dark:border-amber-800">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium text-amber-900 dark:text-amber-100">
                      Include Demo Data
                    </label>
                    <input
                      type="checkbox"
                      id="includeDemoData"
                      checked={backupOptions.includeDemoData}
                      onChange={(e) =>
                        setBackupOptions({
                          ...backupOptions,
                          includeDemoData: e.target.checked,
                        })
                      }
                      className="ml-2"
                    />
                  </div>
                  <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                    {backupOptions.includeDemoData 
                      ? '⚠️ Demo businesses will be included in this backup' 
                      : '✅ Demo businesses will be excluded (recommended for production)'}
                  </p>
                </div>
              </div>
            </div>
          )}
          {backupOptions.type === 'full' && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg dark:bg-blue-950 dark:border-blue-800">
              <div className="flex items-center justify-between">
                <label htmlFor="incrementalEnabled" className="text-sm font-medium text-blue-900 dark:text-blue-100">
                  Incremental (images added since a previous full backup)
                </label>
                <input
                  type="checkbox"
                  id="incrementalEnabled"
                  checked={incrementalEnabled}
                  onChange={(e) => {
                    setIncrementalEnabled(e.target.checked);
                    if (!e.target.checked) { setBaseBackupFile(null); setBaseBackupMeta(null); }
                  }}
                  className="ml-2"
                />
              </div>
              <p className="text-xs text-blue-700 dark:text-blue-300 mt-1">
                Everything except image files is still backed up in full — only image blobs are limited to ones added since your last full backup, to keep the file small. Must later be restored on top of that same full backup, never on its own.
              </p>
              {incrementalEnabled && (
                <div className="mt-2 space-y-1.5">
                  <label className="text-xs font-medium text-blue-900 dark:text-blue-100 block">
                    Select the full backup file this extends
                  </label>
                  <input
                    type="file"
                    accept=".json,.gz,.json.gz"
                    onChange={handleBaseBackupSelect}
                    disabled={readingBaseBackup}
                    className="block w-full text-xs text-blue-900 dark:text-blue-100 file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-blue-600 file:text-white"
                  />
                  {readingBaseBackup && <p className="text-xs text-blue-700 dark:text-blue-300">Reading backup file…</p>}
                  {baseBackupMeta && (
                    <p className="text-xs text-green-700 dark:text-green-400">
                      ✓ Base backup from {new Date(baseBackupMeta.timestamp).toLocaleString()} — images added after this will be included
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Create Backup Button */}
        <div className="flex justify-end">
          <Button
            onClick={handleBackup}
            disabled={loading || (incrementalEnabled && !baseBackupMeta)}
            variant="outline"
            className="flex items-center gap-2"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            {loading ? (downloadingBackupFile ? 'Downloading Backup...' : 'Creating Backup...') : incrementalEnabled ? 'Create Incremental Backup' : 'Create Backup'}
          </Button>
        </div>

        {backupProgress && (() => {
          const counts = backupProgress?.counts ?? {};
          const modelEntries = Object.entries(counts) as [string, { processed?: number; total?: number }][];
          const isComplete = backupProgress?.model === 'completed';
          const isInProgress = !isComplete;

          // Total record count isn't known upfront for a backup (unlike
          // restore, which reads it from the uploaded file before starting)
          // - track tables completed out of the fixed, known-upfront table
          // count instead of records processed out of a total.
          const tablesTotal = backupProgress?.totalTables ?? 0;
          const tablesDone = modelEntries.filter(([, s]) => (s.total ?? 0) > 0 && (s.processed ?? 0) >= (s.total ?? 0)).length;
          const percent = tablesTotal > 0 ? Math.min(100, Math.round((tablesDone / tablesTotal) * 100)) : 0;

          const activeModel = isInProgress ? backupProgress?.model : undefined;
          const activeStats = activeModel && activeModel !== 'starting' && activeModel !== 'creating' ? counts[activeModel] : undefined;

          return (
            <div className="p-4 bg-green-50 border border-green-200 rounded-lg dark:bg-green-950 dark:border-green-800">
              <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <CheckCircle className="h-5 w-5 text-green-600 shrink-0" />
                  <h4 className="font-medium text-green-900 dark:text-green-100">
                    {isComplete ? 'Backup Completed' : downloadingBackupFile ? 'Downloading Backup File...' : 'Backup In Progress'}
                  </h4>
                  {activeModel && activeStats && (
                    <span className="flex items-center gap-1 text-xs bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full font-mono">
                      <span className="animate-pulse">↻</span>
                      <span className="font-semibold">{activeModel}</span>
                      <span className="text-blue-600 dark:text-blue-400">
                        {(activeStats.processed ?? 0).toLocaleString()}{activeStats.total ? ` / ${activeStats.total.toLocaleString()}` : ''}
                      </span>
                    </span>
                  )}
                </div>
                {isInProgress && tablesTotal > 0 && (
                  <span className="text-xs font-medium text-green-700 dark:text-green-300 shrink-0">
                    {tablesDone} / {tablesTotal} tables ({percent}%)
                  </span>
                )}
              </div>

              {/* Progress bar */}
              {isInProgress && tablesTotal > 0 && (
                <div className="mb-3">
                  <div className="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                    <div
                      className="h-2 bg-green-600 dark:bg-green-400 transition-all duration-300"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Scrolling table-by-table progress log — only show tables that have started */}
              {modelEntries.filter(([, s]) => (s.processed ?? 0) > 0).length > 0 && (
                <RestoreProgressLog
                  entries={modelEntries.filter(([, s]) => (s.processed ?? 0) > 0)}
                  currentModel={activeModel}
                  isComplete={isComplete}
                />
              )}
            </div>
          );
        })()}
      </div>

      {/* Divider */}
      {canRestore && <div className="border-t border-slate-200 dark:border-slate-700"></div>}

      {/* Restore Section */}
      {canRestore && <div className="space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-2">
            Restore from Backup
          </h3>
          <div className="p-4 bg-red-50 border border-red-200 rounded-lg dark:bg-red-950 dark:border-red-800">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600 mt-0.5" />
              <div>
                <h4 className="font-medium text-red-900 dark:text-red-100">
                  Warning: Data Overwrite
                </h4>
                <p className="text-sm text-red-700 dark:text-red-300">
                  Restoring from backup will overwrite existing data. This
                  action cannot be undone. It&apos;s recommended to create a
                  backup before restoring.
                </p>
              </div>
            </div>
          </div>
          {contextText && (
            <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">
              <span className="font-semibold">Restores into:</span> {contextText}
            </p>
          )}
        </div>

        {/* File Upload */}
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.gz,.json.gz,application/json,application/gzip,application/x-gzip"
            onChange={handleFileSelect}
            className="hidden"
          />

          <div
            className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors ${
              restoreFile
                ? 'border-green-300 bg-green-50 dark:border-green-700 dark:bg-green-950'
                : isDragging
                ? 'border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950'
                : 'border-slate-300 hover:border-slate-400 dark:border-slate-600 dark:hover:border-slate-500'
            }`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {restoreFile ? (
              <div className="space-y-2">
                <CheckCircle className="h-8 w-8 text-green-600 mx-auto" />
                <p className="text-green-900 dark:text-green-100 font-medium">
                  Backup file selected
                </p>
                <p className="text-sm text-green-700 dark:text-green-300">
                  {restoreFile.name} ({(restoreFile.size / 1024).toFixed(1)} KB)
                </p>
                {fileOrgText && (
                  <p className="text-sm text-slate-700 dark:text-slate-300">
                    <span className="font-semibold">This file:</span> {fileOrgText}
                  </p>
                )}
                {restoreOrgMismatch && (
                  <p className="text-sm font-medium text-red-700 dark:text-red-400">
                    This file holds {restoreFileInfo?.organization?.name ?? restoreFileInfo?.organization?.slug}&apos;s data. It can only be restored into that organization, not into {backupContext?.organization?.name}.
                  </p>
                )}
                <div className="flex flex-wrap justify-center gap-2 mt-4">
                  <Button
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Choose Different File
                  </Button>
                  <Button onClick={handleValidate} disabled={validating || loading} variant="outline">
                    {validating ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Validating...
                      </>
                    ) : (
                      <>
                        <CheckCircle className="h-4 w-4 mr-2" />
                        Validate Backup
                      </>
                    )}
                  </Button>
                  <Button onClick={handleRestore} disabled={loading || validating} variant="outline">
                    {loading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Restoring...
                      </>
                    ) : (
                      <>
                        <Upload className="h-4 w-4 mr-2" />
                        Restore Data
                      </>
                    )}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <HardDrive className="h-8 w-8 text-slate-400 mx-auto" />
                <p className="text-slate-900 dark:text-slate-100 font-medium">
                  {isDragging ? 'Drop backup file here' : 'Select or Drop Backup File'}
                </p>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {isDragging
                    ? 'Release to upload the file'
                    : 'Drag and drop a .json or .json.gz backup file, or click to browse'}
                </p>
                <Button
                  onClick={() => fileInputRef.current?.click()}
                  variant="outline"
                  className="mt-4"
                >
                  <Upload className="h-4 w-4 mr-2" />
                  Choose File
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* Validation Results */}
        {validationResult && (
          <div className={`p-4 border-2 rounded-lg ${
            validationResult.summary.overallStatus === 'success'
              ? 'bg-green-50 border-green-500 dark:bg-green-950 dark:border-green-600'
              : validationResult.summary.overallStatus === 'warning'
              ? 'bg-amber-50 border-amber-500 dark:bg-amber-950 dark:border-amber-600'
              : 'bg-red-50 border-red-500 dark:bg-red-950 dark:border-red-600'
          }`}>
            <div className="flex items-center gap-3 mb-4">
              {validationResult.summary.overallStatus === 'success' && <CheckCircle className="h-7 w-7 text-green-600" />}
              {validationResult.summary.overallStatus === 'warning' && <AlertTriangle className="h-7 w-7 text-amber-600" />}
              {validationResult.summary.overallStatus === 'error' && <AlertTriangle className="h-7 w-7 text-red-600" />}
              <div>
                <h4 className={`font-bold text-xl ${
                  validationResult.summary.overallStatus === 'success'
                    ? 'text-green-900 dark:text-green-100'
                    : validationResult.summary.overallStatus === 'warning'
                    ? 'text-amber-900 dark:text-amber-100'
                    : 'text-red-900 dark:text-red-100'
                }`}>
                  {validationResult.summary.overallStatus === 'success' && '✅ Perfect Match'}
                  {validationResult.summary.overallStatus === 'warning' && '⚠️ Warning - Some Differences'}
                  {validationResult.summary.overallStatus === 'error' && '❌ Mismatch Detected'}
                </h4>
                <p className={`text-sm ${
                  validationResult.summary.overallStatus === 'success'
                    ? 'text-green-700 dark:text-green-300'
                    : validationResult.summary.overallStatus === 'warning'
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-red-700 dark:text-red-300'
                }`}>
                  {validationResult.message}
                </p>
              </div>
            </div>

            {/* Critical: Show Unexpected Mismatches First */}
            {validationResult.summary.unexpectedMismatches > 0 && (
              <div className="mb-4 p-4 bg-red-100 border-2 border-red-400 rounded-lg dark:bg-red-900 dark:border-red-600">
                <div className="flex items-start gap-2 mb-3">
                  <AlertTriangle className="h-6 w-6 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <h5 className="font-bold text-red-900 dark:text-red-100 text-lg mb-1">
                      {validationResult.summary.unexpectedMismatches} Table{validationResult.summary.unexpectedMismatches > 1 ? 's' : ''} Don't Match
                    </h5>
                    <p className="text-sm text-red-800 dark:text-red-200 mb-3">
                      These tables have different record counts than the backup, which shouldn't happen. This might mean the database was modified after restore.
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  {validationResult.summary.results
                    .filter((r: any) => r.status === 'unexpected-mismatch')
                    .map((result: any, index: number) => (
                      <div key={index} className="p-3 bg-white dark:bg-slate-800 rounded border-l-4 border-red-500">
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-bold text-red-900 dark:text-red-100 text-base">
                            📋 {result.tableName}
                          </span>
                          <span className="text-2xl">❌</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-sm mb-2">
                          <div className="text-red-800 dark:text-red-200">
                            <span className="font-medium">In Backup:</span> <span className="font-bold">{result.backupCount} records</span>
                          </div>
                          <div className="text-red-800 dark:text-red-200">
                            <span className="font-medium">In Database:</span> <span className="font-bold">{result.databaseCount} records</span>
                          </div>
                        </div>
                        <div className="text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950 p-2 rounded">
                          <span className="font-medium">⚠️ Issue:</span>{' '}
                          {result.databaseCount > result.backupCount
                            ? `Database has ${result.difference} EXTRA record${result.difference > 1 ? 's' : ''} not in backup`
                            : `Database is MISSING ${result.difference} record${result.difference > 1 ? 's' : ''} from backup`}
                        </div>
                        {result.notes && (
                          <div className="mt-2 text-xs text-red-600 dark:text-red-400 italic">
                            {result.notes}
                          </div>
                        )}
                        <div className="mt-2 text-xs text-red-600 dark:text-red-400">
                          <span className="font-medium">💡 Likely Cause:</span>{' '}
                          {result.databaseCount > result.backupCount
                            ? 'Data was added to database after restore (or auto-created by system)'
                            : 'Data failed to restore from backup (check restore logs)'}
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Summary Statistics */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm mb-4">
              <div className="text-blue-800 dark:text-blue-200">
                <span className="font-medium">Total Tables:</span>{' '}
                <span className="font-bold text-blue-900 dark:text-blue-100">
                  {validationResult.summary.totalTables}
                </span>
              </div>
              <div className="text-green-800 dark:text-green-200">
                <span className="font-medium">✅ Exact Matches:</span>{' '}
                <span className="font-bold text-green-900 dark:text-green-100">
                  {validationResult.summary.exactMatches}
                </span>
              </div>
              <div className="text-amber-800 dark:text-amber-200">
                <span className="font-medium">⚠️ Expected Diff:</span>{' '}
                <span className="font-bold text-amber-900 dark:text-amber-100">
                  {validationResult.summary.expectedDifferences}
                </span>
              </div>
              <div className="text-red-800 dark:text-red-200">
                <span className="font-medium">❌ Mismatches:</span>{' '}
                <span className="font-bold text-red-900 dark:text-red-100">
                  {validationResult.summary.unexpectedMismatches}
                </span>
              </div>
            </div>

            {/* Detailed Report */}
            {validationResult.report && (
              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-medium text-blue-900 dark:text-blue-100 hover:underline">
                  View Detailed Report
                </summary>
                <pre className="mt-2 p-4 bg-slate-100 dark:bg-slate-900 rounded text-xs overflow-x-auto whitespace-pre-wrap">
                  {validationResult.report}
                </pre>
              </details>
            )}

            {/* Expected Differences Section */}
            {validationResult.summary.expectedDifferences > 0 && (
              <div className="mb-4 p-3 bg-amber-100 border border-amber-400 rounded-lg dark:bg-amber-900 dark:border-amber-600">
                <h5 className="font-medium text-amber-900 dark:text-amber-100 mb-2 flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5" />
                  {validationResult.summary.expectedDifferences} Expected Difference{validationResult.summary.expectedDifferences > 1 ? 's' : ''}
                </h5>
                <p className="text-xs text-amber-800 dark:text-amber-200 mb-2">
                  These are normal differences caused by foreign key constraints or validation errors during restore.
                </p>
                <details>
                  <summary className="cursor-pointer text-sm text-amber-700 dark:text-amber-300 hover:underline">
                    Show {validationResult.summary.expectedDifferences} expected difference{validationResult.summary.expectedDifferences > 1 ? 's' : ''}
                  </summary>
                  <div className="mt-2 space-y-1 max-h-48 overflow-y-auto">
                    {validationResult.summary.results
                      .filter((r: any) => r.status === 'expected-difference')
                      .map((result: any, index: number) => (
                        <div key={index} className="text-xs p-2 bg-white dark:bg-slate-800 rounded">
                          <span className="font-medium">{result.tableName}:</span> Backup {result.backupCount} → DB {result.databaseCount}
                          {result.notes && <div className="text-amber-600 dark:text-amber-400 mt-1">{result.notes}</div>}
                        </div>
                      ))}
                  </div>
                </details>
              </div>
            )}

            {/* All Results Section */}
            {validationResult.summary.results && validationResult.summary.results.length > 0 && (
              <div className="mt-4">
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-slate-300 hover:underline mb-2">
                    📊 View All {validationResult.summary.totalTables} Table Results
                  </summary>
                  <div className="space-y-1 max-h-96 overflow-y-auto mt-2">
                    {validationResult.summary.results.map((result: any, index: number) => (
                      <div
                        key={index}
                        className={`text-xs p-2 rounded ${
                          result.status === 'exact-match'
                            ? 'bg-green-50 dark:bg-green-950 text-green-800 dark:text-green-200'
                            : result.status === 'expected-difference'
                            ? 'bg-amber-50 dark:bg-amber-950 text-amber-800 dark:text-amber-200'
                            : 'bg-red-50 dark:bg-red-950 text-red-800 dark:text-red-200'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium">{result.tableName}</span>
                          <span>
                            {result.status === 'exact-match' && '✅'}
                            {result.status === 'expected-difference' && '⚠️'}
                            {result.status === 'unexpected-mismatch' && '❌'}
                          </span>
                        </div>
                        <div className="mt-1">
                          Backup: {result.backupCount} | Database: {result.databaseCount}
                          {result.difference > 0 && ` | Diff: ${result.difference}`}
                        </div>
                        {result.notes && (
                          <div className="mt-1 text-xs opacity-75">{result.notes}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              </div>
            )}
          </div>
        )}

        {/* Restore Results */}
        { (restoreResult || restoreProgress) && (() => {
          const isInProgress = restoreProgress && !restoreResult;
          const counts = restoreProgress?.counts ?? {};
          const modelEntries = Object.entries(counts) as [string, { processed?: number; total?: number }][];
          const processed = restoreProgress?.processed ?? 0;
          const skipped = restoreProgress?.skipped ?? 0;
          const total = restoreProgress?.total ?? 0;
          const percent = total > 0 ? Math.min(100, Math.round(((processed + skipped) / total) * 100)) : 0;

          const activeModel = isInProgress ? restoreProgress?.model : undefined;
          const activeStats = activeModel && activeModel !== 'completed' ? counts[activeModel] : undefined;

          return (
            <div className="p-4 bg-green-50 border border-green-200 rounded-lg dark:bg-green-950 dark:border-green-800">
              <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <CheckCircle className="h-5 w-5 text-green-600 shrink-0" />
                  <h4 className="font-medium text-green-900 dark:text-green-100">
                    {restoreResult ? 'Restore Completed' : 'Restore In Progress'}
                  </h4>
                  {activeModel && activeModel !== 'completed' && (
                    <span className="flex items-center gap-1 text-xs bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full font-mono">
                      <span className="animate-pulse">↻</span>
                      <span className="font-semibold">{activeModel}</span>
                      {activeStats && (
                        <span className="text-blue-600 dark:text-blue-400">
                          {(activeStats.processed ?? 0).toLocaleString()}{activeStats.total ? ` / ${activeStats.total.toLocaleString()}` : ''}
                        </span>
                      )}
                    </span>
                  )}
                </div>
                {isInProgress && total > 0 && (
                  <span className="text-xs font-medium text-green-700 dark:text-green-300 shrink-0">
                    {processed.toLocaleString()} / {total.toLocaleString()} ({percent}%)
                  </span>
                )}
              </div>

              {/* Progress bar */}
              {isInProgress && total > 0 && (
                <div className="mb-3">
                  <div className="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                    <div
                      className="h-2 bg-green-600 dark:bg-green-400 transition-all duration-300"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Scrolling table-by-table progress log — only show tables that have started restoring */}
              {modelEntries.filter(([, s]) => (s.processed ?? 0) > 0).length > 0 && (
                <RestoreProgressLog entries={modelEntries.filter(([, s]) => (s.processed ?? 0) > 0)} currentModel={restoreProgress?.model} isComplete={!isInProgress} />
              )}

              {/* Errors */}
              {(restoreProgress?.errors?.length ?? 0) > 0 && (
                <div className="mt-3">
                  <h5 className="font-medium text-red-900 dark:text-red-100 mb-1 text-sm">
                    Errors ({restoreProgress!.errors!.length}):
                  </h5>
                  <div className="max-h-32 overflow-y-auto space-y-1">
                    {restoreProgress!.errors!.map((error: string, index: number) => (
                      <div key={index} className="text-xs text-red-800 dark:text-red-200">{error}</div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>}

      {/* Divider */}
      {canRestore && <div className="border-t border-slate-200 dark:border-slate-700"></div>}

      {/* Demo Business Management Section */}
      {canRestore && <>
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-2">
            🎭 Demo Business Management
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            View, backup, and manage your demo businesses. Demo businesses are used for testing and training purposes.
          </p>
        </div>

        {loadingDemos ? (
          <div className="text-center py-8">
            <Loader2 className="h-8 w-8 animate-spin text-blue-600 mx-auto mb-2" />
            <p className="text-sm text-slate-600 dark:text-slate-400">Loading demo businesses...</p>
          </div>
        ) : demoBusinesses.length === 0 ? (
          <div className="text-center py-12 bg-slate-50 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700">
            <Database className="h-16 w-16 text-slate-300 mx-auto mb-4" />
            <h3 className="text-lg font-medium text-slate-900 dark:text-slate-100 mb-2">
              No Demo Businesses Found
            </h3>
            <p className="text-slate-600 dark:text-slate-400">
              There are no demo businesses in the system. You can create demo businesses from the admin panel.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {demoBusinesses.map((business) => (
              <div
                key={business.id}
                className="p-4 border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 hover:border-slate-300 dark:hover:border-slate-600 transition-colors"
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <h4 className="font-semibold text-slate-900 dark:text-slate-100">
                        {business.name}
                      </h4>
                      <span className="px-2 py-0.5 text-xs font-medium bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300 rounded">
                        {business.type}
                      </span>
                    </div>
                    {business.description && (
                      <p className="text-sm text-slate-600 dark:text-slate-400">
                        {business.description}
                      </p>
                    )}
                    <p className="text-xs text-slate-500 dark:text-slate-500 mt-1">
                      Created: {new Date(business.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>

                {/* Statistics Grid */}
                <div className="grid grid-cols-4 gap-2 mb-3">
                  <div className="text-center p-2 bg-blue-50 dark:bg-blue-950 rounded">
                    <div className="flex items-center justify-center mb-1">
                      <Package className="h-3 w-3 text-blue-600" />
                    </div>
                    <div className="text-xs font-semibold text-blue-900 dark:text-blue-100">
                      {business.counts.products}
                    </div>
                    <div className="text-xs text-blue-700 dark:text-blue-300">
                      Products
                    </div>
                  </div>
                  <div className="text-center p-2 bg-green-50 dark:bg-green-950 rounded">
                    <div className="flex items-center justify-center mb-1">
                      <Boxes className="h-3 w-3 text-green-600" />
                    </div>
                    <div className="text-xs font-semibold text-green-900 dark:text-green-100">
                      {business.counts.categories}
                    </div>
                    <div className="text-xs text-green-700 dark:text-green-300">
                      Categories
                    </div>
                  </div>
                  <div className="text-center p-2 bg-amber-50 dark:bg-amber-950 rounded">
                    <div className="flex items-center justify-center mb-1">
                      <ShoppingCart className="h-3 w-3 text-amber-600" />
                    </div>
                    <div className="text-xs font-semibold text-amber-900 dark:text-amber-100">
                      {business.counts.suppliers}
                    </div>
                    <div className="text-xs text-amber-700 dark:text-amber-300">
                      Suppliers
                    </div>
                  </div>
                  <div className="text-center p-2 bg-purple-50 dark:bg-purple-950 rounded">
                    <div className="flex items-center justify-center mb-1">
                      <UsersIcon className="h-3 w-3 text-purple-600" />
                    </div>
                    <div className="text-xs font-semibold text-purple-900 dark:text-purple-100">
                      {business.counts.employees}
                    </div>
                    <div className="text-xs text-purple-700 dark:text-purple-300">
                      Employees
                    </div>
                  </div>
                </div>

                {/* Additional Stats */}
                <div className="text-xs text-slate-600 dark:text-slate-400 mb-3 space-y-1">
                  <div className="flex justify-between">
                    <span>Variants:</span>
                    <span className="font-medium">{business.counts.variants}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Stock Movements:</span>
                    <span className="font-medium">{business.counts.stockMovements}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Customers:</span>
                    <span className="font-medium">{business.counts.customers}</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setBackupOptions({
                        ...backupOptions,
                        type: 'demo-only',
                        selectedDemoBusinessId: business.id,
                      });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="flex-1"
                  >
                    <Download className="h-3 w-3 mr-1" />
                    Backup
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleDeleteDemoBusiness(business.id, business.name)}
                    disabled={deletingDemo === business.id}
                    className="text-red-600 hover:text-red-700 hover:border-red-300 dark:text-red-400"
                  >
                    {deletingDemo === business.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3" />
                    )}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Refresh Button */}
        <div className="flex justify-end">
          <Button
            variant="outline"
            onClick={loadDemoBusinesses}
            disabled={loadingDemos}
          >
            {loadingDemos ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                Refreshing...
              </>
            ) : (
              'Refresh List'
            )}
          </Button>
        </div>
      </div>
      </>}
    </div>
  );
}