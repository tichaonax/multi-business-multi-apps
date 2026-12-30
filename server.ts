/**
 * Custom Next.js Server with Socket.io Support
 *
 * This server wraps the Next.js application and adds Socket.io functionality
 * for real-time customer display synchronization across separate devices.
 */

import { createServer as createHttpServer } from 'http'
import { createServer as createHttpsServer } from 'https'
import { existsSync, readFileSync, statSync } from 'fs'
import { createSecureContext, SecureContext } from 'tls'
import { X509Certificate } from 'crypto'
import { join } from 'path'
import { parse } from 'url'
import next from 'next'
import { initSocketServer } from './src/lib/customer-display/socket-server'
import { r710AgentHub } from './src/lib/r710/agent-hub'
import { workstationAgentHub } from './src/lib/workstation-agents/agent-hub'
import { startAutoGenerateScheduler } from './src/lib/r710/auto-generate-scheduler'
import { startBusinessTargetRecalculationScheduler } from './src/lib/business-targets/recalculate-all-targets-scheduler'
import { startComboRequestExpiryScheduler } from './src/lib/expense-account/combo-request-expiry-scheduler'
import { startCustomerRequestExpiryScheduler } from './src/lib/customer-requests-expiry-scheduler' // MBM-405
import { startReceiptReminderScheduler } from './src/lib/expense-account/receipt-reminder-scheduler'
import { startVehicleLicenseReminderScheduler } from './src/lib/vehicles/license-reminder-scheduler'
import { startFarmAlertsScheduler } from './src/lib/farm-control/alerts-poller'
import { startFarmMotionScheduler } from './src/lib/farm-control/camera-events-poller'
import { startOverdueLoanScheduler } from './src/lib/loans/overdue-loan-scheduler'
import { startRestaurantExpenseReminderScheduler } from './src/lib/restaurant-expense-reminder-scheduler'
import { startBackgroundJobs } from './src/lib/background-jobs'
import { loadOrganizations, startOrganizationRefresh, listOrganizations, systemDatabaseReady, type OrganizationMode } from './src/lib/organizations'
import { runWithRequestOrganization } from './src/lib/organization-context'
import { decideRequest } from './src/lib/request-organization'
import { sendOrganizationFile } from './src/lib/org-files'
import { checkMigrationsAtStart } from './src/lib/migration-status'
import { join as joinPath } from 'path'

// Fails fast, loudly, if `npm install` hasn't been run since package.json
// last changed — see scripts/check-dependencies.js for why this exists.
// Runs regardless of how the server is started (npm start, the Windows
// service exe, ts-node in dev) since it's the server process itself doing
// the check, not an npm lifecycle hook that some start paths bypass.
// eslint-disable-next-line @typescript-eslint/no-var-requires
require(joinPath(process.cwd(), 'scripts', 'check-dependencies.js')).checkDependencies()

const dev = process.env.NODE_ENV !== 'production'
const hostname = '0.0.0.0'
const port = parseInt(process.env.PORT || '8080', 10)

// Load SSL certs if present — enables HTTPS for QZ Tray Chrome compatibility
// HTTPS activates whenever certs are found in ./certs/, regardless of NODE_ENV
// Use process.cwd() (not __dirname) so the path resolves to the project root
// whether running as ts-node (dev) or compiled dist/server.js (production)
const certsDir = join(process.cwd(), 'certs')
const certFiles = existsSync(certsDir)
  // Not the QZ Tray signing certificate (as install-server-cert.ps1): it has no key here
  ? require('fs').readdirSync(certsDir).filter((f: string) => f.endsWith('.pem') && !f.includes('-key') && f !== 'rootCA.pem' && f !== 'qz-certificate.pem')
  : []
const keyFiles = existsSync(certsDir)
  ? require('fs').readdirSync(certsDir).filter((f: string) => f.endsWith('-key.pem'))
  : []

// MBM-341: a Tailscale certificate for the server's tailnet name
// (deploy/server/06-tailscale-certificate.ps1) in certs/tailscale/, as Farm
// Control does: a browser that asks for that name gets it (trusted, no
// warning); any other name or an IP keeps the certificate above. Read again
// when the file changes (renewal), with no restart.
const tsCertPath = join(certsDir, 'tailscale', 'cert.pem')
const tsKeyPath = join(certsDir, 'tailscale', 'key.pem')
let tsCache: { mtime: number; x509: X509Certificate; ctx: SecureContext } | null = null
function tailscaleContext(servername?: string): SecureContext | null {
  try {
    if (!existsSync(tsCertPath) || !existsSync(tsKeyPath)) return null
    const mtime = statSync(tsCertPath).mtimeMs
    if (!tsCache || tsCache.mtime !== mtime) {
      const cert = readFileSync(tsCertPath)
      const key = readFileSync(tsKeyPath)
      tsCache = { mtime, x509: new X509Certificate(cert), ctx: createSecureContext({ cert, key }) }
      console.log(`[Server] Tailscale certificate loaded: ${tsCache.x509.subjectAltName}, valid until ${tsCache.x509.validTo}`)
    }
    if (servername && !tsCache.x509.checkHost(servername)) return null
    return tsCache.ctx
  } catch (err) {
    console.error('[Server] Tailscale certificate unusable, keeping the default one:', (err as Error).message)
    return null
  }
}

const hasOwnCert = certFiles.length > 0 && keyFiles.length > 0
const hasTailscaleCert = existsSync(tsCertPath) && existsSync(tsKeyPath)
const useHttps = hasOwnCert || hasTailscaleCert
const sslOptions = useHttps ? {
  // The default: this server's own certificate (IPs, localhost); the
  // Tailscale one when it is the only one
  cert: readFileSync(hasOwnCert ? join(certsDir, certFiles[0]) : tsCertPath),
  key: readFileSync(hasOwnCert ? join(certsDir, keyFiles[0]) : tsKeyPath),
  SNICallback: (servername: string, cb: (err: Error | null, ctx?: SecureContext) => void) => {
    cb(null, tailscaleContext(servername) ?? undefined)
  },
} : null

// MBM-379: while a release installs, deploy/server/maintenance-page.js answers
// on this port with an "MBM is being updated" page. Once the app is ready it
// asks it to let go of the port, so the gap is a moment. No stand-in running:
// the request fails at once and nothing changes.
function releaseMaintenancePage(attempt = 1): Promise<void> {
  return new Promise(resolve => {
    const mod = useHttps ? require('https') : require('http')
    const req = mod.get({ host: '127.0.0.1', port, path: '/__mbm-maintenance/handoff', rejectUnauthorized: false, timeout: 3000, agent: false }, (res: any) => {
      res.resume()
      res.on('end', () => {
        console.log(res.statusCode === 200 ? '[Server] the "being updated" page let go of the port' : `[Server] "being updated" page hand-over answered ${res.statusCode}`)
        setTimeout(resolve, res.statusCode === 200 ? 500 : 0)
      })
    })
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', (e: any) => {
      // nothing on the port (the usual case) is not worth a line
      if (e?.code === 'ECONNREFUSED') return resolve()
      console.log(`[Server] "being updated" page hand-over failed (try ${attempt} of 3): ${e?.code || ''} ${e?.message}`)
      // a dropped connection may be a one-off: try again (the page also lets go by itself once MBM answers)
      if (attempt < 3) setTimeout(() => releaseMaintenancePage(attempt + 1).then(resolve), 1000)
      else resolve()
    })
  })
}

// Initialize Next.js app
const app = next({ dev, hostname, port })
const handle = app.getRequestHandler()

// MBM-384: the organization list (system database) is needed before the first
// request. No system database yet = 'legacy' (one database, as before). Any
// other failure (e.g. PostgreSQL not up yet) is retried rather than guessed.
async function loadOrganizationsAtStart(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      let mode = await loadOrganizations()
      if (mode === 'legacy' && systemDatabaseReady()) mode = await adoptDefaultOrganizationAtStart()
      console.log(`[Server] organizations: ${mode === 'legacy' ? 'none yet — one database, as before' : `${listOrganizations().length} (${mode})`}`)
      startOrganizationRefresh()
      return
    } catch (err: any) {
      console.error(`[Server] could not read the organizations (try ${attempt}), retrying in 5 s:`, err?.message || err)
      await new Promise(r => setTimeout(r, 5000))
    }
  }
}

// MBM-389: the upgrade to organizations needs no step on the server. The
// release's migrations create an empty system database; the first start after
// that makes today's database the default organization (HXI): every module
// licensed, every user in the sign-in directory, nothing in it changed. Once
// only — an organization then exists. If it fails the server runs as before
// (one database) and tries again at the next start.
async function adoptDefaultOrganizationAtStart(): Promise<OrganizationMode> {
  try {
    const { adoptDefaultOrganization } = await import('./src/lib/system/default-organization')
    const r = await adoptDefaultOrganization({ name: 'HXI', slug: 'hxi', actorEmail: 'server start (MBM-389 upgrade)' })
    console.log(`[Server] upgrade: this database is now the organization ${r.organization.name} (${r.organization.slug}); ${r.licences} module licences; ${r.directory.synced} users can sign in${r.directory.conflicts.length ? `; ${r.directory.conflicts.length} sign-in conflicts: ${r.directory.conflicts.join('; ')}` : ''}`)
  } catch (err: any) {
    const mode = await loadOrganizations()
    console.error(mode === 'legacy'
      ? '[Server] upgrade: could not set up the default organization (running as before; tried again at the next start):'
      : '[Server] upgrade: the default organization was created, but a later step failed (users still sign in; their directory entries are rebuilt when users change):', err?.message || err)
    return mode
  }
  return loadOrganizations()
}

// MBM-390: every database (system, main, each organization) has every
// migration of this release? A deployed release (release.json) catches a
// database that is behind up before taking requests; the workstation only
// says so (npm run db:deploy). /system shows the result.
const databasesReady = loadOrganizationsAtStart()
  .then(() => checkMigrationsAtStart({ catchUp: existsSync(join(process.cwd(), 'release.json')) }))

Promise.all([app.prepare(), databasesReady]).then(() => {
  // MBM-384: each request runs for the organization in its session cookie
  // (src/lib/request-organization.ts), so `@/lib/prisma` uses that database
  const requestHandler = (req: any, res: any) => {
    const parsedUrl = parse(req.url!, true)
    decideRequest(req, parsedUrl.pathname || '/')
      .then(decision => {
        if (decision.action === 'file') return sendOrganizationFile(res, decision.filePath) // MBM-384 5b
        if (decision.action === 'reply') {
          if (decision.location) res.writeHead(decision.status, { Location: decision.location })
          else res.writeHead(decision.status, { 'Content-Type': 'application/json' })
          res.end(decision.json ? JSON.stringify(decision.json) : undefined)
          return
        }
        return runWithRequestOrganization(decision.organizationId, () => handle(req, res, parsedUrl))
      })
      .catch(err => {
        console.error('Error occurred handling', req.url, err)
        if (!res.headersSent) res.statusCode = 500
        res.end('Internal server error')
      })
  }

  // Use HTTPS if certs are present, otherwise fall back to HTTP
  const httpServer = useHttps
    ? createHttpsServer(sslOptions!, requestHandler)
    : createHttpServer(requestHandler)

  if (useHttps) {
    console.log('[Server] HTTPS enabled — certs loaded from ./certs/')
    if (!tailscaleContext()) console.log('[Server] no Tailscale certificate (certs/tailscale/): the tailnet name gets the default one')
  } else {
    console.log('[Server] HTTP only — no certs found in ./certs/ (place cert + key .pem files there to enable HTTPS)')
  }

  // Initialize Socket.io on the server
  const io = initSocketServer(httpServer)
  console.log('[Server] Socket.io server initialized')

  // MBM-272: R710 remote agents dial out and connect on this same Socket.io
  // instance (no separate port/server needed).
  r710AgentHub.attach(io)

  // MBM-275: workstation agents (scale + printer relay) — a separate
  // pairing from R710's, same shared Socket.io instance.
  workstationAgentHub.attach(io)

  // Keeps every business's WiFi token pool topped up automatically —
  // previously existed as dead code with no scheduler ever calling it.
  startAutoGenerateScheduler()

  // MBM-288: nightly recalculation of business targets.
  startBusinessTargetRecalculationScheduler()

  // Combo Payment Request 30-day auto-expiry sweep + advance warnings.
  startComboRequestExpiryScheduler()

  // MBM-405: customer item requests expire after 3 months without a new customer or an order.
  startCustomerRequestExpiryScheduler()

  // Outstanding receipt-reconciliation daily reminders.
  startReceiptReminderScheduler()

  // MBM-304: overdue/expiring vehicle & driver license reminders.
  startVehicleLicenseReminderScheduler()

  // MBM-332: Farm Control camera alerts → bell + Farm Camera Alerts chat.
  startFarmAlertsScheduler()
  startFarmMotionScheduler() // MBM-339: camera alerts (movement / sound)

  // MBM-312: overdue inter-business/expense-account loan repayments.
  startOverdueLoanScheduler()

  // MBM-319: flagged reminder until recorded restaurant expenses are requested.
  startRestaurantExpenseReminderScheduler()

  // Print-worker health check, WiFi token sanitization, R710/ESP32 client
  // sync — relocated from the removed legacy sync engine (all opt-in, off
  // by default; see src/lib/background-jobs.ts).
  startBackgroundJobs()

  // Start listening — first asking the "being updated" stand-in (MBM-379,
  // deploy/server/maintenance-page.js), if one holds the port, to let go
  releaseMaintenancePage().then(() => httpServer.listen(port, () => {
    const protocol = useHttps ? 'https' : 'http'
    console.log(`> Ready on ${protocol}://${hostname}:${port}`)
    console.log(`> Socket.io ready for connections`)
  }))

  // Graceful shutdown
  const gracefulShutdown = () => {
    console.log('\n[Server] Shutting down gracefully...')
    io.close(() => {
      console.log('[Server] Socket.io server closed')
      httpServer.close(() => {
        console.log('[Server] HTTP server closed')
        process.exit(0)
      })
    })
  }

  process.on('SIGTERM', gracefulShutdown)
  process.on('SIGINT', gracefulShutdown)
})
