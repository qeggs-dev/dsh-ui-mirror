/**
 * Verify the LAN gate over self-signed TLS with desktop approval:
 * HTTP→HTTPS redirect, QR ticket, claim + approve, Secure cookie, WSS, revoke.
 */
import http from 'node:http'
import https from 'node:https'
import { createHash, randomBytes } from 'node:crypto'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:3340'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const PLAIN = `http://${LAN}:8081`
const MIRROR = `https://${LAN}:8443`
const SHELL_MARK = '连接 DSH'

const b64 = (value) => createHash('sha256').update(value).digest('base64url')
const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token

async function config(patch) {
  const response = await fetch(`${REAL}/ui-port-mirror/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(patch),
  })
  const body = await response.json()
  console.log('config', JSON.stringify(patch), '->', response.status, JSON.stringify({ listening: body.listening, tls: body.tls }))
  return body
}

async function decide(body) {
  const response = await fetch(`${REAL}/ui-port-mirror/pending`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(body),
  })
  return response.status
}

function sessionCookie(response) {
  const lines = response.headers.getSetCookie?.() ?? []
  return lines.map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))
}

/** Scan a ticket, approve it as the desktop would, and return the device cookie. */
async function unlock(value, override) {
  const nonce = randomBytes(12).toString('base64url')
  const started = Date.now()
  const claimResponse = await fetch(`${MIRROR}/__mirror/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'verify-gate' },
    body: JSON.stringify({ ticketHash: b64(value), nonce, proof: b64(`${override ?? value}|${nonce}`) }),
  })
  if (claimResponse.status !== 200) {
    const failed = { status: claimResponse.status, elapsed: Date.now() - started, cookie: undefined, secure: false }
    await claimResponse.text()
    return failed
  }
  const claim = await claimResponse.json()
  const approved = await decide({ id: claim.pending, approve: true, remember: false })
  const poll = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(claim.pending)}`)
  const body = await poll.json().catch(() => ({}))
  const setCookie = String(poll.headers.get('set-cookie') ?? '')
  const cookie = sessionCookie(poll)
  return {
    status: poll.status,
    elapsed: Date.now() - started,
    cookie,
    secure: setCookie.includes('Secure'),
    approved,
    claimStatus: body.status,
  }
}

const state = { cookie: undefined }

function upgrade() {
  return new Promise((resolve) => {
    const request = https.request({
      host: LAN, port: 8443, path: '/api/remote.mux', rejectUnauthorized: false,
      headers: {
        connection: 'Upgrade', upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        origin: MIRROR, cookie: state.cookie,
      },
    })
    request.on('upgrade', (response, socket) => { socket.destroy(); resolve(response.statusCode) })
    request.on('response', (response) => { response.resume(); resolve(response.statusCode) })
    request.on('error', (error) => resolve(`error ${error.message}`))
    request.end()
  })
}

await config({ enabled: true })
await config({ host: '0.0.0.0' })

const plain = await fetch(`${PLAIN}/`, { redirect: 'manual' })
console.log(`plain LAN: ${plain.status} -> ${plain.headers.get('location')} (expect 308 to https)`)

const anonymous = await fetch(`${MIRROR}/`)
const anonymousHtml = await anonymous.text()
console.log(`HTTPS anonymous: ${anonymous.status} shell=${anonymousHtml.includes(SHELL_MARK)}`)

const wrong = await unlock('not-a-ticket')
console.log(`wrong ticket: ${wrong.status} in ${wrong.elapsed}ms (expect 401)`)

const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
console.log(`pair link: https=${String(link.url).startsWith('https://')} hasTicket=${String(link.url).includes('#t=')}`)

const current = await (await fetch(`${REAL}/ui-port-mirror/ticket`)).json()
const first = await unlock(current.ticket)
state.cookie = first.cookie
console.log(`scan+approve: ${first.status} claim=${first.claimStatus} cookie=${first.cookie !== undefined} secure=${first.secure}`)

const replay = await unlock(current.ticket)
console.log(`replay: ${replay.status} (expect 401)`)

const page = await fetch(`${MIRROR}/`, { headers: { cookie: first.cookie } })
const html = await page.text()
console.log(`HTTPS index: ${page.status} bytes=${html.length}`)

const api = await fetch(`${MIRROR}/api/remote.mux`, {
  method: 'POST',
  headers: { cookie: first.cookie, origin: MIRROR, 'content-type': 'application/json' },
  body: '{}',
})
console.log(`HTTPS /api: ${api.status} (403 = rejected, 404 = authenticated)`)

console.log(`WSS upgrade: ${await upgrade()}`)

// Destructive: the revoke endpoint forgets every remembered device. Never run
// that against the live profile; opt in only on a throwaway profile.
if (process.env.UIPM_TEST_ALLOW_DESTRUCTIVE === '1') {
  const revoke = await fetch(`${REAL}/ui-port-mirror/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: '{}',
  })
  const revokedBody = await revoke.json()
  console.log(`revoke: ${revoke.status} revoked=${revokedBody.revoked} forgotten=${revokedBody.forgotten}`)

  const after = await fetch(`${MIRROR}/`, { headers: { cookie: first.cookie } })
  console.log(`after revoke: ${after.status} shell=${(await after.text()).includes(SHELL_MARK)}`)
} else {
  console.log('revoke: skipped (destructive to remembered devices; set UIPM_TEST_ALLOW_DESTRUCTIVE=1 on a throwaway profile)')
}

const loopback = await fetch('http://127.0.0.1:8081/', { redirect: 'manual' })
console.log(`loopback: ${loopback.status} (303 token exchange expected)`)

