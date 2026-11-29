// MBM-379: "MBM is being updated" — a stand-in web server for the minutes the
// app is down while a release installs (install-release.ps1) or this
// workstation rebuilds (deploy/workstation/rebuild-app.ps1).
//
// Plain Node, no packages: it runs while the app folder is being swapped.
// It answers on the app's own port with the app's own certificate, so the
// address and padlock stay the same:
//   - pages:      503 + Retry-After, a page with the step, a progress bar and
//                 "back in about N min"; it reloads by itself when MBM is back
//   - /api/*:     503 {"maintenance": true, ...} (open pages fail cleanly)
//   - /api/health is what the page polls: 503 here, 200 once the app answers
//   - /__mbm-maintenance/handoff (from this machine only): the app's
//     server.ts calls it just before it takes the port; this server then
//     lets go of the port and exits, so the gap is a moment, not a minute.
//
//   - and, as a fallback, it watches for the app on IPv6 loopback ([::1]),
//     where only the app can be (this server is IPv4 only, and Windows lets the
//     app bind [::] beside it): once MBM answers there, it lets go too. This
//     covers a hand-over that didn't arrive and releases without one.
//
// node maintenance-page.js --app <app folder> --status <deploy-status.json> [--log <file>]
// The status file (written by the install script) is read on every request:
//   { "title": "...", "startedAt": ISO, "steps": [{ "key", "label", "expectedSec" }],
//     "current": "<key>", "currentStartedAt": ISO }
'use strict'
const fs = require('fs')
const path = require('path')
const http = require('http')
const https = require('https')
const tls = require('tls')
const { X509Certificate } = require('crypto')

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null }
const appDir = arg('--app') || process.cwd()
const statusFile = arg('--status')
const logFile = arg('--log')
function log(msg) {
  console.log('[maintenance] ' + msg)
  if (logFile) try { fs.appendFileSync(logFile, new Date().toISOString() + ' ' + msg + '\n') } catch {}
}
process.on('uncaughtException', e => { log('error: ' + ((e && e.stack) || e)); process.exit(1) })

function envValue(name) {
  try {
    const m = fs.readFileSync(path.join(appDir, '.env.local'), 'utf8').match(new RegExp('^\\s*' + name + '\\s*=\\s*"?([^"\\r\\n]*)"?', 'm'))
    return m ? m[1].trim() : null
  } catch { return null }
}
const port = parseInt(arg('--port') || envValue('PORT') || '8080', 10)

// ── the app's certificate, chosen as server.ts does (read now: the folder moves later)
const certsDir = path.join(appDir, 'certs')
const list = fs.existsSync(certsDir) ? fs.readdirSync(certsDir) : []
const certFile = list.find(f => f.endsWith('.pem') && !f.includes('-key') && f !== 'rootCA.pem' && f !== 'qz-certificate.pem')
const keyFile = list.find(f => f.endsWith('-key.pem'))
const tsCert = path.join(certsDir, 'tailscale', 'cert.pem')
const tsKey = path.join(certsDir, 'tailscale', 'key.pem')
let tsCtx = null, tsX509 = null
try {
  if (fs.existsSync(tsCert) && fs.existsSync(tsKey)) {
    const cert = fs.readFileSync(tsCert), key = fs.readFileSync(tsKey)
    tsX509 = new X509Certificate(cert)
    tsCtx = tls.createSecureContext({ cert, key })
  }
} catch { tsCtx = null }
const own = certFile && keyFile
const useHttps = !!(own || tsCtx)
const sslOptions = useHttps ? {
  cert: fs.readFileSync(own ? path.join(certsDir, certFile) : tsCert),
  key: fs.readFileSync(own ? path.join(certsDir, keyFile) : tsKey),
  SNICallback: (name, cb) => cb(null, tsCtx && name && tsX509.checkHost(name) ? tsCtx : undefined),
} : null

function readStatus() {
  try { return JSON.parse(fs.readFileSync(statusFile, 'utf8').replace(/^﻿/, '')) } catch { return null }
}

/** Where the install is, and roughly how long until MBM is back */
function progress() {
  const s = readStatus()
  const now = Date.now()
  if (!s || !Array.isArray(s.steps) || !s.steps.length) return { title: 'MBM is being updated', step: 'Updating', percent: null, remainingSec: null, steps: [] }
  const idx = Math.max(0, s.steps.findIndex(x => x.key === s.current))
  const inStep = s.currentStartedAt ? (now - Date.parse(s.currentStartedAt)) / 1000 : 0
  const total = s.steps.reduce((a, x) => a + (x.expectedSec || 0), 0)
  const done = s.steps.slice(0, idx).reduce((a, x) => a + (x.expectedSec || 0), 0)
  const cur = s.steps[idx].expectedSec || 0
  const left = s.steps.slice(idx + 1).reduce((a, x) => a + (x.expectedSec || 0), 0) + Math.max(0, cur - inStep)
  // past the expected time: keep a little left instead of showing 0
  const remainingSec = Math.round(Math.max(left, 15))
  const percent = total > 0 ? Math.min(97, Math.round(((done + Math.min(inStep, cur)) / total) * 100)) : null
  return {
    title: s.title || 'MBM is being updated',
    step: s.steps[idx].label,
    percent, remainingSec,
    steps: s.steps.map((x, i) => ({ label: x.label, state: i < idx ? 'done' : i === idx ? 'now' : 'next' })),
    startedAt: s.startedAt || null,
  }
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MBM is being updated</title>
<style>
:root{--bg:#f3f4f6;--card:#fff;--text:#111827;--muted:#6b7280;--line:#e5e7eb;--accent:#2563eb;--done:#16a34a}
@media (prefers-color-scheme:dark){:root{--bg:#0b1220;--card:#111827;--text:#f9fafb;--muted:#9ca3af;--line:#1f2937;--accent:#3b82f6;--done:#22c55e}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;max-width:460px;width:100%;padding:28px 24px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 4px}.muted{color:var(--muted);font-size:14px}
.eta{font-size:30px;font-weight:700;margin:18px 0 2px}.bar{height:10px;background:var(--line);border-radius:99px;overflow:hidden;margin:14px 0 6px}
.bar>div{height:100%;background:var(--accent);width:0;transition:width .8s}
ul{list-style:none;padding:0;margin:16px 0 0}li{display:flex;gap:10px;align-items:center;padding:4px 0;font-size:15px;color:var(--muted)}
li.now{color:var(--text);font-weight:600}li.done{color:var(--done)}.dot{width:18px;text-align:center}
.spin{display:inline-block;width:12px;height:12px;border:2px solid var(--accent);border-right-color:transparent;border-radius:50%;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
.foot{margin-top:18px;font-size:13px;color:var(--muted)}
</style></head><body><main class="card">
<div style="font-size:34px">🛠️</div>
<h1 id="title">MBM is being updated</h1>
<div class="muted">A new version is being installed. Nothing you have done is lost.</div>
<div class="eta" id="eta">Back in a few minutes</div>
<div class="muted" id="step">Updating…</div>
<div class="bar"><div id="bar"></div></div>
<ul id="steps"></ul>
<div class="foot">This page reloads by itself as soon as MBM is back. <span id="checked"></span></div>
</main>
<script>
var gone = 0
function mins(s){ if (s == null) return 'Back in a few minutes'; if (s < 60) return 'Back in under a minute'; var m = Math.round(s/60); return 'Back in about ' + m + ' minute' + (m===1?'':'s') }
function show(p){
  document.getElementById('title').textContent = p.title || 'MBM is being updated'
  document.getElementById('eta').textContent = mins(p.remainingSec)
  document.getElementById('step').textContent = p.step ? p.step + '…' : 'Updating…'
  if (p.percent != null) document.getElementById('bar').style.width = p.percent + '%'
  var ul = document.getElementById('steps'); ul.innerHTML = ''
  ;(p.steps||[]).forEach(function(x){ var li = document.createElement('li'); li.className = x.state
    li.innerHTML = '<span class="dot">' + (x.state==='done'?'✓':x.state==='now'?'<span class=spin></span>':'·') + '</span>'
    li.appendChild(document.createTextNode(x.label)); ul.appendChild(li) })
}
function check(){
  fetch('/api/health', { cache: 'no-store' }).then(function(r){
    if (r.ok) { location.reload(); return }
    return r.json().then(function(j){ gone = 0; if (j && j.maintenance) show(j.progress || {}) })
  }).catch(function(){
    // the stand-in has handed over and MBM is starting: keep waiting here
    gone++; document.getElementById('step').textContent = 'Starting up…'
    document.getElementById('eta').textContent = 'Back in under a minute'
  }).then(function(){ document.getElementById('checked').textContent = 'Checked ' + new Date().toLocaleTimeString() })
}
show(__PROGRESS__); setInterval(check, 5000)
</script></body></html>`

let server, leaving = false
function letGo(why) {
  if (leaving) return
  leaving = true
  log('letting go of the port: ' + why)
  server.close(() => process.exit(0))
  if (server.closeAllConnections) server.closeAllConnections()
  setTimeout(() => process.exit(0), 3000).unref()
}
function handler(req, res) {
  const url = (req.url || '/').split('?')[0]
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  if (url === '/__mbm-maintenance/handoff') {
    log('hand-over asked from ' + req.socket.remoteAddress)
    if (!local) { log('hand-over refused: from ' + req.socket.remoteAddress); res.writeHead(403); res.end(); return }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok')
    setImmediate(() => letGo('the app asked (hand-over)'))
    return
  }
  const p = progress()
  const retry = String(Math.max(10, Math.min(120, p.remainingSec || 30)))
  if (url.startsWith('/api/') || url.startsWith('/socket.io')) {
    res.writeHead(503, { 'content-type': 'application/json', 'retry-after': retry, 'cache-control': 'no-store' })
    res.end(JSON.stringify({ maintenance: true, error: 'MBM is being updated: try again in a moment', progress: p }))
    return
  }
  res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'retry-after': retry, 'cache-control': 'no-store' })
  res.end(PAGE.replace('__PROGRESS__', JSON.stringify(p).replace(/</g, '\\u003c')))
}

server = useHttps ? https.createServer(sslOptions, handler) : http.createServer(handler)
server.on('error', e => { log('error: ' + e.message); process.exit(1) })
// a connection dropped before any request (TLS handshake, bad request) — logged, so a failed hand-over says why
server.on(useHttps ? 'tlsClientError' : 'clientError', (e, s) => {
  log(`connection dropped from ${s && s.remoteAddress}: ${e.code || ''} ${String(e.message).trim()}`)
  try { s.destroy() } catch {}
})
server.listen(port, '0.0.0.0', () => log(`answering on ${useHttps ? 'https' : 'http'}://0.0.0.0:${port} (status: ${statusFile || 'none'})`))

// fallback: MBM answering on [::1] means it is up (this server is IPv4 only)
setInterval(() => {
  if (leaving) return
  const req = (useHttps ? https : http).get({ host: '::1', port, path: '/api/health', rejectUnauthorized: false, timeout: 2000 }, res => {
    res.resume(); letGo('MBM answers on [::1] (status ' + res.statusCode + ')')
  })
  req.on('timeout', () => req.destroy())
  req.on('error', () => {})
}, 3000)
// never outlive a forgotten install by long
setTimeout(() => process.exit(0), 6 * 60 * 60 * 1000).unref()
