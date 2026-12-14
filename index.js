/**
 * UI Port Mirror: serve the running Web GUI again on a configurable local port.
 *
 * The Host process already answers on one listener (`ctx.webServer.getOrigin()`).
 * This plugin opens a second, loopback-only HTTP listener and reverse-proxies
 * every request to the real one, including the `/api/remote.mux` WebSocket.
 *
 * Authentication is deliberately not re-implemented. The DSH browser cookie is
 * bound to the request authority (host + port), so the proxy forwards the
 * browser's own `Host` header and lets the real listener mint and validate a
 * cookie for the mirror authority. The listener's trust fence accepts any
 * loopback Host on any port, so `127.0.0.1:8081` passes. An unauthenticated
 * navigation answers 401; the mirror turns that into the standard launch-token
 * exchange (`?token=…`), so opening the mirror URL is enough to log in.
 *
 * Configuration is the bundle row's `config` (defaults) merged with a state
 * file under `$DSH_HOME/plugin-data`, so the Settings page can change the port
 * without editing the profile patch.
 */
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import { isIP } from 'node:net'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir, networkInterfaces } from 'node:os'
import { randomUUID } from 'node:crypto'
import { LanGate, FAILURE_DELAY_MS, TICKET_TTL_MS } from './lan-gate.mjs'
import { ensureCertificate } from './tls-cert.mjs'
import qrcode from './vendor/qrcode.cjs'

export const name = 'ui-port-mirror'
export const inject = ['webServer']

/** Bundle-row defaults; a state file overrides them. */
const DEFAULTS = { enabled: true, port: 8081, httpsPort: 8443, host: '127.0.0.1', idleMinutes: 15, maxWsTunnels: 8 }
/** Headers that describe one hop and must not be forwarded. */
const HOP_BY_HOP = new Set([
  'connection',
  'proxy-connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
])
/** Largest HTML body rewritten in memory; larger bodies stream through. */
const MAX_HTML_BYTES = 4 * 1024 * 1024
/** Largest configuration POST accepted. */
const MAX_CONFIG_BYTES = 64 * 1024
/** Settings page endpoints on the real listener. */
const STATE_PATH = '/ui-port-mirror/state'
const TOKEN_PATH = '/ui-port-mirror/token'
const CONFIG_PATH = '/ui-port-mirror/config'
const EVENTS_PATH = '/ui-port-mirror/events'

/** Ring buffer of recent LAN API proxying, for diagnosing browser-only failures. */
const trafficLog = []
/** How many traffic entries are kept. */
const TRAFFIC_LIMIT = 80
/** Page errors reported by the injected presence script. */
const clientErrors = []

/**
 * Record one proxied API request (LAN only).
 * @param {object} entry - method, path, status and the browser's fetch metadata.
 */
function noteTraffic(entry) {
  trafficLog.push(entry)
  if (trafficLog.length > TRAFFIC_LIMIT) trafficLog.shift()
}

/** Open Server-Sent-Event responses that receive every state change. */
const subscribers = new Set()

/**
 * Push one state snapshot to every open event stream.
 * @param runtime - the current runtime state.
 */
function broadcast(runtime) {
  // Default event type: the Client listens with `EventSource.onmessage`.
  const frame = `data: ${JSON.stringify(describe(runtime))}\n\n`
  for (const response of [...subscribers]) {
    try {
      response.write(frame)
    } catch {
      subscribers.delete(response)
    }
  }
}

/** Where the Settings page persists the runtime choice. */
function stateFile() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-ui-port-mirror.json')
}

/**
 * Read the persisted state, if any.
 * @returns the stored partial settings.
 */
function readPersisted() {
  const file = stateFile()
  if (file === undefined) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Persist the runtime choice, best effort.
 * @param settings - validated settings.
 */
function persist(settings) {
  const file = stateFile()
  if (file === undefined) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    console.warn('[ui-port-mirror] cannot persist settings:', error instanceof Error ? error.message : String(error))
  }
}

/** Where remembered devices live: hashes only, never the secret. */
function devicesFile() {
  return join(dirname(stateFile()), 'dsh-ui-port-mirror', 'devices.json')
}

/** Remembered devices restored from disk. */
function readDevices() {
  try {
    const parsed = JSON.parse(readFileSync(devicesFile(), 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** Persist remembered devices, best effort. */
function persistDevices() {
  if (gate === undefined) return
  const file = devicesFile()
  try {
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(gate.deviceRecords(), null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    console.warn('[ui-port-mirror] cannot persist devices:', error instanceof Error ? error.message : String(error))
  }
}

/**
 * Validate one settings value.
 * @param value - candidate settings.
 * @returns normalized settings, or undefined with a reason.
 */
function normalize(value) {
  const problems = []
  const preferred = value !== null && typeof value === 'object' ? value : {}
  const enabled = typeof preferred.enabled === 'boolean' ? preferred.enabled : DEFAULTS.enabled
  const rawHost = typeof preferred.host === 'string' ? preferred.host.trim() : ''
  // Manual bind address: any local IP literal, `localhost`, or a wildcard. A
  // wildcard is legal here because this listener is ours, not DSH's.
  const validHost = rawHost === 'localhost' || isIP(rawHost) !== 0
  const host = validHost ? rawHost : DEFAULTS.host
  if (rawHost !== '' && !validHost) problems.push(`host ${rawHost} is not an IP address`)
  const rawPort = preferred.port
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : DEFAULTS.port
  if (rawPort !== undefined && port !== rawPort) problems.push(`port must be an integer from 1 to 65535; using ${DEFAULTS.port}`)
  const rawHttpsPort = preferred.httpsPort
  const httpsPort = Number.isInteger(rawHttpsPort) && rawHttpsPort >= 1 && rawHttpsPort <= 65535 ? rawHttpsPort : DEFAULTS.httpsPort
  if (rawHttpsPort !== undefined && httpsPort !== rawHttpsPort) problems.push(`httpsPort must be an integer from 1 to 65535; using ${DEFAULTS.httpsPort}`)
  const rawIdle = preferred.idleMinutes
  const idleMinutes = Number.isInteger(rawIdle) && rawIdle >= 1 && rawIdle <= 1440 ? rawIdle : DEFAULTS.idleMinutes
  if (rawIdle !== undefined && idleMinutes !== rawIdle) problems.push(`idleMinutes must be an integer from 1 to 1440; using ${DEFAULTS.idleMinutes}`)
  const tlsCertFile = typeof preferred.tlsCertFile === 'string' ? preferred.tlsCertFile.trim() : ''
  const tlsKeyFile = typeof preferred.tlsKeyFile === 'string' ? preferred.tlsKeyFile.trim() : ''
  const rawTunnels = preferred.maxWsTunnels
  const maxWsTunnels = Number.isInteger(rawTunnels) && rawTunnels >= 1 && rawTunnels <= 64 ? rawTunnels : DEFAULTS.maxWsTunnels
  if (rawTunnels !== undefined && maxWsTunnels !== rawTunnels) problems.push(`maxWsTunnels must be an integer from 1 to 64; using ${DEFAULTS.maxWsTunnels}`)
  return { settings: { enabled, host, port, httpsPort, idleMinutes, maxWsTunnels, tlsCertFile, tlsKeyFile }, problems }
}

/** LAN WebSocket tunnels currently proxied. */
let activeTunnels = 0

/** Current mirror listener and the sockets it owns. */
let mirror

/** Serializes listener restarts so a port is released before it is reused. */
let restartChain = Promise.resolve()

/** Rejects non-loopback binds: the mirror must never expose the GUI to a network. */
function isLoopback(host) {
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true
  const parts = host.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** Adapter names that are virtual bridges rather than the LAN link. */
const VIRTUAL_ADAPTER = /vethernet|hyper-v|vmware|virtualbox|loopback|wsl|docker|tailscale|zerotier|npcap/i

/** This machine's LAN IPv4: real adapters first, private ranges preferred. */
function lanAddress() {
  const candidates = []
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      candidates.push({ name, address: entry.address })
    }
  }
  const real = candidates.filter((candidate) => !VIRTUAL_ADAPTER.test(candidate.name))
  const pool = real.length > 0 ? real : candidates
  const rank = (address) => (address.startsWith('192.168.') ? 0 : address.startsWith('10.') ? 1 : address.startsWith('172.') ? 2 : 3)
  pool.sort((left, right) => rank(left.address) - rank(right.address))
  return pool[0]?.address
}

/** The HTTPS address other devices should use for one bind setting. */
function lanUrlFor(host, httpsPort) {
  if (!isLoopback(host)) {
    if (host !== '0.0.0.0' && host !== '::') return `https://${urlHost(host)}:${String(httpsPort)}/`
    const guess = lanAddress()
    return guess === undefined ? undefined : `https://${guess}:${String(httpsPort)}/`
  }
  return undefined
}

/** Every address the LAN certificate should cover. */
function certificateAddresses() {
  const addresses = []
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal === false) addresses.push(entry.address)
    }
  }
  return addresses
}

/** URL form of a bind address; a wildcard reads as loopback for local links. */
function urlHost(host) {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '::') return '[::1]'
  return isIP(host) === 6 ? `[${host}]` : host
}

/** Whether a `Host` header names a loopback authority (any port). */
function isLoopbackHostHeader(value) {
  if (typeof value !== 'string' || value === '') return false
  try {
    const hostname = new URL(`http://${value}`).hostname
    if (hostname === 'localhost' || hostname === '[::1]') return true
    const parts = hostname.split('.')
    return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  } catch {
    return false
  }
}

/** Whether a socket peer address is loopback. */
function isLoopbackAddress(value) {
  if (typeof value !== 'string') return false
  return value === '::1' || value.startsWith('127.') || value === '::ffff:127.0.0.1'
}

/** Security page shown to a LAN visitor who reached the mirror without a session. */
/** A tiny in-page diagnostic that exercises the RPC transport from the browser. */
function diagPage() {
  return `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>镜像诊断</title>
<style>body{font:14px/1.5 ui-monospace,Consolas,monospace;background:#0b0d10;color:#e6e6e6;padding:16px}pre{white-space:pre-wrap;word-break:break-word}button{margin-top:12px;padding:8px 14px;font-size:16px}</style>
</head><body>
<pre id="out">运行中…</pre>
<button onclick="location.reload()">重跑</button>
<script>
const out = document.getElementById('out')
const lines = []
function log(line) { lines.push(line); out.textContent = lines.join('\\n') }
async function call(endpoint, args) {
  const body = JSON.stringify({ type: 'client-request', rpcId: 'diag-' + Math.random().toString(16).slice(2), method: endpoint, payload: { args: args ?? {} } })
  try {
    const response = await fetch('/api/' + endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    const text = await response.text()
    log(endpoint + ' -> ' + response.status + ' ' + text.slice(0, 220))
  } catch (error) { log(endpoint + ' -> ERROR ' + error.message) }
}
log('origin=' + location.origin)
log('ua=' + navigator.userAgent)
fetch('/__mirror/presence').then(function (r) {
  log('presence=' + r.status + (r.status === 401 ? '  （未登录：请先扫码进入应用，再开本页）' : '  （已登录）'))
}).catch(function (e) { log('presence=ERR ' + e.message) })
call('settings/describe')
call('session/modelCatalog')
call('agentPresets/list')
const socket = new WebSocket('wss://' + location.host + '/api/remote.mux')
socket.onopen = function () { log('ws open'); socket.close() }
socket.onerror = function () { log('ws error') }
socket.onclose = function (event) { log('ws close code=' + event.code + ' reason=' + event.reason) }
</script>
</body></html>`
}

function shellPage() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>需要扫码</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#14161a;color:#e6e8eb;
font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:520px;padding:28px 24px}
h1{margin:0 0 12px;font-size:18px;font-weight:600}
p{margin:0 0 10px;color:#a8adb6}
b{color:#e6e8eb}
.err{color:#e06c75;white-space:pre-wrap}
code{background:#1f2228;border-radius:4px;padding:1px 5px;color:#e6e8eb}
.stage{display:none;margin:0 0 8px;position:relative;overflow:hidden;border-radius:12px;background:#000}
.stage video{display:block;width:100%;max-height:56vh;border-radius:12px;background:#000;transition:transform .16s ease}
.hint{color:#8b919a;font-size:12px;margin:0 0 10px}
.row{display:flex;gap:10px;margin:4px 0 12px}
button{font:inherit;color:#e6e8eb;background:#23262c;border:1px solid #3a3f47;border-radius:8px;padding:8px 14px;cursor:pointer}
</style></head>
<body><main>
<h1>连接 DSH</h1>
<p>把电脑上「设置 → 界面端口镜像」里的二维码对准下面的画面；没有摄像头就用电脑上的「复制链接」把链接发到这台设备。</p>
<div id="stage" class="stage"><video id="camera" playsinline muted autoplay></video></div>
<p class="hint">二维码较小或距离较远时，双击画面放大到 3×，再双击还原。</p>
<div class="row">
  <button id="open" type="button">打开摄像头扫描</button>
  <button id="stop" type="button" style="display:none">停止</button>
</div>
<p class="hint" id="status"></p>
<p class="err" id="err"></p>
</main>
<script src="/__mirror/assets/sha256.js"></script>
<script src="/__mirror/assets/jsqr.js"></script>
<script>
(function () {
  var err = document.getElementById('err')
  var status = document.getElementById('status')
  var video = document.getElementById('camera')
  var stage = document.getElementById('stage')
  var openButton = document.getElementById('open')
  var stopButton = document.getElementById('stop')
  var canvas = document.createElement('canvas')
  var ctx = canvas.getContext('2d', { willReadFrequently: true })
  var stream = null
  var scanning = false
  var busy = false
  var zoom = 1
  var maxZoom = 3
  var lastTap = 0

  function fail(text) { err.textContent = text }
  function b64(bytes) {
    var text = ''
    for (var index = 0; index < bytes.length; index += 1) text += String.fromCharCode(bytes[index])
    return btoa(text).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')
  }
  function ticketFromText(text) {
    if (!text) return null
    var match = /[#&?]t=([A-Za-z0-9_-]{16,})/.exec(text)
    if (match) return match[1]
    return /^[A-Za-z0-9_-]{16,}$/.test(text) ? text : null
  }

  function stopCamera() {
    scanning = false
    zoom = 1
    video.style.transform = ''
    if (stream) { stream.getTracks().forEach(function (track) { track.stop() }); stream = null }
    video.srcObject = null
    stage.style.display = 'none'
    stopButton.style.display = 'none'
    openButton.style.display = ''
    status.textContent = ''
  }

  var rememberKey = 'uipm.remember'

  /** Ask the Host for a decision on a scanned claim, then enter or explain. */
  function awaitCookie(attempt) {
    // Exercise the real proxy path once, so the app's first requests do not
    // race the cookie commit or the proxy's upstream cookie exchange.
    fetch('/api/settings/describe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'ready-' + String(Date.now()), method: 'settings/describe', payload: { args: {} } }),
      cache: 'no-store',
    }).then(function (response) {
      if (response.ok) {
        location.replace('/')
        return
      }
      if (attempt < 10) setTimeout(function () { awaitCookie(attempt + 1) }, 150)
      else location.replace('/')
    }).catch(function () {
      if (attempt < 10) setTimeout(function () { awaitCookie(attempt + 1) }, 200)
      else location.replace('/')
    })
  }

  function pollClaim(id) {
    fetch('/__mirror/pending?id=' + encodeURIComponent(id), { cache: 'no-store' }).then(function (response) {
      return response.json().catch(function () { return {} }).then(function (body) {
        if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status))
        if (body.status === 'approved') {
          if (body.remember) {
            try { localStorage.setItem(rememberKey, JSON.stringify(body.remember)) } catch (error) { /* storage may be blocked */ }
          }
          // The session cookie from this poll must actually be accepted before
          // the app loads; some browsers commit it a tick later, and a first
          // app load without it boots against a dead session.
          awaitCookie(0)
          return
        }
        if (body.status === 'denied') {
          busy = false
          fail('电脑上拒绝了这次连接。')
          return
        }
        if (body.status === 'expired') {
          busy = false
          fail('等待确认超时，请重新扫码。')
          return
        }
        status.textContent = '已扫码，等待电脑上确认…'
        setTimeout(function () { pollClaim(id) }, 1500)
      })
    }).catch(function () {
      setTimeout(function () { pollClaim(id) }, 2500)
    })
  }

  function unlock(ticket) {
    if (busy) return
    busy = true
    fail('')
    status.textContent = '已扫码，等待电脑上确认…'
    var nonce = b64(crypto.getRandomValues(new Uint8Array(16)))
    var ticketHash = b64(new Uint8Array(sha256.arrayBuffer(ticket)))
    var proof = b64(new Uint8Array(sha256.arrayBuffer(ticket + '|' + nonce)))
    fetch('/__mirror/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticketHash: ticketHash, nonce: nonce, proof: proof }),
    }).then(function (response) {
      return response.json().catch(function () { return {} }).then(function (body) {
        if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status))
        return body
      })
    }).then(function (body) {
      if (typeof body.pending !== 'string') throw new Error('missing claim id')
      pollClaim(body.pending)
    }).catch(function (error) {
      busy = false
      status.textContent = ''
      fail('解锁失败：' + error.message + '\\n二维码 120 秒有效，请重新扫描或刷新二维码。')
    })
  }

  /** Re-enter with a remembered device, before showing the scanner. */
  function tryRemember() {
    var raw
    try { raw = localStorage.getItem(rememberKey) } catch (error) { return Promise.resolve(false) }
    if (!raw) return Promise.resolve(false)
    var saved
    try { saved = JSON.parse(raw) } catch (error) { saved = null }
    if (!saved || typeof saved.secret !== 'string' || typeof saved.at !== 'number') {
      try { localStorage.removeItem(rememberKey) } catch (error) { /* ignore */ }
      return Promise.resolve(false)
    }
    return fetch('/__mirror/remember', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(saved),
      cache: 'no-store',
    }).then(function (response) {
      if (response.ok) {
        location.replace('/')
        return true
      }
      try { localStorage.removeItem(rememberKey) } catch (error) { /* ignore */ }
      return false
    }, function () { return false })
  }

  function tick() {
    if (!scanning) return
    if (video.readyState === 4 && video.videoWidth > 0) {
      var width = video.videoWidth
      var height = video.videoHeight
      if (zoom > 1) {
        // Digital zoom: decode the centre crop at native resolution, matching
        // the CSS scale the user sees.
        var cropWidth = Math.round(width / zoom)
        var cropHeight = Math.round(height / zoom)
        canvas.width = cropWidth
        canvas.height = cropHeight
        ctx.drawImage(
          video,
          Math.round((width - cropWidth) / 2),
          Math.round((height - cropHeight) / 2),
          cropWidth,
          cropHeight,
          0,
          0,
          cropWidth,
          cropHeight,
        )
      } else {
        canvas.width = width
        canvas.height = height
        ctx.drawImage(video, 0, 0, width, height)
      }
      var frame = ctx.getImageData(0, 0, canvas.width, canvas.height)
      var found = window.jsQR ? window.jsQR(frame.data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' }) : null
      var ticket = found && found.data ? ticketFromText(found.data) : null
      if (ticket) { stopCamera(); unlock(ticket); return }
    }
    requestAnimationFrame(tick)
  }

  /** Double-tap the preview to zoom to 3x; again to go back to 1x. */
  function toggleZoom() {
    zoom = zoom > 1 ? 1 : maxZoom
    video.style.transform = zoom > 1 ? 'scale(' + zoom + ')' : ''
    status.textContent = zoom > 1
      ? '已放大 ' + zoom + '×，双击画面还原。'
      : '摄像头已打开，把二维码对准画面即可（识别后自动解锁）。'
  }

  function onPreviewTap() {
    if (!scanning) return
    var now = Date.now()
    if (now - lastTap < 350) { lastTap = 0; toggleZoom(); return }
    lastTap = now
  }

  stage.addEventListener('click', onPreviewTap)

  function startCamera() {
    if (scanning) return
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fail('这个浏览器不允许打开摄像头（需要先接受 HTTPS 证书，并允许摄像头权限）。')
      return
    }
    fail('')
    status.textContent = '正在请求摄像头权限…'
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function (media) {
      stream = media
      video.srcObject = media
      stage.style.display = 'block'
      video.play().then(function () {
        scanning = true
        openButton.style.display = 'none'
        stopButton.style.display = ''
        status.textContent = '摄像头已打开，把二维码对准画面即可（识别后自动解锁）。'
        requestAnimationFrame(tick)
      }).catch(function (error) { stopCamera(); fail('摄像头无法播放：' + error.message) })
    }).catch(function (error) {
      status.textContent = ''
      fail('无法打开摄像头：' + error.message + '\\n可以改用电脑上的二维码，或点「复制链接」把链接发到这台设备。')
    })
  }

  openButton.addEventListener('click', startCamera)
  stopButton.addEventListener('click', stopCamera)

  var match = /[#&]t=([A-Za-z0-9_-]+)/.exec(location.hash || '')
  if (match) {
    history.replaceState(null, '', location.pathname)
    unlock(match[1])
  } else {
    tryRemember().then(function (ok) {
      if (!ok) setTimeout(startCamera, 400)
    })
  }
})()
</script>
</body></html>`
}

/** Vendor assets the shell page needs; served without a session. */
const SHELL_ASSETS = new Map()
for (const name of ['sha256.js', 'jsqr.js', 'presence.js']) {
  try {
    SHELL_ASSETS.set(name, readFileSync(new URL(`./vendor/${name}`, import.meta.url), 'utf8'))
  } catch (error) {
    console.warn(`[ui-port-mirror] cannot read vendor/${name}:`, error instanceof Error ? error.message : String(error))
  }
}

/** Render one QR code as an SVG string. */
function qrSvg(text) {
  const code = qrcode(0, 'M')
  code.addData(text)
  code.make()
  const count = code.getModuleCount()
  const quiet = 4
  const size = count + quiet * 2
  const cells = []
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (code.isDark(row, column)) cells.push(`M${String(column + quiet)} ${String(row + quiet)}h1v1h-1z`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(size)} ${String(size)}" shape-rendering="crispEdges">`
    + `<rect width="${String(size)}" height="${String(size)}" fill="#fff"/>`
    + `<path d="${cells.join('')}" fill="#000"/></svg>`
}

/** Build the JSON body the Settings page reads. */
function describe(runtime, options = {}) {
  const host = runtime.settings.host
  const port = runtime.settings.port
  const httpsPort = runtime.settings.httpsPort
  const exposed = !isLoopback(host)
  const lanUrl = exposed ? lanUrlFor(host, httpsPort) : undefined
  const guard = gate === undefined ? undefined : (() => {
    const claims = gate.pendingList()
    return {
      sessions: gate.sessionCount(),
      pending: claims.length,
      claims: claims.map((claim) => ({
        id: claim.id,
        ip: claim.ip,
        userAgent: claim.userAgent,
        createdAt: claim.createdAt,
        expiresAt: claim.expiresAt,
      })),
      devices: gate.devices.size,
      ticketExpiresAt: gate.ticket?.alive === true ? gate.ticket.expiresAt : undefined,
      ticketTtlMs: TICKET_TTL_MS,
    }
  })()
  return {
    enabled: runtime.settings.enabled,
    port,
    httpsPort,
    idleMinutes: runtime.settings.idleMinutes,
    ws: { active: activeTunnels, max: runtime.settings.maxWsTunnels },
    host,
    listening: runtime.listening,
    tls: mirror?.https === true,
    tlsSource: runtime.tlsSource,
    mint: lastMint,
    connectionReady: tokenExchangeAvailable(),
    tlsCertFile: runtime.settings.tlsCertFile,
    tlsKeyFile: runtime.settings.tlsKeyFile,
    url: runtime.listening ? `http://${urlHost(host)}:${String(port)}/` : undefined,
    lanUrl,
    exposed,
    guard,
    error: runtime.error,
    httpsError: runtime.httpsError,
    config: { ...runtime.baseline },
    tokenExchange: tokenExchangeAvailable(),
  }
}

/** Send one JSON response. */
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Read a bounded request body. */
async function readBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > limit) throw new Error(`request body exceeds ${String(limit)} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Rewrite the real origin out of an HTML body so the page talks to the mirror.
 * @returns the rewritten body, or undefined when the body must stream through.
 */
function rewriteHtml(body, origin, mirrorOrigin) {
  const text = body.toString('utf8')
  const host = origin.host
  const rewritten = text.split(origin.origin).join(mirrorOrigin).split(host).join(new URL(mirrorOrigin).host)
  return Buffer.from(rewritten, 'utf8')
}

/** Path the page's activity reporter talks to. */
const PRESENCE_PATH = '/__mirror/presence'
/** Monotonic id for one "are you still pressing?" round trip. */
let probeSequence = 0
/** Pending probes: id → resolver. */
const pendingProbes = new Map()

/**
 * Serve the presence endpoint: SSE downstream, desensitized reports upstream.
 * Neither direction refreshes the session's activity clock.
 * @param {import('node:http').IncomingMessage} req - request.
 * @param {import('node:http').ServerResponse} res - response.
 */
async function handlePresence(req, res) {
  const session = gate.peekSession(req)
  if (session === undefined) {
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }).end('session closed\n')
    return
  }
  if (req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 3000\n\n')
    session.streams.add(res)
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n')
      } catch {
        session.streams.delete(res)
      }
    }, 20000)
    heartbeat.unref?.()
    const release = () => {
      clearInterval(heartbeat)
      session.streams.delete(res)
    }
    req.on('close', release)
    res.on('close', release)
    res.on('error', release)
    return
  }
  if (req.method === 'POST') {
    let body
    try {
      body = JSON.parse(await readBody(req, 4 * 1024))
    } catch {
      json(res, 400, { error: 'body must be JSON' })
      return
    }
    gate.noteInput(session, body?.count)
    if (typeof body?.probe === 'number') {
      const resolve = pendingProbes.get(body.probe)
      if (resolve !== undefined) {
        pendingProbes.delete(body.probe)
        resolve(body.pressed === true)
      }
    }
    json(res, 200, { ok: true })
    return
  }
  res.writeHead(405).end()
}

/**
 * Ask one session's page whether a press happened in the last moment.
 * @param {object} session - live session.
 * @returns true when the page reports recent input, or when it cannot answer.
 */
async function probePresence(session) {
  if (session.streams.size === 0) return false
  probeSequence += 1
  const id = probeSequence
  const answer = new Promise((resolve) => pendingProbes.set(id, resolve))
  const frame = `data: ${JSON.stringify({ type: 'probe', id })}\n\n`
  for (const stream of [...session.streams]) {
    try {
      stream.write(frame)
    } catch {
      session.streams.delete(stream)
    }
  }
  const pressed = await Promise.race([
    answer,
    new Promise((resolve) => setTimeout(() => resolve(false), 1500)),
  ])
  pendingProbes.delete(id)
  return pressed === true
}

/**
 * Close sessions whose app traffic AND reported input both stopped. Real
 * requests keep `lastSeen` fresh, so steady traffic never idles out; a tab that
 * only heartbeats still does.
 * @param {object} runtime - plugin runtime state.
 */
async function sweepIdle(runtime) {
  const claimsBefore = gate.pendingList().length
  gate.purgePending()
  if (gate.pendingList().length !== claimsBefore) broadcast(runtime)
  const limit = runtime.settings.idleMinutes * 60_000
  for (const session of [...gate.sessions.values()]) {
    const idle = () => Date.now() - Math.max(session.lastSeen, session.lastUserInputAt)
    if (idle() < limit) continue
    const pressed = await probePresence(session)
    if (pressed) continue
    if (idle() < limit) continue
    gate.closeSession(session, 'idle')
    console.log('[ui-port-mirror] session closed after idle:', session.id)
  }
}

/**
 * Record page errors reported by the injected presence script.
 * @param {import('node:http').IncomingMessage} req - the POST request.
 * @param {import('node:http').ServerResponse} res - the response.
 */
async function handleClientErrors(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-length': '0' }).end()
    return
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > 64 * 1024) break
    chunks.push(chunk)
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    parsed = undefined
  }
  const list = Array.isArray(parsed?.errors) ? parsed.errors.slice(0, 20) : []
  for (const item of list) {
    clientErrors.push({
      at: Date.now(),
      ip: String(req.socket.remoteAddress ?? ''),
      type: String(item?.type ?? '').slice(0, 40),
      message: String(item?.message ?? '').slice(0, 500),
      source: String(item?.source ?? '').slice(0, 200),
      line: Number(item?.line ?? 0),
      stack: String(item?.stack ?? '').slice(0, 800),
    })
    if (clientErrors.length > 50) clientErrors.shift()
  }
  json(res, 200, { ok: true, stored: list.length })
}

/** Forward one ordinary HTTP request to the real listener. */
function proxyRequest(req, res, target, mirrorOrigin, runtime, lan) {
  const lanPeer = !isLoopbackAddress(req.socket.remoteAddress)
  // A LAN client's authority cannot pass the real listener's trust fence, so
  // those requests speak as the listener itself.
  const rewritten = !isLoopbackHostHeader(req.headers.host)

  const headers = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.startsWith(':') || value === undefined || HOP_BY_HOP.has(key) || key === 'x-uipm-remote') continue
    headers[key] = value
  }
  // Only bodies the proxy rewrites (documents and API JSON it inspects) need to
  // be identity; everything else keeps the browser's encoding so the large
  // bundles arrive compressed.
  const destination = String(req.headers['sec-fetch-dest'] ?? '')
  const wantsIdentity = destination === 'document' || (req.url ?? '/') === '/' || (req.url ?? '').startsWith('/api')
  headers['accept-encoding'] = wantsIdentity ? 'identity' : String(req.headers['accept-encoding'] ?? 'identity')
  headers['x-uipm-remote'] = lanPeer ? 'lan' : 'local'
  if (rewritten) {
    headers.host = target.host
    if (headers.origin !== undefined) headers.origin = target.origin
    // Fetch metadata describes the browser's own origin; after the authority
    // rewrite it would look cross-site to the listener and be rejected.
    headers['sec-fetch-site'] = 'same-origin'
    // A LAN browser carries only the gate cookie. The DSH cookie belongs to the
    // proxy and never leaves it.
    delete headers.cookie
    if (lan?.upstreamCookie !== undefined) headers.cookie = lan.upstreamCookie
  }

  const upstream = http.request({
    host: target.hostname,
    port: target.port === '' ? 80 : Number(target.port),
    method: req.method,
    path: req.url ?? '/',
    headers,
  })

  let responded = false
  upstream.on('response', (upstreamRes) => {
    responded = true
    const status = upstreamRes.statusCode ?? 502
    if (rewritten && (req.url ?? '').startsWith('/api')) {
      noteTraffic({
        at: Date.now(),
        method: String(req.method ?? 'GET'),
        path: req.url ?? '/',
        status,
        origin: typeof req.headers.origin === 'string' ? req.headers.origin : null,
        secFetchSite: typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : null,
      })
    }
    const accept = String(req.headers.accept ?? '')
    const method = String(req.method ?? 'GET')
    // A browser navigation asks for text/html; curl and fetch send `*/*`. A 401
    // on any non-API GET is the index asking for its launch-token exchange.
    const isDocument = accept.includes('text/html') || accept === '' || accept === '*/*'
    const isApi = (req.url ?? '/').startsWith('/api')
    const hasToken = (req.url ?? '').includes('token=')
    const connection = resolved()
    const canExchange = tokenExchangeAvailable()

    if (status === 401 && isDocument && !isApi && !hasToken && (method === 'GET' || method === 'HEAD')) {
      upstreamRes.resume()
      if (rewritten) {
        // LAN sessions are admitted by the gate before proxying; reaching this
        // point means the upstream still refused, so offer the QR shell again.
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(shellPage())
        return
      }
      if (canExchange) {
        const requested = new URL(req.url ?? '/', mirrorOrigin).href
        let location
        try {
          location = tokenizedUrl(requested)
        } catch {
          location = undefined
        }
        if (location !== undefined) {
          res.writeHead(303, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
          res.end()
          return
        }
      }
    }

    const headersOut = {}
    for (const [key, value] of Object.entries(upstreamRes.headers)) {
      const name = key.toLowerCase()
      // HTTP/2 responses reject HTTP/1 connection-specific headers outright.
      if (value === undefined || name === 'connection' || name === 'transfer-encoding' || name === 'keep-alive' || name === 'upgrade' || name === 'proxy-connection') continue
      headersOut[key] = value
    }

    const type = String(upstreamRes.headers['content-type'] ?? '')
    if (type.startsWith('text/html') && (req.url ?? '').startsWith('/api')) {
      // The listener answered an API call with the application shell: the
      // proxy cookie was not accepted, so the client will fail to parse it.
      noteTraffic({ at: Date.now(), method: String(req.method ?? 'GET'), path: req.url ?? '/', status, html: true })
    }
    if (!type.startsWith('text/html')) {
      if (rewritten && (req.url ?? '').startsWith('/api')) {
        // An RPC can answer 200 with `result.ok === false`; keep the reason so
        // the traffic log explains browser-side failures.
        const seen = []
        let seenSize = 0
        upstreamRes.on('data', (chunk) => {
          if (seenSize >= 8192) return
          seen.push(chunk)
          seenSize += chunk.byteLength
        })
        upstreamRes.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(seen).toString('utf8'))
            const result = parsed?.result
            if (result?.ok === false) {
              noteTraffic({
                at: Date.now(),
                method: String(req.method ?? 'GET'),
                path: req.url ?? '/',
                status,
                origin: typeof req.headers.origin === 'string' ? req.headers.origin : null,
                secFetchSite: typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : null,
                rpcError: String(result.error?.code ?? result.error?.message ?? 'unknown'),
              })
            }
          } catch {
            // Not JSON (attachments, streams): nothing to add.
          }
        })
      }
      res.writeHead(status, headersOut)
      upstreamRes.pipe(res)
      return
    }

    const chunks = []
    let size = 0
    let overflow = false
    upstreamRes.on('data', (chunk) => {
      if (overflow) return
      size += chunk.byteLength
      if (size > MAX_HTML_BYTES) {
        overflow = true
        chunks.length = 0
        res.writeHead(status, headersOut)
        return
      }
      chunks.push(chunk)
    })
    upstreamRes.on('end', () => {
      if (overflow) return
      let body = rewriteHtml(Buffer.concat(chunks), target, mirrorOrigin)
      if (lanPeer) {
        // The page reports desensitized input so the Host can tell an idle tab
        // from one the user is still driving.
        // Inject before the app's module scripts: the script wraps WebSocket,
        // which only works if it runs first.
        const marker = body.toString('utf8').indexOf('<head>')
        const injected = marker === -1
          ? `<script src="/__mirror/assets/presence.js?v=10"></script>${body.toString('utf8')}`
          : body.toString('utf8').replace('<head>', `<head><script src="/__mirror/assets/presence.js?v=10"></script>`)
        body = Buffer.from(injected, 'utf8')
      }
      const rewrittenHeaders = { ...headersOut }
      delete rewrittenHeaders['content-encoding']
      rewrittenHeaders['content-length'] = String(body.byteLength)
      res.writeHead(status, rewrittenHeaders)
      res.end(body)
    })
    if (overflow) upstreamRes.pipe(res)
  })

  upstream.on('error', (error) => {
    if (responded || res.headersSent) {
      res.destroy()
      return
    }
    console.warn('[ui-port-mirror] upstream request failed:', error instanceof Error ? error.message : String(error))
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end(`UI port mirror: the real listener did not answer (${error instanceof Error ? error.message : String(error)})\n`)
  })

  req.on('aborted', () => upstream.destroy())
  req.pipe(upstream)
}

/** Context used to read the Connection service lazily: plugin load order does
 * not guarantee the service exists while `apply` runs. */
let hostContext
function resolved() {
  return hostContext?.get?.('connection')
}

/** QR ticket / session store for LAN access. */
let gate
/** Path that redeems a QR ticket. */
const UNLOCK_PATH = '/__mirror/unlock'
/** Claim polling; also where the approval hands the cookie over. */
const PENDING_PATH = '/__mirror/pending'
/** Remembered-device login. */
const REMEMBER_PATH = '/__mirror/remember'
/** Prefix of the public shell assets. */
const ASSET_PREFIX = '/__mirror/assets/'
/** One upstream DSH cookie, minted once with the process launch token. */
let upstreamCookiePromise
/** Origin the cached cookie promise was minted for. */
let upstreamCookieOrigin
/** Last upstream-cookie exchange result, for diagnosing LAN 502s. */
let lastMint = null

/**
 * Obtain (once) the DSH browser cookie the proxy uses on behalf of LAN clients.
 * @param {string} origin - real listener origin.
 * @returns the `dsh-auth-…=…` cookie pair, or undefined when unavailable.
 */
/**
 * The origin the Host is serving right now, when the service is reachable.
 * The captured origin can go stale if the Web server rebinds after plugin load.
 * @returns the live origin, or undefined when the service is unavailable.
 */
function liveOrigin() {
  try {
    const webServer = hostContext?.get?.('webServer')
    const origin = webServer?.getOrigin?.()
    return typeof origin === 'string' && origin !== '' ? origin : undefined
  } catch {
    return undefined
  }
}

/**
 * Ask the Host for a URL carrying the process launch token.
 * DSH 0.2 exposed `connection.authenticatedUrl`; since 0.3 the token provider
 * contributes its signed entry URL through the `webserver/entry-url` event.
 * @param {string} baseUrl - clean browser URL to authenticate.
 * @returns {string|undefined} the tokenized URL, or undefined when unavailable.
 */
function tokenizedUrl(baseUrl) {
  const connection = resolved()
  if (typeof connection?.authenticatedUrl === 'function') return connection.authenticatedUrl(baseUrl)
  const ctx = hostContext
  const webServer = ctx?.get?.('webServer')
  if (typeof ctx?.emit !== 'function' || webServer === undefined) return undefined
  const entries = []
  try {
    ctx.emit(webServer, 'webserver/entry-url', baseUrl, entries)
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (typeof entry?.url === 'string') return entry.url
  }
  return undefined
}

/** Whether a launch-token URL can be requested right now. */
function tokenExchangeAvailable() {
  if (typeof resolved()?.authenticatedUrl === 'function') return true
  return typeof hostContext?.emit === 'function' && hostContext?.get?.('webServer') !== undefined
}

function upstreamCookieFor(origin) {
  if (upstreamCookiePromise !== undefined && upstreamCookieOrigin === origin) return upstreamCookiePromise
  upstreamCookieOrigin = origin
  const attempt = (async () => {
    const connection = resolved()
    const target = new URL(origin)
    let path = '/'
    try {
      const authenticated = tokenizedUrl(`${origin}/`)
      if (authenticated === undefined) {
        lastMint = { at: Date.now(), status: 0, error: 'token provider unavailable' }
        return undefined
      }
      const tokenized = new URL(authenticated)
      path = `${tokenized.pathname}${tokenized.search}`
    } catch {
      path = '/'
    }
    return await new Promise((resolve) => {
      const request = http.request({
        host: target.hostname,
        port: target.port === '' ? 80 : Number(target.port),
        method: 'GET',
        path,
        headers: { host: target.host },
      }, (response) => {
        const lines = response.headers['set-cookie'] ?? []
        const pair = lines.map((line) => line.split(';')[0]).find((line) => line.startsWith('dsh-auth-'))
        lastMint = { at: Date.now(), status: response.statusCode ?? 0, cookie: pair !== undefined }
        response.resume()
        resolve(pair)
      })
      request.on('error', (error) => {
        lastMint = { at: Date.now(), status: 0, error: error instanceof Error ? error.message : String(error) }
        resolve(undefined)
      })
      request.end()
    })
  })()
  // Any failed attempt must clear the cache so the next request retries: an
  // early "connection unavailable" answer would otherwise be cached forever
  // and every LAN request would keep answering 502.
  upstreamCookiePromise = attempt.then((cookie) => {
    if (cookie === undefined) {
      upstreamCookiePromise = undefined
      upstreamCookieOrigin = undefined
    }
    return cookie
  })
  return upstreamCookiePromise
}

/** Serve one public shell asset. */
function serveAsset(name, res) {
  const source = SHELL_ASSETS.get(name)
  if (source === undefined) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found\n')
    return
  }
  res.writeHead(200, {
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(source)
}

/**
 * Claim one QR ticket. The claim waits for the desktop to approve it.
 * @param {import('node:http').IncomingMessage} req - unlock request.
 * @param {import('node:http').ServerResponse} res - its response.
 */
async function handleUnlock(req, res, secure, runtime) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end()
    return
  }
  const ip = req.socket.remoteAddress ?? ''
  let body
  try {
    body = JSON.parse(await readBody(req, 8 * 1024))
  } catch {
    json(res, 400, { error: 'body must be JSON' })
    return
  }
  const result = gate.redeem(body ?? {}, ip, secure, String(req.headers['user-agent'] ?? ''))
  if (result.pending === undefined) {
    const throttled = gate.noteFailure(ip)
    await new Promise((resolve) => setTimeout(resolve, FAILURE_DELAY_MS))
    json(res, throttled ? 429 : result.status, { error: throttled ? 'too many attempts; wait a minute' : result.error })
    return
  }
  gate.clearFailures(ip)
  json(res, 200, { pending: result.pending.id, expiresAt: result.pending.expiresAt })
  // A new claim must reach the desktop immediately, not on the next poll.
  if (runtime !== undefined) broadcast(runtime)
}

/**
 * Poll one claim from the device. The first poll after approval sets the cookie.
 * @param {import('node:http').IncomingMessage} req - poll request.
 * @param {import('node:http').ServerResponse} res - response.
 */
function handlePendingPoll(req, res) {
  const url = new URL(req.url ?? '/', 'http://mirror.invalid')
  const payload = gate.pollPending(url.searchParams.get('id') ?? '')
  if (payload === undefined) {
    json(res, 404, { error: 'unknown claim' })
    return
  }
  if (payload.cookie !== undefined) {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': payload.cookie,
    })
    res.end(JSON.stringify({ status: payload.status, remember: payload.remember }))
    return
  }
  json(res, 200, payload)
}

/**
 * Redeem a remembered device.
 * @param {import('node:http').IncomingMessage} req - request.
 * @param {import('node:http').ServerResponse} res - response.
 */
async function handleRemember(req, res, secure) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end()
    return
  }
  const ip = req.socket.remoteAddress ?? ''
  let body
  try {
    body = JSON.parse(await readBody(req, 4 * 1024))
  } catch {
    json(res, 400, { error: 'body must be JSON' })
    return
  }
  const result = gate.remember(body?.secret, body?.at, ip, secure)
  if (result === undefined) {
    const throttled = gate.noteFailure(ip)
    await new Promise((resolve) => setTimeout(resolve, FAILURE_DELAY_MS))
    json(res, throttled ? 429 : 401, { error: 'device not remembered' })
    return
  }
  gate.clearFailures(ip)
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'set-cookie': result.cookie,
  })
  res.end(JSON.stringify({ ok: true }))
}

/**
 * Serve one mirror request: LAN peers pass the gate first, then everything is
 * proxied to the real listener.
 * @param {import('node:http').IncomingMessage} req - incoming request.
 * @param {import('node:http').ServerResponse} res - response.
 * @param {URL} target - real listener origin.
 * @param {string} mirrorOrigin - URL of this mirror.
 * @param {object} runtime - plugin runtime state.
 */
async function serveRequest(req, res, target, mirrorOrigin, runtime, secure) {
  const live = liveOrigin()
  if (live !== undefined) target = new URL(live)
  const lanPeer = !isLoopbackAddress(req.socket.remoteAddress)
  if (!lanPeer) {
    proxyRequest(req, res, target, mirrorOrigin, runtime, undefined)
    return
  }
  // LAN traffic belongs on the TLS listener; the plain one only redirects there.
  if (secure !== true && mirror?.https === true) {
    const hostname = String(req.headers.host ?? '').replace(/:\d+$/, '')
    res.writeHead(308, {
      location: `https://${hostname}:${String(runtime.settings.httpsPort)}${req.url ?? '/'}`,
      'cache-control': 'no-store',
    })
    res.end()
    return
  }
  const url = new URL(req.url ?? '/', 'http://mirror.invalid')
  if (url.pathname === '/__mirror/diag') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(diagPage())
    return
  }
  if (url.pathname === '/__mirror/errors') {
    await handleClientErrors(req, res)
    return
  }
  if (url.pathname === UNLOCK_PATH) {
    await handleUnlock(req, res, secure === true, runtime)
    return
  }
  if (url.pathname === PENDING_PATH) {
    handlePendingPoll(req, res)
    return
  }
  if (url.pathname === REMEMBER_PATH) {
    await handleRemember(req, res, secure === true)
    return
  }
  if (url.pathname.startsWith(ASSET_PREFIX)) {
    serveAsset(url.pathname.slice(ASSET_PREFIX.length), res)
    return
  }
  if (url.pathname === PRESENCE_PATH) {
    await handlePresence(req, res)
    return
  }
  const session = gate.sessionFrom(req)
  if (session === undefined) {
    // Only a real navigation may see the QR shell. Scripts, styles, JSON and
    // API calls must fail loudly: serving them the shell makes a browser
    // execute HTML as JavaScript (SyntaxError) and hides the real cause.
    const destination = String(req.headers['sec-fetch-dest'] ?? '')
    const accept = String(req.headers.accept ?? '')
    const wantsDocument = destination === 'document' || (destination === '' && accept.includes('text/html'))
    if ((req.method === 'GET' || req.method === 'HEAD') && wantsDocument) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      res.end(shellPage())
      return
    }
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end('{"error":"unauthorized"}\n')
    return
  }
  const upstreamCookie = await upstreamCookieFor(target.origin)
  if (upstreamCookie === undefined) {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('代理还没拿到 DSH 会话，请稍后重试\n')
    return
  }
  proxyRequest(req, res, target, mirrorOrigin, runtime, { session, upstreamCookie })
}

/**
 * Serve one WebSocket upgrade: LAN peers need a live gate session, and the
 * proxy substitutes its own upstream cookie.
 * @param {import('node:http').IncomingMessage} req - upgrade request.
 * @param {import('node:stream').Duplex} socket - client socket.
 * @param {Buffer} head - bytes read past the headers.
 * @param {URL} target - real listener origin.
 */
async function serveUpgrade(req, socket, head, target, secure, runtime) {
  const live = liveOrigin()
  if (live !== undefined) target = new URL(live)
  const lanPeer = !isLoopbackAddress(req.socket.remoteAddress)
  if (!lanPeer) {
    proxyUpgrade(req, socket, head, target, undefined)
    return
  }
  if (secure !== true && mirror?.https === true) {
    // A WebSocket cannot be redirected; the page on TLS always dials wss.
    socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    return
  }
  if (gate.sessionFrom(req) === undefined) {
    noteTraffic({ at: Date.now(), method: 'UPGRADE', path: req.url ?? '/', status: 401, origin: null, secFetchSite: null })
    socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    return
  }
  const upstreamCookie = await upstreamCookieFor(target.origin)
  if (upstreamCookie === undefined) {
    noteTraffic({ at: Date.now(), method: 'UPGRADE', path: req.url ?? '/', status: 502, origin: null, secFetchSite: null })
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    return
  }
  const maximum = runtime?.settings?.maxWsTunnels ?? DEFAULTS.maxWsTunnels
  if (activeTunnels >= maximum) {
    noteTraffic({ at: Date.now(), method: 'UPGRADE', path: req.url ?? '/', status: 503, origin: null, secFetchSite: null })
    socket.end('HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    return
  }
  noteTraffic({ at: Date.now(), method: 'UPGRADE', path: req.url ?? '/', status: 101, origin: typeof req.headers.origin === 'string' ? req.headers.origin : null, secFetchSite: typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : null })
  activeTunnels += 1
  socket.once('close', () => { activeTunnels = Math.max(0, activeTunnels - 1) })
  proxyUpgrade(req, socket, head, target, { upstreamCookie })
}

/** Forward one WebSocket upgrade to the real listener. */
function proxyUpgrade(req, socket, head, target, lan) {
  const rewritten = !isLoopbackHostHeader(req.headers.host)
  const headers = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.startsWith(':') || value === undefined || key === 'x-uipm-remote') continue
    headers[key] = value
  }
  if (rewritten) {
    headers.host = target.host
    if (headers.origin !== undefined) headers.origin = target.origin
    delete headers.cookie
    if (lan?.upstreamCookie !== undefined) headers.cookie = lan.upstreamCookie
  }

  const upstream = http.request({
    host: target.hostname,
    port: target.port === '' ? 80 : Number(target.port),
    method: req.method,
    path: req.url ?? '/',
    headers,
  })

  upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
    const opened = Date.now()
    const lines = [`HTTP/1.1 101 ${upstreamRes.statusMessage ?? 'Switching Protocols'}`]
    for (let index = 0; index < upstreamRes.rawHeaders.length; index += 2) {
      lines.push(`${upstreamRes.rawHeaders[index]}: ${upstreamRes.rawHeaders[index + 1]}`)
    }
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head.length > 0) upstreamSocket.write(head)
    if (upstreamHead.length > 0) socket.write(upstreamHead)
    upstreamSocket.pipe(socket)
    socket.pipe(upstreamSocket)
    const close = (side, hadError) => {
      noteTraffic({
        at: Date.now(),
        method: 'WS-CLOSE',
        path: req.url ?? '/',
        status: 101,
        side,
        hadError: hadError === true,
        ms: Date.now() - opened,
      })
    }
    const destroy = () => {
      upstreamSocket.destroy()
      socket.destroy()
    }
    upstreamSocket.on('error', (error) => {
      noteTraffic({ at: Date.now(), method: 'WS-ERR', path: req.url ?? '/', status: 0, side: 'upstream', message: String(error?.message ?? error), ms: Date.now() - opened })
      destroy()
    })
    socket.on('error', (error) => {
      noteTraffic({ at: Date.now(), method: 'WS-ERR', path: req.url ?? '/', status: 0, side: 'client', message: String(error?.message ?? error), ms: Date.now() - opened })
      destroy()
    })
    upstreamSocket.on('close', (hadError) => { close('upstream', hadError); destroy() })
    socket.on('close', (hadError) => { close('client', hadError); destroy() })
  })

  upstream.on('response', (upstreamRes) => {
    // The real listener refused the upgrade (403/404): relay its answer verbatim.
    const lines = [`HTTP/1.1 ${String(upstreamRes.statusCode)} ${upstreamRes.statusMessage ?? ''}`]
    for (let index = 0; index < upstreamRes.rawHeaders.length; index += 2) {
      lines.push(`${upstreamRes.rawHeaders[index]}: ${upstreamRes.rawHeaders[index + 1]}`)
    }
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    upstreamRes.pipe(socket)
  })

  upstream.on('error', () => socket.destroy())
  upstream.end()
}

/** Test one bind, returning the error message when it fails. */
async function listen(server, host, port) {
  return new Promise((resolve) => {
    const onError = (error) => {
      server.off('listening', onListening)
      resolve(error instanceof Error ? error : new Error(String(error)))
    }
    const onListening = () => {
      server.off('error', onError)
      resolve(undefined)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

/** Stop every mirror listener and release the ports. */
async function stopMirror(reason) {
  const current = mirror
  mirror = undefined
  if (current === undefined) return
  for (const socket of current.sockets) socket.destroy()
  current.sockets.clear()
  activeTunnels = 0
  await Promise.all(current.servers.map((server) => new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections?.()
    setTimeout(resolve, 1500).unref?.()
  })))
  console.log(`[ui-port-mirror] listeners stopped (${reason})`)
}

/**
 * Build one listener (plain or TLS) that shares the request pipeline.
 * @returns the http/https server.
 */
function makeListener(tls, sockets, target, mirrorOrigin, runtime) {
  const secure = tls !== undefined
  const handler = (req, res) => {
    void serveRequest(req, res, target, mirrorOrigin, runtime, secure).catch((error) => {
      console.warn('[ui-port-mirror] request failed:', error instanceof Error ? error.message : String(error))
      if (!res.headersSent) res.writeHead(500).end()
    })
  }
  let server
  if (secure) {
    // HTTP/2 multiplexing is required here: the app keeps several long-lived
    // event streams open, and an HTTP/1.1 browser allows only six connections
    // per host, so every other request waits until one of them ends.
    // `allowHTTP1` keeps plain HTTP/1.1 clients (and WebSocket upgrades)
    // working, and Node's compatibility layer maps h2 streams onto the same
    // request/response objects the proxy already handles.
    server = http2.createSecureServer({ key: tls.key, cert: tls.cert, allowHTTP1: true })
    server.on('request', handler)
    server.on('sessionError', () => undefined)
  } else {
    server = http.createServer(handler)
  }
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => {
    void serveUpgrade(req, socket, head, target, secure, runtime).catch((error) => {
      console.warn('[ui-port-mirror] upgrade failed:', error instanceof Error ? error.message : String(error))
      socket.destroy()
    })
  })
  server.on('clientError', (_error, socket) => socket.destroy())
  return server
}

/**
 * Start the mirror for one validated settings object: the plain listener always,
 * plus a TLS listener whenever the bind address is not loopback.
 * @returns the new runtime state.
 */
async function startMirror(runtime, origin) {
  const { host, port, httpsPort } = runtime.settings
  const target = new URL(origin)
  const lan = !isLoopback(host)
  const mirrorOrigin = `http://${urlHost(host)}:${String(port)}`
  const sockets = new Set()
  const servers = []

  const plain = makeListener(undefined, sockets, target, mirrorOrigin, runtime)
  const plainFailure = await listen(plain, host, port)
  if (plainFailure !== undefined) {
    plain.close()
    runtime.listening = false
    runtime.error = plainFailure.code === 'EADDRINUSE'
      ? `port ${String(port)} is already in use; pick another port`
      : plainFailure.message
    return runtime
  }
  servers.push(plain)

  let httpsError
  runtime.tlsSource = undefined
  if (lan) {
    try {
      const material = ensureCertificate(join(dirname(stateFile()), 'dsh-ui-port-mirror', 'tls'), certificateAddresses(), {
        certFile: runtime.settings.tlsCertFile,
        keyFile: runtime.settings.tlsKeyFile,
      })
      runtime.tlsSource = material.source
      // Generated certificates are self-signed: browsers treat the page as a
      // certificate-error origin and drop Secure cookies, so never mark them.
      gate.secureCookies = material.source === 'files'
      const secure = makeListener(material, sockets, target, mirrorOrigin, runtime)
      const secureFailure = await listen(secure, host, httpsPort)
      if (secureFailure !== undefined) {
        secure.close()
        httpsError = secureFailure.code === 'EADDRINUSE'
          ? `HTTPS port ${String(httpsPort)} is already in use; pick another one`
          : secureFailure.message
      } else {
        servers.push(secure)
      }
    } catch (error) {
      httpsError = `certificate unavailable: ${error instanceof Error ? error.message : String(error)}`
      console.warn('[ui-port-mirror]', httpsError)
    }
  }

  mirror = { servers, sockets, port, host, https: servers.length > 1 }
  runtime.listening = true
  runtime.error = undefined
  runtime.httpsError = httpsError
  // A LAN client's very first request must not pay for the proxy's DSH cookie
  // exchange: warm it now so the first page load is served like any other.
  void upstreamCookieFor(target.origin).catch(() => undefined)
  console.log(`[ui-port-mirror] listening on ${mirrorOrigin}/ (lan=${String(lan)}, tls=${String(servers.length > 1)}) -> ${origin}`)
  return runtime
}

/**
 * Apply one settings change, restarting the listener when it is affected.
 * @param runtime - mutable runtime state.
 * @param next - validated settings.
 * @param origin - the real listener origin.
 */
function applySettings(runtime, next, origin) {
  restartChain = restartChain.then(async () => {
    const changed = next.enabled !== runtime.settings.enabled
      || next.port !== runtime.settings.port
      || next.httpsPort !== runtime.settings.httpsPort
      || next.host !== runtime.settings.host
      || next.tlsCertFile !== runtime.settings.tlsCertFile
      || next.tlsKeyFile !== runtime.settings.tlsKeyFile
    runtime.settings = next
    if (!changed) return
    await stopMirror('settings changed')
    // Any listener change invalidates old LAN sessions and the pending ticket:
    // turning the mirror off, back on, or moving it must not resurrect access.
    gate.revoke(next.enabled ? 'restarted' : 'disabled')
    persistDevices()
    if (next.enabled) {
      await startMirror(runtime, origin)
    } else {
      runtime.listening = false
      runtime.error = undefined
    }
    broadcast(runtime)
  }).catch((error) => {
    runtime.error = error instanceof Error ? error.message : String(error)
    console.warn('[ui-port-mirror] apply failed:', runtime.error)
    broadcast(runtime)
  })
  return restartChain
}

/**
 * Register the mirror listener, its control endpoints, and the Settings policy.
 * @param ctx - Host context with the web server.
 * @param config - bundle row config.
 */
export function apply(ctx, config) {
  const { settings: defaults, problems } = normalize(config ?? {})
  const persisted = normalize({ ...defaults, ...readPersisted() })
  const runtime = {
    baseline: { ...defaults },
    settings: persisted.settings,
    listening: false,
    error: problems.length > 0 ? problems.join('; ') : undefined,
  }
  const token = randomUUID()
  const origin = (() => {
    try {
      return ctx.webServer.getOrigin()
    } catch {
      return undefined
    }
  })()
  if (origin === undefined) {
    console.warn('[ui-port-mirror] the web listener has no origin yet; the mirror stays idle')
    return
  }
  hostContext = ctx
  gate = new LanGate(readDevices())

  const route = (path, handler) => ctx.effect(
    // DSH 0.3 made every route require an authenticated peer by default; these
    // settings routes carry their own loopback / header checks instead.
    () => ctx.webServer.register({ kind: 'exact', path, handler, auth: 'anonymous' }),
    `ui-port-mirror: ${path}`,
  )

  route(STATE_PATH, (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    json(res, 200, describe(runtime, { includeLink: req.headers['x-uipm-remote'] !== 'lan' }))
  })

  /**
   * Settings-only endpoints below: they mint tickets and revoke sessions, so a
   * LAN peer must never reach them.
   */
  const settingsOnly = (req, res) => {
    if (req.headers['x-uipm-remote'] === 'lan' || !isLoopbackAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('loopback only\n')
      return false
    }
    return true
  }

  route('/ui-port-mirror/client-errors', (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    if (!settingsOnly(req, res)) return
    json(res, 200, { errors: clientErrors.slice(-40) })
  })

  route('/ui-port-mirror/traffic', (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    if (!settingsOnly(req, res)) return
    json(res, 200, { traffic: trafficLog.slice(-60) })
  })

  route('/ui-port-mirror/ticket', (req, res) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    if (!settingsOnly(req, res)) return
    const ticket = req.method === 'POST' ? gate.issueTicket() : gate.currentTicket()
    if (req.method === 'POST') broadcast(runtime)
    // State fields first: the Settings page applies this payload as the whole
    // state, so a bare { ticket } used to make the panel look stopped.
    json(res, 200, { ...describe(runtime), ticket: ticket.value, expiresAt: ticket.expiresAt })
  })

  route('/ui-port-mirror/pair-link', (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    if (!settingsOnly(req, res)) return
    const lanUrl = lanUrlFor(runtime.settings.host, runtime.settings.httpsPort)
    if (lanUrl === undefined) {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('先把监听 IP 设成 0.0.0.0 或本机局域网地址\n')
      return
    }
    const ticket = gate.currentTicket()
    json(res, 200, { url: `${lanUrl}#t=${ticket.value}`, expiresAt: ticket.expiresAt })
  })

  route('/ui-port-mirror/qr.svg', (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    if (!settingsOnly(req, res)) return
    const lanUrl = lanUrlFor(runtime.settings.host, runtime.settings.httpsPort)
    if (lanUrl === undefined) {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('先把监听 IP 设成 0.0.0.0 或本机局域网地址\n')
      return
    }
    const ticket = gate.currentTicket()
    res.writeHead(200, {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(qrSvg(`${lanUrl}#t=${ticket.value}`))
  })

  route('/ui-port-mirror/revoke', (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    if (!settingsOnly(req, res)) return
    const requestOrigin = req.headers.origin
    if (requestOrigin !== undefined && requestOrigin !== origin && requestOrigin !== 'dsh-app://app') {
      res.writeHead(403).end()
      return
    }
    if (req.headers['x-dsh-ui-port-mirror'] !== token) {
      res.writeHead(403).end()
      return
    }
    const revoked = gate.revoke()
    persistDevices()
    broadcast(runtime)
    json(res, 200, { ok: true, revoked, ...describe(runtime) })
  })

  route('/ui-port-mirror/pending', (req, res) => {
    if (!settingsOnly(req, res)) return
    if (req.method === 'GET') {
      json(res, 200, {
        pending: gate.pendingList(),
        devices: gate.deviceRecords().map((device) => ({
          id: device.id,
          label: device.label,
          at: device.at,
          createdAt: device.createdAt,
          lastSeen: device.lastSeen,
        })),
        ...describe(runtime),
      })
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const requestOrigin = req.headers.origin
    if (requestOrigin !== undefined && requestOrigin !== origin && requestOrigin !== 'dsh-app://app') {
      res.writeHead(403).end()
      return
    }
    if (req.headers['x-dsh-ui-port-mirror'] !== token) {
      res.writeHead(403).end()
      return
    }
    readBody(req, 8 * 1024).then((text) => {
      let body
      try {
        body = text === '' ? {} : JSON.parse(text)
      } catch {
        json(res, 400, { error: 'body must be JSON' })
        return
      }
      if (typeof body?.id !== 'string') {
        json(res, 400, { error: 'id is required' })
        return
      }
      const approved = body.approve !== false
      const decided = gate.decide(body.id, approved, body.remember === true)
      if (!decided) {
        json(res, 409, { error: 'claim already settled or expired' })
        return
      }
      if (approved && body.remember === true) persistDevices()
      broadcast(runtime)
      json(res, 200, { ok: true, pending: gate.pendingList(), ...describe(runtime) })
    }, (error) => {
      json(res, 400, { error: error instanceof Error ? error.message : String(error) })
      req.destroy()
    })
  })

  route(TOKEN_PATH, (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    json(res, 200, { token })
  })

  route(CONFIG_PATH, (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const requestOrigin = req.headers.origin
    if (requestOrigin !== undefined && requestOrigin !== origin && requestOrigin !== 'dsh-app://app') {
      res.writeHead(403).end()
      return
    }
    if (req.headers['x-dsh-ui-port-mirror'] !== token) {
      res.writeHead(403).end()
      return
    }
    readBody(req, MAX_CONFIG_BYTES).then(async (text) => {
      let patch
      try {
        patch = text === '' ? {} : JSON.parse(text)
      } catch {
        json(res, 400, { error: 'body is not valid JSON' })
        return
      }
      if (patch === null || typeof patch !== 'object') {
        json(res, 400, { error: 'body must be a JSON object' })
        return
      }
      const { settings: next, problems: invalid } = normalize({ ...runtime.settings, ...patch })
      if (invalid.length > 0) {
        json(res, 400, { error: invalid.join('; ') })
        return
      }
      persist(next)
      await applySettings(runtime, next, origin)
      json(res, 200, describe(runtime))
    }, (error) => {
      json(res, 400, { error: error instanceof Error ? error.message : String(error) })
      req.destroy()
    })
  })

  route(EVENTS_PATH, (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(`retry: 2000\ndata: ${JSON.stringify(describe(runtime))}\n\n`)
    subscribers.add(res)
    // Comment frames keep an idle proxy or browser from dropping the stream.
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n')
      } catch {
        clearInterval(heartbeat)
        subscribers.delete(res)
      }
    }, 25000)
    heartbeat.unref?.()
    const release = () => {
      clearInterval(heartbeat)
      subscribers.delete(res)
    }
    req.on('close', release)
    res.on('close', release)
    res.on('error', release)
  })

  ctx.effect(() => {
    const timer = setInterval(() => {
      void sweepIdle(runtime).catch(() => {})
    }, 20000)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'ui-port-mirror: idle sweeper')

  ctx.effect(() => {
    if (runtime.settings.enabled) void restartChain.then(() => startMirror(runtime, origin))
    return () => {
      void stopMirror('plugin disposed')
      for (const response of [...subscribers]) {
        try {
          response.end()
        } catch {
          // Already closed.
        }
      }
      subscribers.clear()
    }
  }, 'ui-port-mirror: listener')

  // Start once the current chain settles so the first activation never races a
  // Settings write that arrives immediately after install.
  void applySettings(runtime, runtime.settings, origin)
}







