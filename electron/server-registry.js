/**
 * Multi-server registry for the Electron shell — lets one kiosk install be
 * pointed at several different app servers (different companies, or a
 * test server alongside a real one) and switch between them, each with its
 * own completely isolated login (see main.js's per-server session
 * partitions — this module only owns the on-disk registry itself, not the
 * actual session isolation).
 *
 * Stored via electron-store (already a dependency here — scale-service.js
 * uses it the same way for its own config) rather than hand-rolled fs
 * calls: atomic writes, so a crash mid-save can't corrupt the registry the
 * way a plain writeFileSync could. Same "small local JSON file, one entry
 * per registered server" shape the standalone r710-agent.exe already uses
 * for its own multi-server profile storage (profile-store.ts), just
 * applied here to Electron's own registry instead.
 */

const Store = require('electron-store')
const crypto = require('crypto')

const store = new Store({ name: 'servers' })

function defaultData() {
  return {
    pinHash: null,
    pinSalt: null,
    lastUsedServerId: null,
    servers: [],
    theme: null,
    pageSizeByUser: {},
    zoomFactor: null,
  }
}

function load() {
  const data = store.get('data')
  // Defensive against a partially-written or older-shaped value — never
  // let a corrupt registry crash the app, just fall back to empty.
  if (!data || !Array.isArray(data.servers)) return defaultData()
  return { ...defaultData(), ...data }
}

function save(data) {
  store.set('data', data)
}

// Stable id derived from the server's URL (not the label, which the admin
// can freely rename) — same reasoning as the local agent's deriveProfileId:
// the identity of "this registered server" shouldn't change just because
// someone edits its display name later. Also used as the session partition
// name, so it must be filesystem/partition-name safe.
function deriveServerId(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)
}

function list() {
  return load().servers
}

function get(id) {
  return load().servers.find((s) => s.id === id) || null
}

// Finds an already-registered server at the same host/IP, if any — two
// entries pointing at the same physical machine under different labels is
// almost always a mistake (a typo'd new registration, or the same server
// re-added instead of using Edit), not an intentional setup. Excludes
// `excludeId` so editing a server's own other fields doesn't flag itself.
// Only meaningful for a bare IP/hostname — an "Advanced: full URL"
// registration can leave `host` empty, which must never be treated as a
// match against every other empty-host entry.
function findDuplicateHost(host, excludeId) {
  const trimmed = String(host || '').trim().toLowerCase()
  if (!trimmed) return null
  return load().servers.find((s) => s.id !== excludeId && String(s.host || '').trim().toLowerCase() === trimmed) || null
}

function add({ label, host, url, supportContact, certFingerprint }) {
  const data = load()
  const id = deriveServerId(url)
  const existing = data.servers.find((s) => s.id === id)
  const entry = {
    id,
    label,
    host,
    url,
    supportContact: supportContact || null,
    certFingerprint: certFingerprint || null,
    addedAt: existing?.addedAt || new Date().toISOString(),
  }
  if (existing) {
    Object.assign(existing, entry)
  } else {
    data.servers.push(entry)
  }
  save(data)
  return entry
}

function remove(id) {
  clearEnrolment(id) // MBM-384: its device key goes too
  const data = load()
  data.servers = data.servers.filter((s) => s.id !== id)
  if (data.lastUsedServerId === id) data.lastUsedServerId = null
  save(data)
}

// Edits an already-registered server's label, host/URL, or support contact.
// A server's id is derived from its URL (deriveServerId) and doubles as its
// session partition name, so changing the URL here re-derives a new id —
// this migrates the entry (default business, last-used marker, cert pin)
// across to that new id rather than leaving the old one orphaned, since from
// the operator's point of view it's still "the same server," just at a new
// address (see the picker's own troubleshooting note about a server that
// moved or changed IP — this replaces the old "just re-add it" workaround).
function update(id, { label, host, url, supportContact, certFingerprint }) {
  const data = load()
  const existing = data.servers.find((s) => s.id === id)
  if (!existing) return null

  const newId = deriveServerId(url)
  const entry = {
    ...existing,
    id: newId,
    label,
    host,
    url,
    supportContact: supportContact || null,
    certFingerprint: certFingerprint || null,
  }

  if (newId === id) {
    Object.assign(existing, entry)
  } else {
    data.servers = data.servers.filter((s) => s.id !== id)
    data.servers.push(entry)
    if (data.lastUsedServerId === id) data.lastUsedServerId = newId
    // MBM-384: same server, new address — its device key comes along
    const keys = store.get('deviceKeys') || {}
    if (keys[id]) { keys[newId] = keys[id]; delete keys[id]; store.set('deviceKeys', keys) }
  }
  save(data)
  return entry
}

// ─── MBM-384: device enrolment ──────────────────────────────────────────────
// A till enrolled into an organization on a server gets a device key, sent
// as X-MBM-Device on every request to that server (main.js). The key is kept
// apart from the server entries (which the picker window can read), and
// encrypted with Windows' own protection (Electron safeStorage) when
// available. The entry itself only records the organization and till name,
// for display.
function encryptKey(key) {
  try {
    const { safeStorage } = require('electron')
    if (safeStorage.isEncryptionAvailable()) return { enc: safeStorage.encryptString(key).toString('base64') }
  } catch { /* fall through */ }
  return { plain: key }
}
function decryptKey(stored) {
  if (!stored) return null
  if (stored.plain) return stored.plain
  try {
    const { safeStorage } = require('electron')
    return safeStorage.decryptString(Buffer.from(stored.enc, 'base64'))
  } catch { return null }
}

function setEnrolment(id, { key, organizationName, deviceName }) {
  const data = load()
  const entry = data.servers.find((s) => s.id === id)
  if (!entry) return null
  const keys = store.get('deviceKeys') || {}
  keys[id] = encryptKey(key)
  store.set('deviceKeys', keys)
  entry.organizationName = organizationName || null
  entry.deviceName = deviceName || null
  entry.enrolledAt = new Date().toISOString()
  save(data)
  return entry
}

function clearEnrolment(id) {
  const keys = store.get('deviceKeys') || {}
  delete keys[id]
  store.set('deviceKeys', keys)
  const data = load()
  const entry = data.servers.find((s) => s.id === id)
  if (entry) {
    entry.organizationName = null
    entry.deviceName = null
    entry.enrolledAt = null
    save(data)
  }
}

/** The till's key for this server (main process only), or null */
function getDeviceKey(id) {
  return decryptKey((store.get('deviceKeys') || {})[id])
}

// Device-level "always open on this business" setting — deliberately stored
// per-server (a default business only means anything in the context of
// whichever server's data it refers to), and deliberately separate from
// anything in the app's own localStorage/session state, which is
// per-user and per-login, not a kiosk-wide device setting.
function setDefaultBusiness(id, businessId, businessLabel) {
  const data = load()
  const entry = data.servers.find((s) => s.id === id)
  if (!entry) return null
  entry.defaultBusinessId = businessId || null
  entry.defaultBusinessLabel = businessLabel || null
  save(data)
  return entry
}

function setLastUsed(id) {
  const data = load()
  data.lastUsedServerId = id
  save(data)
}

function getLastUsed() {
  const data = load()
  if (!data.lastUsedServerId) return null
  return data.servers.find((s) => s.id === data.lastUsedServerId) || null
}

// Certificate pinning: recorded only after an admin has explicitly
// confirmed trust for a self-signed cert during the add-server test (see
// connection-test.js) — future connections to this server are checked
// against this exact fingerprint, not just "any cert claiming this host."
function setCertFingerprint(id, fingerprint) {
  const data = load()
  const entry = data.servers.find((s) => s.id === id)
  if (entry) {
    entry.certFingerprint = fingerprint
    save(data)
  }
}

// Device-wide light/dark preference — deliberately stored here rather than
// relying solely on the web app's own localStorage. Each server's window
// runs in a non-persistent session partition (see main.js's
// partitionNameFor) so cookies/login never survive an app restart, by
// design — but that same in-memory storage also holds localStorage, so a
// display preference like theme was getting wiped along with it on every
// restart. This gives theme a home outside that per-session storage, same
// idea as the PIN and the default-business setting above.
function getTheme() {
  return load().theme
}

function setTheme(theme) {
  const data = load()
  data.theme = theme
  save(data)
}

// Same reasoning as theme above — page-size is a display preference kept in
// the web app's own localStorage, which the non-persistent per-server
// session partition wipes on every restart. Namespaced by userId (unlike
// theme) since this kiosk can be shared by multiple users signing in/out
// on the same device, and one user's row-count choice shouldn't silently
// become another's after a restart.
function getPageSize(userId) {
  if (!userId) return null
  const data = load()
  return data.pageSizeByUser?.[userId] ?? null
}

function setPageSize(userId, size) {
  if (!userId) return
  const data = load()
  data.pageSizeByUser = { ...(data.pageSizeByUser || {}), [userId]: size }
  save(data)
}

// Device-wide, same reasoning and same non-persistent-session-partition
// problem as theme above -- Electron's Chromium can render noticeably
// larger than a regular browser on the same display (Windows DPI scaling
// is one common cause), and Ctrl+/Ctrl- (see main.js) would otherwise reset
// to 1.0 every restart, making the operator redo the same correction every
// time the kiosk launches. Not namespaced by user -- it's a property of
// this specific display/machine, not a per-operator preference.
function getZoomFactor() {
  return load().zoomFactor
}

function setZoomFactor(zoomFactor) {
  const data = load()
  data.zoomFactor = zoomFactor
  save(data)
}

// ── PIN (add/remove gate) ───────────────────────────────────────────────
// Deliberately a light deterrent, not a strong security boundary — see the
// design discussion this shipped from. Anyone with real file access to this
// machine's userData folder can delete pinHash/pinSalt to reset it, same
// trust level as every other local config this app already keeps (env
// vars, the local agent's own pairing files). Its job is to stop a cashier
// or customer from casually adding/removing a server through the picker
// UI, not to resist a determined attacker with disk access.
function hashPin(pin, salt) {
  return crypto.scryptSync(pin, salt, 64).toString('hex')
}

function hasPin() {
  const data = load()
  return !!(data.pinHash && data.pinSalt)
}

function setPin(pin) {
  const data = load()
  const salt = crypto.randomBytes(16).toString('hex')
  data.pinSalt = salt
  data.pinHash = hashPin(pin, salt)
  save(data)
}

function verifyPin(pin) {
  const data = load()
  if (!data.pinHash || !data.pinSalt) return false
  try {
    const candidate = hashPin(pin, data.pinSalt)
    return crypto.timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(data.pinHash, 'hex'))
  } catch {
    return false
  }
}

// Resets the PIN back to "not set" — the only recovery path for a
// forgotten PIN (see the module comment above on why that's an acceptable
// tradeoff for this threat model). Deliberately does NOT touch the server
// list itself.
function clearPin() {
  const data = load()
  data.pinHash = null
  data.pinSalt = null
  save(data)
}

module.exports = {
  setEnrolment,
  clearEnrolment,
  getDeviceKey,
  deriveServerId,
  list,
  get,
  add,
  update,
  remove,
  findDuplicateHost,
  setLastUsed,
  getLastUsed,
  setDefaultBusiness,
  getTheme,
  setTheme,
  getPageSize,
  setPageSize,
  getZoomFactor,
  setZoomFactor,
  setCertFingerprint,
  hasPin,
  setPin,
  verifyPin,
  clearPin,
}
