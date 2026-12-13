/**
 * Electron Main Process
 *
 * Automatically opens POS on primary monitor and customer display on secondary monitor
 * in fullscreen kiosk mode.
 *
 * Multi-server support: this kiosk can be registered against several
 * different app servers (different companies, or a test server alongside a
 * real one) and switch between them — see server-registry.js /
 * connection-test.js / renderer/server-picker.html. Each server gets its
 * own non-persistent session partition, so logging into one never shares
 * cookies/localStorage with another; switching tears down and recreates
 * both windows on the new server's partition rather than trying to swap it
 * on a live window, which would risk leaking session state between them.
 */

const { app, BrowserWindow, screen, ipcMain, Menu, session: electronSession, shell } = require('electron')
const path = require('path')
const fs = require('fs') // MBM-387: backup downloads
const scaleService = require('./scale-service')
const registry = require('./server-registry')
const { testConnection } = require('./connection-test')
const updater = require('./updater') // MBM-352

// ─── EPIPE protection ───────────────────────────────────────────────────────
// Wrap console output in try-catch so a USB unplug (which closes stdout/stderr)
// does not crash the main process with an EPIPE error.
;['log', 'error', 'warn'].forEach((level) => {
  const orig = console[level].bind(console)
  console[level] = (...args) => {
    try { orig(...args) } catch (_) {}
  }
})
// ─────────────────────────────────────────────────────────────────────────────

// ─── Single-instance lock ────────────────────────────────────────────────────
// Prevents two Electron processes running at the same time (which would cause
// "Access denied" on the COM port because the first instance still holds it).
if (!app.requestSingleInstanceLock()) {
  // app.exit() is synchronous — execution stops here.
  // app.quit() is async and would let the code continue, creating windows before exiting.
  console.log('[App] Another instance is already running — exiting immediately.')
  app.exit(0)
}
// If a second launch is attempted, bring the existing window to the foreground.
app.on('second-instance', (_event, argv) => {
  // MBM-385: a mbm-pos:// link clicked while the app is running
  const link = posLinkFrom(argv)
  if (link) { openPosLink(link); return }
  const w = mainWindow || pickerWindow
  if (w) {
    if (w.isMinimized()) w.restore()
    w.focus()
  }
})

// ─── MBM-385: mbm-pos://add-server?url=<server>&code=<enrolment code> ───────
// A web page's "Open in the POS app" button. Opens the server list with the
// Add (or Edit, if that server is listed already) form filled in; the person
// still enters the PIN and the admin sign-in and tests the connection, as
// when typing it — the link only saves the typing.
function posLinkFrom(argv) {
  const arg = (argv || []).find((a) => typeof a === 'string' && a.toLowerCase().startsWith('mbm-pos://'))
  if (!arg) return null
  try {
    const u = new URL(arg)
    if (u.hostname !== 'add-server') return null
    const server = new URL(u.searchParams.get('url') || '')
    if (server.protocol !== 'https:' && server.protocol !== 'http:') return null
    const code = (u.searchParams.get('code') || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40)
    return { url: server.origin, code }
  } catch (_) {
    return null
  }
}
function openPosLink(link) {
  console.log(`[App] POS link: add server ${link.url}${link.code ? ' (with an enrolment code)' : ''}`)
  if (pickerWindow && !pickerWindow.isDestroyed()) {
    pickerWindow.webContents.send('picker:addServer', link)
    if (pickerWindow.isMinimized()) pickerWindow.restore()
    pickerWindow.focus()
    return
  }
  pendingOpenContext = { addServer: link }
  showPicker()
}
// ─────────────────────────────────────────────────────────────────────────────

// Suppress GPU hardware acceleration errors (common on headless/remote desktop environments)
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-software-rasterizer')

let mainWindow = null
let customerWindow = null
let pickerWindow = null
let activeServerId = null
let pendingOpenContext = null // { failure: {...} } | null — read once by the picker on open

// ─── Server session / cert trust ────────────────────────────────────────────

// Non-persistent (no "persist:" prefix) — deliberately. The previous
// single-server build cleared cookies on every window close anyway (see
// the close handler below), so there was never any cross-restart login
// persistence to begin with; an in-memory partition keeps that exact
// behavior while adding real isolation BETWEEN servers within one running
// session, without leaving a per-server cookie DB sitting on disk for a
// server that's no longer registered.
function partitionNameFor(serverId) {
  return `server-${serverId}`
}

// Certificate trust is pinned per server, not blanket-trusted by hostname —
// see connection-test.js's identical reasoning. A server's fingerprint is
// only ever recorded here after an admin explicitly confirmed it during
// the add-server test; a mismatch (cert rotated unexpectedly, or a genuine
// spoofing attempt) fails closed rather than silently trusting whatever's
// on the wire now.
function applyCertificateTrust(session, serverEntry) {
  session.setCertificateVerifyProc((request, callback) => {
    if (request.errorCode === 0) {
      callback(0)
      return
    }
    const fingerprint = request.certificate?.fingerprint
    if (serverEntry.certFingerprint && fingerprint === serverEntry.certFingerprint) {
      callback(0)
    } else {
      callback(-2)
    }
  })
}

// ─── MBM-384: device enrolment ──────────────────────────────────────────────
// Once a server has several organizations, a till enrols into one with a
// one-time code from that server's /system page and gets a device key. The
// key is sent as X-MBM-Device on every request to that server (pages, API,
// customer display, live updates), so the sign-in page, card sign-in and the
// customer display know the organization before anyone signs in.

// Only requests to the server's own address carry the key (never a third party)
function applyDeviceKey(session, serverEntry) {
  const key = registry.getDeviceKey(serverEntry.id)
  if (!key) {
    session.webRequest.onBeforeSendHeaders(null)
    return
  }
  const host = new URL(serverEntry.url).host
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    let sameServer = false
    try { sameServer = new URL(details.url).host === host } catch { /* not a URL */ }
    if (sameServer) details.requestHeaders['X-MBM-Device'] = key
    callback({ requestHeaders: details.requestHeaders })
  })
}

// MBM-387: /system's backup files (one or "Download all") go straight to the
// Downloads folder, each under its own name, instead of a Save dialog per
// file. Every other download keeps Electron's usual Save dialog.
const backupDownloadSessions = new WeakSet()
function saveBackupsWithoutAsking(session) {
  if (backupDownloadSessions.has(session)) return
  backupDownloadSessions.add(session)
  session.on('will-download', (_event, item) => {
    let isBackup = false
    try { isBackup = new URL(item.getURL()).pathname === '/api/system/backup' } catch { /* not a URL */ }
    if (!isBackup) return
    const name = path.basename(item.getFilename() || 'backup.json.gz')
    const dir = app.getPath('downloads')
    let target = path.join(dir, name)
    for (let n = 1; fs.existsSync(target); n++) target = path.join(dir, name.replace(/(\.json\.gz|\.[^.]+)?$/, ` (${n})$1`))
    item.setSavePath(target)
  })
}

// Exchanges the code for a key, through that server's own session (so its
// pinned certificate applies). Returns { key, organization: { name } }.
async function enrolTill({ url, certFingerprint, code, name }) {
  const session = electronSession.fromPartition(partitionNameFor(registry.deriveServerId(url)), { cache: true })
  applyCertificateTrust(session, { certFingerprint })
  let res
  try {
    res = await session.fetch(`${url}/api/devices/enrol`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name }),
      cache: 'no-store',
    })
  } catch (err) {
    throw new Error(`Could not reach the server to enrol: ${err.message}`)
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.key) throw new Error(body.error || `Enrolment failed (${res.status})`)
  return body
}

// ─── Window lifecycle ────────────────────────────────────────────────────────

function destroyActiveWindows() {
  if (customerWindow) {
    customerWindow.removeAllListeners('close')
    customerWindow.destroy()
    customerWindow = null
  }
  if (mainWindow) {
    mainWindow.removeAllListeners('close')
    // MBM-397: also 'closed' — Electron fires it again after the next server's
    // windows exist, and its handler then hid the NEW customer display and
    // dropped the reference to the NEW main window.
    mainWindow.removeAllListeners('closed')
    mainWindow.destroy()
    mainWindow = null
  }
}

// MBM-399: switching servers signs the user out of the one being left, so
// switching back never resumes someone else's session. The sign-out runs in
// the page (NextAuth's own, so the server marks the session ended); the
// cookies are cleared either way, like closing the app does.
async function signOutOfCurrentServer() {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  const s = win.webContents.session
  const signOut = win.webContents.executeJavaScript(`
    fetch('/api/auth/csrf').then(r => r.json()).then(d => fetch('/api/auth/signout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrfToken: d.csrfToken, json: 'true' }),
    })).then(() => true, () => false)
  `).catch(() => false)
  const ok = await Promise.race([signOut, new Promise((r) => setTimeout(() => r(false), 3000))])
  await s.clearStorageData({ storages: ['cookies'] }).catch(() => {})
  console.log(`[App] Signed out before switching server (${ok ? 'server notified' : 'cookies cleared'})`)
}

async function openServer(serverEntry) {
  if (!serverEntry) {
    showPicker()
    return
  }

  console.log(`[App] Opening server: ${serverEntry.label} (${serverEntry.url})`)

  if (pickerWindow) {
    pickerWindow.close()
  }

  // Switching away from whichever server (if any) was previously active —
  // release the COM port first, same as the quit path, since the physical
  // scale isn't meaningfully "for" any particular server and shouldn't stay
  // attached to a session that's about to be torn down.
  if (activeServerId) {
    await scaleService.disconnectAsync().catch(() => {})
  }
  await signOutOfCurrentServer() // MBM-399
  destroyActiveWindows()

  const partition = partitionNameFor(serverEntry.id)
  const serverSession = electronSession.fromPartition(partition, { cache: true })
  applyCertificateTrust(serverSession, serverEntry)
  applyDeviceKey(serverSession, serverEntry) // MBM-384
  saveBackupsWithoutAsking(serverSession) // MBM-387

  activeServerId = serverEntry.id
  registry.setLastUsed(serverEntry.id)

  const displays = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay()
  const secondary = displays.find((d) => d.id !== primary.id)

  mainWindow = new BrowserWindow({
    x: primary.bounds.x,
    y: primary.bounds.y,
    width: primary.bounds.width,
    height: primary.bounds.height,
    title: `Multi-Business Management Platform v${app.getVersion()}${serverEntry.organizationName ? ` — ${serverEntry.organizationName}` : ''}`,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      partition,
    },
    autoHideMenuBar: true,
    fullscreen: false,
    // Always fully expanded, with no way for the operator to resize it —
    // resizable:false removes the drag-to-resize border. Deliberately NOT
    // setting maximizable:false here: on Windows that flag appears to strip
    // the native window style .maximize() itself relies on (WS_MAXIMIZEBOX),
    // so a maximizable:false window can be *sized* to fill the screen but
    // never actually enters the true "maximized" (IsZoomed) OS state —
    // breaking both taskbar auto-hide (below) and, worse, restoring small
    // and un-maximizable after a minimize/restore cycle, since Windows had
    // no real "maximized" placement to restore back to. The maximize/
    // restore-down title bar button stays enabled, but the 'unmaximize'
    // listener below immediately forces it back, so it's a no-op in practice.
    resizable: false,
    // No minimize either — minimizing then restoring proved unreliable even
    // after several attempts to force it back to maximized (setImmediate,
    // then setBounds+delayed maximize), so minimize is removed at the
    // source instead of chasing another restore-path edge case. The
    // trade-off (closing this window is now the only way to reach another
    // app on top of it) was an explicit call, not an oversight — the
    // operator can always relaunch. Close still works normally.
    minimizable: false,
  })

  // window.open() in this app comes in three completely different shapes
  // that need completely different handling:
  //
  //  1. window.open('', '_blank', ...) — the print-preview pattern used all
  //     over the app (invoices, payroll slips, bulk print, job cards,
  //     receipts...): opens a BLANK window and writes HTML straight into
  //     the returned reference. url here is 'about:blank'. This MUST stay
  //     a real, in-app BrowserWindow or that code gets a null/useless
  //     reference and breaks.
  //  2. window.open('/customer-display?...', 'CustomerDisplay', ...) — the
  //     manual "🖥️ Display" button (POS pages, every business type's
  //     manage/customer-display preview). MUST also stay in-app: this is
  //     the same secondary-monitor kiosk window openServer() already
  //     creates natively on startup when it detects a real second
  //     monitor (see restaurant/pos/page.tsx's comment on why POS no
  //     longer auto-opens one itself) — externalizing this instead
  //     produced a real duplicate-window regression, a second browser
  //     window showing the same customer display on top of the actual
  //     kiosk window.
  //  3. <a target="_blank" href="..."> pointing at a real URL — "View" on a
  //     chat/license PDF or image attachment. Routes through
  //     shell.openExternal — the system's default browser — rather than
  //     staying in-app: Electron's own built-in PDF viewer needs the right
  //     session partition AND webPreferences.plugins:true to render inline,
  //     and even with both it proved unreliable; the external browser is
  //     already proven to render these correctly, and it's also what the
  //     user wants for a PDF regardless (opened in a real external reader).
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { nodeIntegration: false, contextIsolation: true, partition } } }
    }
    try {
      if (new URL(url).pathname === '/customer-display') {
        return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { nodeIntegration: false, contextIsolation: true, partition } } }
      }
    } catch {
      // Malformed/relative url — fall through to the external-browser path below.
    }
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // Windows only auto-hides the taskbar for a window it considers truly
  // "maximized" (win32 IsZoomed) — a window merely *sized* to the display's
  // full bounds (above) doesn't count, even though it visually fills the
  // screen, so an auto-hide taskbar stays stuck on-screen over it. Explicitly
  // maximizing also has the taskbar's own on/off state size the window
  // correctly (full bounds when auto-hide is on, workArea when it's off)
  // without this app needing to track that setting itself.
  mainWindow.maximize()

  // Electron's Chromium renders noticeably larger than a regular browser on
  // the same display for the exact same page -- Windows applies its own
  // compatibility upscaling on top of Chromium's own rendering here, the
  // same way it does for any app that isn't fully per-monitor-DPI-aware.
  // 1/scaleFactor cancels that back out automatically on whatever this
  // machine's display scaling happens to be (e.g. 1/1.25 = 0.8 at 125%
  // Windows scaling) -- no per-machine manual Ctrl+/Ctrl- tuning needed on
  // a fresh kiosk install. Only falls back to that manual tuning (via the
  // persisted override below) for a display this heuristic doesn't get
  // exactly right.
  const scaleFactor = screen.getPrimaryDisplay().scaleFactor || 1
  const autoZoomFactor = 1 / scaleFactor

  // Applied on 'did-finish-load' rather than right here -- webContents is
  // still on about:blank at this point (loadFile/loadURL below haven't run
  // yet), and a zoomFactor set before the first real navigation doesn't
  // survive it: Chromium's per-origin zoom controller resets once the actual
  // page (loading.html, then the real server URL) navigates in, silently
  // discarding this. Re-applying after every finished load (there are two --
  // the local loading.html spinner, then the real app) means both the
  // spinner and the app itself end up correctly sized, and it's re-read from
  // the registry each time so a mid-session Ctrl+/Ctrl- change also survives
  // a later reload.
  // `win`, not the global: on a server switch the global already points at
  // the next window (or null) while this one's last events still arrive
  // (Electron 45 crashed here: "Cannot read properties of null").
  const win = mainWindow
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return
    win.webContents.zoomFactor = registry.getZoomFactor() ?? autoZoomFactor
  })

  // Safety net: if anything ever un-maximizes the window (the title bar's
  // own restore-down button, a stray OS shortcut, Windows restoring window
  // state on display-topology changes), snap straight back — the window
  // must never be seen in a restored/resized state. The 'restore' listener
  // is now mostly a leftover from before minimize was disabled above (a
  // minimize → taskbar-click restore used to land here too, unreliably) —
  // kept as harmless defense-in-depth in case some other path still fires it.
  //
  // setBounds first, then maximize(): a bare .maximize() call proved
  // unreliable coming out of a minimize/restore cycle — it seemed to race
  // Windows' own restore animation and silently no-op if it landed before
  // that settled, even deferred with setImmediate. setBounds is a
  // deterministic, synchronous pixel-level operation with nothing to race,
  // so it always lands; maximize() on top of that is just to re-set the OS
  // "IsZoomed" flag the auto-hide taskbar behavior (above) depends on.
  const forceMaximize = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const bounds = screen.getPrimaryDisplay().bounds
    mainWindow.setBounds(bounds)
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.maximize()
    }, 100)
  }
  mainWindow.on('unmaximize', forceMaximize)
  mainWindow.on('restore', forceMaximize)

  // MBM-384: an enrolled till always shows its organization in the title bar
  if (serverEntry.organizationName) {
    mainWindow.on('page-title-updated', (event, title) => {
      event.preventDefault()
      mainWindow.setTitle(`${title} — ${serverEntry.organizationName}`)
    })
  }

  let loadFailed = false
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // Only the top-level page navigation counts — a failed sub-resource
    // (an image, a font, an analytics script) must never bounce the
    // operator out to the server picker over something that wouldn't have
    // stopped the app from working.
    if (!isMainFrame) return
    // -3 is ERR_ABORTED, which fires harmlessly on a deliberate navigation
    // (e.g. a client-side redirect) — not a real failure.
    if (errorCode === -3) return
    if (loadFailed) return
    loadFailed = true
    console.error(`[App] Failed to load ${validatedURL}: ${errorDescription} (${errorCode})`)
    handleServerLoadFailure(serverEntry, `${errorDescription} (${errorCode})`)
  })

  // Ctrl+=/Ctrl+-/Ctrl+0 zoom, and F12/Ctrl+Shift+I for DevTools — restores
  // standard browser shortcuts that Menu.setApplicationMenu's custom template
  // (below) silently drops: they're normally wired to Electron's default View
  // menu, which this app replaces entirely with its own "Server" menu — with
  // no menu bar visible in kiosk mode, there'd otherwise be no way to open
  // DevTools on an installed build at all short of a --remote-debugging-port
  // relaunch. Deliberately scoped to mainWindow's own webContents only, not
  // applied via the application menu/a global accelerator — the
  // customer-facing display must never be zoomable or inspectable by
  // whoever's standing in front of it, and a menu-role accelerator would
  // apply to whatever window happens to be focused, not just this one.
  win.webContents.on('before-input-event', (_event, input) => {
    if (win.isDestroyed()) return
    if (input.type !== 'keyDown') return
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      win.webContents.toggleDevTools()
      return
    }
    if (!input.control) return
    // Persisted (registry.setZoomFactor) on every change -- once an operator
    // dials this in to match their browser on this specific display, it
    // should stick, not silently revert to the default on the next launch.
    if (input.key === '=' || input.key === '+') {
      win.webContents.zoomFactor = Math.min(2.0, win.webContents.zoomFactor + 0.1)
      registry.setZoomFactor(win.webContents.zoomFactor)
    } else if (input.key === '-') {
      win.webContents.zoomFactor = Math.max(0.5, win.webContents.zoomFactor - 0.1)
      registry.setZoomFactor(win.webContents.zoomFactor)
    } else if (input.key === '0') {
      // Resets to this display's auto-computed default (1/scaleFactor), not
      // Chromium's usual "1.0 = no zoom" -- 1.0 is the too-large size this
      // whole feature exists to correct, so it would be a confusing reset
      // target here. Clears the persisted override too, so this goes back
      // to tracking the auto-computed value rather than pinning whatever
      // the reset happened to land on.
      win.webContents.zoomFactor = autoZoomFactor
      registry.setZoomFactor(null)
    }
  })

  // Pipe the renderer's own console output into the main process's log —
  // independent of whether DevTools/F12 actually works on a given machine
  // (confirmed unreliable on at least one install), this always captures
  // whatever the page itself logs, including the real error behind Next.js's
  // generic "Application error" screen, straight into this app's existing
  // log files with zero extra setup needed on the machine reproducing it.
  // Electron 35+ (MBM-331 upgrade): the details are on the event; `level` is
  // 'info' | 'warning' | 'error' | 'debug'.
  mainWindow.webContents.on('console-message', (event) => {
    const levelName = { warning: 'WARN', error: 'ERROR' }[event.level] || 'LOG'
    console.log(`[Renderer:${levelName}] ${event.message} (${event.sourceId}:${event.lineNumber})`)
  })

  // Show a local "Connecting…" spinner immediately — the loadURL() below can
  // take a while, or time out entirely, against a slow or unreachable
  // server, and without this the window just sits on its blank default
  // background the whole time, which reads as "the app has hung" rather
  // than "still connecting" (see handleServerLoadFailure below for what
  // happens once it actually does time out). Chromium keeps this page
  // visible until the real one is ready to replace it, so there's no flash
  // back to blank in between. .catch() swallows the (essentially
  // impossible) case of this bundled local file itself failing to load —
  // either way, move on to the real target.
  mainWindow
    .loadFile(path.join(__dirname, 'renderer', 'loading.html'), { query: { label: serverEntry.label } })
    .catch(() => {})
    .then(() => {
      if (!win.isDestroyed()) win.loadURL(`${serverEntry.url}/`)
    })

  mainWindow.on('close', (event) => {
    if (app.isQuitting) return
    event.preventDefault()
    app.isQuitting = true
    console.log('[App] Main window closing — releasing COM port…')
    scaleService.disconnectAsync().then(() => {
      const s = mainWindow?.webContents?.session
      const clear = s ? s.clearStorageData({ storages: ['cookies'] }).catch(() => {}) : Promise.resolve()
      clear.finally(() => {
        mainWindow?.destroy()
      })
    })
  })

  mainWindow.on('closed', () => {
    if (mainWindow !== win) return // MBM-397: a replaced window — leave the new ones alone
    mainWindow = null
    if (customerWindow) {
      customerWindow.close()
      customerWindow = null
    }
  })

  if (secondary) {
    createCustomerWindow(serverEntry, secondary, partition)
  } else {
    console.log('⚠️  No secondary display detected - customer display will not open')
  }

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools()
  }

  scaleService.init(mainWindow)
}

function createCustomerWindow(serverEntry, secondary, partition) {
  customerWindow = new BrowserWindow({
    x: secondary.bounds.x,
    y: secondary.bounds.y,
    width: secondary.bounds.width,
    height: secondary.bounds.height,
    title: 'Customer Display',
    frame: false,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      partition, // same partition as mainWindow — required for BroadcastChannel/shared storage
    },
  })

  customerWindow.setBounds({ x: secondary.bounds.x, y: secondary.bounds.y, width: secondary.bounds.width, height: secondary.bounds.height })
  customerWindow.setKiosk(true)
  customerWindow.setAlwaysOnTop(true, 'screen-saver')
  customerWindow.setVisibleOnAllWorkspaces(true)
  customerWindow.focus()

  customerWindow.on('focus', () => {
    if (customerWindow && !customerWindow.isDestroyed()) {
      customerWindow.setKiosk(true)
      customerWindow.setFullScreen(true)
      customerWindow.focus()
    }
  })
  customerWindow.on('leave-full-screen', () => {
    if (customerWindow && !customerWindow.isDestroyed()) {
      customerWindow.setKiosk(true)
      customerWindow.setFullScreen(true)
    }
  })

  const terminalId = process.env.TERMINAL_ID || `terminal-${Date.now()}`
  const displayUrl = `${serverEntry.url}/customer-display?terminalId=${terminalId}`
  customerWindow.loadURL(displayUrl)

  // MBM-399: the customer screen never opens windows of its own (a page that
  // isn't the display would otherwise put a popup over the operator's screen)
  const cw = customerWindow
  cw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // ...and never shows anything but the display: when the server sends it
  // elsewhere (e.g. "not licensed" before anyone signed in, when the till's
  // enrolment is for another organization), a plain local Welcome screen
  // shows instead, and the display is tried again once someone is signed in
  // on the main window (checked every 5 s).
  const welcome = () => cw.loadFile(path.join(__dirname, 'renderer', 'customer-welcome.html')).catch(() => {})
  const pathOf = (url) => { try { const u = new URL(url); return u.protocol === 'file:' ? null : u.pathname } catch { return null } }
  const leaveDisplay = (event, url) => {
    const p = pathOf(url)
    if (p === null || p === '/customer-display') return
    event.preventDefault()
    welcome()
  }
  cw.webContents.on('will-redirect', leaveDisplay)
  cw.webContents.on('will-navigate', leaveDisplay)
  const watch = setInterval(() => {
    if (cw.isDestroyed()) return clearInterval(watch)
    if (cw.webContents.isLoading()) return
    const here = pathOf(cw.webContents.getURL())
    if (here === '/customer-display') return
    if (here !== null) return welcome() // a page the app moved to by itself
    const mainPath = mainWindow && !mainWindow.isDestroyed() ? pathOf(mainWindow.webContents.getURL()) : null
    const signedIn = mainPath !== null && mainPath !== '/' && !mainPath.startsWith('/auth')
    if (signedIn) cw.loadURL(displayUrl).catch(() => {})
  }, 5000)
  cw.on('closed', () => clearInterval(watch))

  customerWindow.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      customerWindow?.setKiosk(true)
      customerWindow?.setFullScreen(true)
      customerWindow?.setMenuBarVisibility(false)
    }, 500)
  })
  customerWindow.once('ready-to-show', () => {
    setTimeout(() => {
      customerWindow?.setKiosk(true)
      customerWindow?.setFullScreen(true)
    }, 1000)
  })
  customerWindow.once('show', () => {
    setTimeout(() => {
      customerWindow?.setKiosk(true)
      customerWindow?.setFullScreen(true)
      customerWindow?.focus()
    }, 1500)
  })

  if (process.env.NODE_ENV === 'development') {
    customerWindow.webContents.openDevTools()
  }

  customerWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault()
      customerWindow.hide()
    }
  })
}

// Auto-load-last-used can strand the operator on a blank/failed screen if
// that server is unreachable — this is the escape hatch: fall back to the
// picker automatically, with the specific failure and (if set) this
// server's support contact shown right there, rather than a dead window
// with no way forward.
function handleServerLoadFailure(serverEntry, message) {
  activeServerId = null
  pendingOpenContext = {
    failure: {
      id: serverEntry.id,
      label: serverEntry.label,
      host: serverEntry.url || serverEntry.host, // MBM-387: the address it really uses (a DNS name), not an old IP
      message,
      supportContact: serverEntry.supportContact || null,
    },
  }
  destroyActiveWindows()
  showPicker()
}

function showPicker() {
  if (pickerWindow) {
    pickerWindow.focus()
    return
  }
  // Clamp to the actual available work area — a flat 900x720 could exceed a
  // smaller/scaled display's usable height, and with the window itself
  // non-resizable there'd be no way to reach content (e.g. the Add Server
  // form's Save button) past the bottom edge. The page itself scrolls fine
  // once it fits on-screen at all.
  const pickerWorkArea = screen.getPrimaryDisplay().workAreaSize
  const pickerWidth = Math.min(900, pickerWorkArea.width)
  const pickerHeight = Math.min(720, pickerWorkArea.height)
  pickerWindow = new BrowserWindow({
    width: pickerWidth,
    height: pickerHeight,
    useContentSize: true,
    title: `Select Server — v${app.getVersion()}`,
    autoHideMenuBar: true,
    // Not minimizable — this window has no taskbar-recovery story on a kiosk
    // machine (taskbar is typically hidden), so a minimized picker becomes
    // permanently unreachable with no way back except killing the app. The
    // operator's only two ways out are meant to be: pick a server, or close it.
    minimizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'renderer', 'server-picker-preload.js'),
    },
  })
  pickerWindow.loadFile(path.join(__dirname, 'renderer', 'server-picker.html'))
  pickerWindow.on('closed', () => {
    pickerWindow = null
    // Only quit if this was the initial "nothing active yet" picker and the
    // operator closed it without ever picking a server — if a server is
    // already active (this was opened via "Switch Server" mid-session),
    // closing the picker is just a cancel, not an app-level decision.
    if (!activeServerId && !mainWindow) {
      app.quit()
    }
  })
}

// ─── IPC Handlers — servers ──────────────────────────────────────────────────

ipcMain.handle('servers:list', () => registry.list())
ipcMain.handle('servers:hasPin', () => registry.hasPin())
ipcMain.handle('servers:setPin', (_e, pin) => {
  registry.setPin(pin)
  return true
})
ipcMain.handle('servers:verifyPin', (_e, pin) => registry.verifyPin(pin))

ipcMain.handle('servers:testConnection', (_e, params) => testConnection(params))

// MBM-384: the optional enrolment on the add / edit form. Runs before the
// entry is saved, so a refused code leaves everything as it was. The key never
// reaches the picker window.
async function enrolIfAsked(params) {
  const code = String(params.enrolCode || '').trim()
  if (!code) return null
  const name = String(params.deviceName || '').trim() || params.label || require('os').hostname()
  const r = await enrolTill({ url: params.url, certFingerprint: params.certFingerprint, code, name })
  return { key: r.key, organizationName: r.organization?.name, deviceName: name }
}

ipcMain.handle('servers:add', async (_e, params) => {
  // Re-verified here, not just trusted from the renderer's own PIN gate —
  // the main process is the actual security boundary, the renderer UI is
  // just where the prompt happens to live.
  if (!registry.verifyPin(params.pin)) {
    return { ok: false, message: 'Incorrect PIN.' }
  }
  const duplicate = registry.findDuplicateHost(params.host)
  if (duplicate) {
    return { ok: false, message: `"${duplicate.label}" is already registered at this address.` }
  }
  let enrolment = null
  try { enrolment = await enrolIfAsked(params) } catch (err) { return { ok: false, message: err.message } }
  let entry = registry.add({
    label: params.label,
    host: params.host,
    url: params.url,
    supportContact: params.supportContact,
    certFingerprint: params.certFingerprint,
  })
  if (enrolment) entry = registry.setEnrolment(entry.id, enrolment)
  return { ok: true, entry }
})

ipcMain.handle('servers:remove', (_e, { id, pin }) => {
  if (!registry.verifyPin(pin)) {
    return { ok: false, message: 'Incorrect PIN.' }
  }
  if (id === activeServerId) {
    activeServerId = null
  }
  registry.remove(id)
  return { ok: true }
})

ipcMain.handle('servers:update', async (_e, params) => {
  if (!registry.verifyPin(params.pin)) {
    return { ok: false, message: 'Incorrect PIN.' }
  }
  const duplicate = registry.findDuplicateHost(params.host, params.id)
  if (duplicate) {
    return { ok: false, message: `"${duplicate.label}" is already registered at this address.` }
  }
  let enrolment = null
  try { enrolment = await enrolIfAsked(params) } catch (err) { return { ok: false, message: err.message } }
  let entry = registry.update(params.id, {
    label: params.label,
    host: params.host,
    url: params.url,
    supportContact: params.supportContact,
    certFingerprint: params.certFingerprint,
  })
  if (!entry) return { ok: false, message: 'Server not found.' }
  if (enrolment) entry = registry.setEnrolment(entry.id, enrolment)
  else if (params.forgetEnrolment) { registry.clearEnrolment(entry.id); entry = registry.get(entry.id) }
  // The id may have changed (URL edits re-derive it) — keep the "currently
  // connected" marker pointed at the same real server rather than orphaning
  // it under an id that no longer exists in the registry.
  if (params.id === activeServerId) {
    activeServerId = entry.id
  }
  return { ok: true, entry }
})

ipcMain.handle('servers:switchTo', async (_e, id) => {
  const entry = registry.get(id)
  if (!entry) return { ok: false }
  await openServer(entry)
  return { ok: true }
})

// Lets the renderer show "Connected to: <label>" on the landing/sign-in
// screens — returns the same registry entry openServer() was called with,
// not just the id, so the label/host are available without a second lookup.
ipcMain.handle('servers:getActive', () => (activeServerId ? registry.get(activeServerId) : null))

// Lets the renderer show which build of this kiosk shell is installed —
// same "surface it before login, don't make someone dig for it" idea as the
// server indicator above, so an operator can tell at a glance whether this
// machine is behind the server's expected version (see
// /api/public/electron/latest-version, which reads electron/package.json
// the same way the r710-agent update check reads its own).
ipcMain.handle('app:getVersion', () => app.getVersion())

// MBM-352 — the Update required screen. "Update now" installs the server's
// POS app (which carries the R710 agent); see updater.js.
ipcMain.handle('update:install', (event) => {
  const entry = activeServerId ? registry.get(activeServerId) : null
  const serverSession = entry ? electronSession.fromPartition(partitionNameFor(entry.id), { cache: true }) : null
  const progress = (p) => { try { event.sender.send('update:progress', p) } catch (_) {} }
  return updater.installUpdate(entry, serverSession, progress)
})
// The agent bundled with this POS app, and (re)starting it when it's missing
// or a different version is running.
ipcMain.handle('agent:bundledVersion', () => updater.bundledAgentVersion())
ipcMain.handle('agent:ensure', () => updater.ensureAgent())
// "Continue for now (admin PIN)" on the Update required screen.
ipcMain.handle('pin:verify', (_e, pin) => registry.hasPin() && registry.verifyPin(String(pin || '')))

ipcMain.handle('servers:getOpenContext', () => {
  const ctx = pendingOpenContext
  pendingOpenContext = null
  return ctx
})

// Lets the main app's own window (not just the picker) ask to reopen the
// picker — used by the "Switch Server" link on the sign-in page, since
// otherwise the only way back to the picker is the hidden app menu /
// Ctrl+Shift+S accelerator.
ipcMain.handle('servers:showPicker', () => {
  showPicker()
  return true
})

// ─── IPC Handlers — device-level default business ──────────────────────────
// A kiosk-wide "always open on this business, regardless of who logs in"
// setting — deliberately separate from the app's own per-user/per-login
// business selection (localStorage-based, see business-permissions-context.tsx).
// Stored per-server in server-registry.js, since a default business only
// means anything in the context of whichever server it refers to. PIN-gated
// with the same admin PIN used for add/remove server — switching *to* an
// already-registered server stays unrestricted (see servers:switchTo above),
// but changing what this device defaults into is deliberately not.

// ─── IPC Handlers — device-level theme preference ──────────────────────────
// Backs up the web app's light/dark choice outside the per-server session
// partition, which is deliberately non-persistent (see partitionNameFor) —
// without this, the theme stored in that session's localStorage would be
// wiped on every app restart right along with the login it's non-persistent
// for. Unrestricted, unlike add/remove server or the default-business
// setting — a display preference isn't something that needs PIN protection.
ipcMain.handle('theme:get', () => registry.getTheme())
ipcMain.handle('theme:set', (_e, theme) => {
  registry.setTheme(theme)
  return true
})

// ─── IPC Handlers — device-level page-size preference (survives restarts) ──
// Same non-persistent-session problem as theme above. Namespaced by userId
// since a kiosk can be shared by multiple signed-in users.
ipcMain.handle('pageSize:get', (_e, userId) => registry.getPageSize(userId))
ipcMain.handle('pageSize:set', (_e, { userId, size }) => {
  registry.setPageSize(userId, size)
  return true
})

ipcMain.handle('business:getDefault', () => {
  if (!activeServerId) return null
  const entry = registry.get(activeServerId)
  if (!entry || !entry.defaultBusinessId) return null
  return { id: entry.defaultBusinessId, label: entry.defaultBusinessLabel }
})

ipcMain.handle('business:setDefault', (_e, { pin, businessId, businessLabel }) => {
  if (!registry.verifyPin(pin)) {
    return { ok: false, message: 'Incorrect PIN.' }
  }
  if (!activeServerId) {
    return { ok: false, message: 'No server connected.' }
  }
  registry.setDefaultBusiness(activeServerId, businessId, businessLabel)
  return { ok: true }
})

// Same admin PIN used everywhere else in this app (add/remove server) —
// exposed generically here (not under the "business:" namespace) since the
// landing page's "Switch Business" UI needs the full has-PIN/set-PIN-if-missing
// dance the server picker already does internally, not just verification.
ipcMain.handle('pin:has', () => registry.hasPin())
ipcMain.handle('pin:set', (_e, pin) => {
  registry.setPin(pin)
  return true
})

// ─── IPC Handlers — displays / scale (unchanged) ────────────────────────────

ipcMain.handle('get-displays', () => screen.getAllDisplays())
ipcMain.handle('scale:list-ports', () => scaleService.listPorts())
ipcMain.handle('scale:get-saved-port', () => scaleService.getSavedPort())
ipcMain.handle('scale:get-saved-baud', () => scaleService.getSavedBaudRate())
ipcMain.handle('scale:connect', (_event, comPort, baudRateOverride) => {
  scaleService.connect(comPort, baudRateOverride)
  return { ok: true }
})
ipcMain.handle('scale:disconnect', () => {
  scaleService.disconnect()
  return { ok: true }
})
ipcMain.handle('scale:tare', () => ({ ok: scaleService.tare() }))
ipcMain.handle('scale:detect-baud', (_event, comPort) => scaleService.detectBaud(comPort))
ipcMain.handle('scale:get-status', () => scaleService.getStatus())

// Each registered server gets its own persistent session partition
// (webPreferences.partition, above), which means its own disk HTTP cache --
// completely separate from a regular browser and from the Next.js .next
// build folder on the server. A server rebuild/redeploy never touches this
// cache, so this window can silently keep serving a stale bundle with no
// visible sign anything is wrong. Shared by the manual "Reload (Clear
// Cache)" menu item and the renderer-triggered auto version check
// (electron:clearCacheAndReload) so there's exactly one implementation.
// The customer display window shares this session (and so this cache) but is
// only ever hidden, never recreated — reload it too, or it keeps running the
// old bundle against the new server after a redeploy (MBM-317).
function clearCacheAndReload() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.session.clearCache()
    .catch((err) => console.error('[App] clearCache failed:', err))
    .finally(() => {
      mainWindow.webContents.reloadIgnoringCache()
      if (customerWindow && !customerWindow.isDestroyed()) {
        customerWindow.webContents.reloadIgnoringCache()
      }
    })
}

ipcMain.handle('app:clearCacheAndReload', () => {
  clearCacheAndReload()
})

// ─── Menu — "Switch Server" needs to survive kiosk mode hiding the menu bar,
// so it's reachable via a keyboard accelerator too, not just a visible menu
// item. ────────────────────────────────────────────────────────────────────

function buildMenu() {
  const template = [
    {
      label: 'Server',
      submenu: [
        {
          label: 'Switch Server…',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => showPicker(),
        },
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    {
      label: 'View',
      submenu: [
        // Using the built-in role (not a manual click handler calling
        // toggleDevTools ourselves) deliberately — it's the same
        // battle-tested accelerator-registration path Electron's own
        // default menu used before this custom menu replaced it, more
        // reliable than re-implementing the shortcut by hand. Kept as a
        // second, independent path alongside the before-input-event
        // handler above (which still covers Ctrl+Shift+I) rather than a
        // replacement for it, since F12 not working turned out to need a
        // second attempt on at least one real machine.
        { role: 'toggleDevTools', label: 'Toggle Developer Tools', accelerator: 'F12' },
        { type: 'separator' },
        // Each registered server gets its own persistent session partition
        // (webPreferences.partition above), which means its own disk HTTP
        // cache -- completely separate from any regular browser and from
        // the Next.js .next build folder. Clearing those never touches this
        // cache, so after a rebuild this window can keep silently serving
        // a stale bundle with no visible sign anything is wrong. A plain
        // reload isn't enough either (it can still be served from cache);
        // this clears the session's cache first, then reloads bypassing it.
        {
          label: 'Reload (Clear Cache)',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => clearCacheAndReload(),
        },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ─── App ready ────────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  console.log(`[App] Multi-Business Management Platform v${app.getVersion()} starting…`)

  // MBM-351: tell the server which workstation this is. The Signed-in Users
  // screen reads "MBM-POS/<version>" and "host/<computer name>" from the
  // User-Agent of every request, so a manager can see (and sign out) the
  // session on e.g. TILL-2 rather than just an IP address.
  try {
    const host = require('os').hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 63)
    app.userAgentFallback = `${app.userAgentFallback} MBM-POS/${app.getVersion()} host/${host}`
  } catch (e) {
    console.warn('[App] Could not add workstation name to User-Agent:', e && e.message)
  }
  buildMenu()

  // MBM-352: starting the POS app starts its bundled R710 agent.
  updater.ensureAgent()

  // MBM-385: web pages' "Open in the POS app" (the installer registers it too)
  try {
    if (process.defaultApp) app.setAsDefaultProtocolClient('mbm-pos', process.execPath, [app.getAppPath()])
    else app.setAsDefaultProtocolClient('mbm-pos')
  } catch (e) {
    console.warn('[App] Could not register mbm-pos:// links:', e && e.message)
  }

  const startLink = posLinkFrom(process.argv)
  const lastUsed = registry.getLastUsed()
  if (startLink) {
    openPosLink(startLink)
  } else if (lastUsed) {
    openServer(lastUsed)
  } else {
    showPicker()
  }

  screen.on('display-added', (event, newDisplay) => {
    console.log('Display added:', newDisplay.id)
  })
  screen.on('display-removed', (event, oldDisplay) => {
    console.log('Display removed:', oldDisplay.id)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const last = registry.getLastUsed()
      if (last) openServer(last)
      else showPicker()
    }
  })
})

// Quit when all windows are closed (except on macOS) — but not on the
// transient zero-window instant that happens mid-switch: openServer() and
// handleServerLoadFailure() both destroy the old window(s) before creating
// the new one (or the picker), and BrowserWindow's 'closed'/'window-all-closed'
// events fire synchronously from destroy(), so this can see 0 windows before
// the replacement exists in the very same call stack. Deferring one tick lets
// that replacement window finish being created first — a real "operator
// closed the last window" case still has 0 windows on the next tick and
// quits exactly as before.
app.on('window-all-closed', () => {
  if (process.platform === 'darwin') return
  setImmediate(() => {
    if (BrowserWindow.getAllWindows().length === 0) {
      app.quit()
    }
  })
})

// Fallback: if app.quit() is called without the window close path running
// (e.g. programmatic quit, macOS ⌘Q), still ensure the COM port is released.
app.on('before-quit', (event) => {
  if (app.isQuitting) return
  app.isQuitting = true
  event.preventDefault()
  console.log('[App] before-quit — releasing COM port…')
  scaleService.disconnectAsync().then(() => {
    app.quit()
  })
})
