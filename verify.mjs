/**
 * End-to-end check for the UI port mirror, run from a normal shell.
 *
 * Flow: state endpoint on the real GUI -> mirror root (token redirect) ->
 * cookie -> mirrored index -> WebSocket upgrade on the mirror.
 *
 * Usage: node verify.mjs [mirrorPort]
 */
import http from 'node:http'
import { randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:10566'
const MIRROR_PORT = Number(process.argv[2] ?? 8081)
const MIRROR = `http://127.0.0.1:${MIRROR_PORT}`

/** @param {unknown} value */
function show(value) {
  return JSON.stringify(value)
}

async function readState() {
  const response = await fetch(`${REAL}/ui-port-mirror/state`, { cache: 'no-store' })
  const text = await response.text()
  console.log(`state  ${response.status} ${text.slice(0, 400)}`)
  if (!response.ok) throw new Error('state endpoint is not answering')
  return JSON.parse(text)
}

/** Pull the DSH browser cookie out of a Set-Cookie header. */
function cookieOf(response) {
  const header = response.headers.getSetCookie?.() ?? []
  const raw = header.length > 0 ? header : [response.headers.get('set-cookie') ?? '']
  for (const line of raw) {
    const first = line.split(';')[0]
    if (first.startsWith('__Host-') || /^[^=]+=v\d+\./.test(first)) return first
  }
  return undefined
}

async function mirrorFlow() {
  const first = await fetch(`${MIRROR}/`, { redirect: 'manual' })
  const location = first.headers.get('location')
  console.log(`mirror /          ${first.status} location=${location}`)
  if (first.status !== 303 || location === null) throw new Error('mirror root did not redirect to the token exchange')
  if (!location.includes('token=')) throw new Error('redirect target carries no token')

  const exchange = await fetch(location, { redirect: 'manual' })
  const cookie = cookieOf(exchange)
  console.log(`token exchange    ${exchange.status} location=${exchange.headers.get('location')} cookie=${cookie === undefined ? 'none' : 'yes'}`)
  if (exchange.status !== 303 || cookie === undefined) throw new Error('token exchange did not mint a cookie')

  const page = await fetch(`${MIRROR}/`, { redirect: 'manual', headers: { cookie } })
  const html = await page.text()
  console.log(`mirrored index    ${page.status} bytes=${html.length}`)
  console.log(`  contains ${REAL}: ${html.includes(REAL)}`)
  console.log(`  contains ${MIRROR}: ${html.includes(MIRROR)}`)
  console.log(`  script tags: ${(html.match(/<script/g) ?? []).length}`)
  if (page.status !== 200) throw new Error('mirrored index is not served')

  const api = await fetch(`${MIRROR}/api/remote.mux`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, 'content-type': 'application/json', origin: MIRROR },
    body: '{}',
  })
  console.log(`mirror /api POST  ${api.status} (401/404 means the cookie was rejected)`)

  await websocketProbe(cookie)
  return { html, cookie }
}

function websocketProbe(cookie) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port: MIRROR_PORT,
      path: '/api/remote.mux',
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        origin: MIRROR,
        cookie,
      },
    })
    const timer = setTimeout(() => {
      request.destroy()
      reject(new Error('websocket probe timed out'))
    }, 8000)
    request.on('upgrade', (response, socket) => {
      clearTimeout(timer)
      console.log(`mirror WS upgrade ${response.statusCode}`)
      socket.destroy()
      resolve()
    })
    request.on('response', (response) => {
      clearTimeout(timer)
      console.log(`mirror WS refused ${response.statusCode}`)
      response.resume()
      resolve()
    })
    request.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    request.end()
  })
}

const state = await readState()
console.log(`state: ${show({ enabled: state.enabled, port: state.port, listening: state.listening, url: state.url, error: state.error })}`)
if (state.listening !== true) {
  console.log('mirror is not listening; skip the proxy flow')
  process.exit(0)
}
await mirrorFlow()
console.log('OK')
