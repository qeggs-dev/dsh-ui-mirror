/** Verify the LAN WebSocket tunnel cap: with max=1 the second upgrade is refused. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import https from 'node:https'
import { createHash, randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:7406'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (value) => createHash('sha256').update(value).digest('base64url')

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
const config = await fetch(`${REAL}/ui-port-mirror/config`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: JSON.stringify({ maxWsTunnels: 1 }),
})
console.log('config ->', config.status, (await config.json()).ws)

const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
const ticket = new URL(link.url).hash.replace('#t=', '')
const nonce = randomBytes(12).toString('base64url')
const claim = await (await fetch(`${MIRROR}/__mirror/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'ws-cap' },
  body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
})).json()
await fetch(`${REAL}/ui-port-mirror/pending`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: JSON.stringify({ id: claim.pending, approve: true, remember: false }),
})
const poll = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(claim.pending)}`)
const cookie = (poll.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))

function open() {
  return new Promise((resolve) => {
    const request = https.request({
      host: LAN, port: 8443, path: '/api/remote.mux', rejectUnauthorized: false,
      headers: {
        connection: 'Upgrade', upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        origin: MIRROR, cookie,
      },
    })
    request.on('upgrade', (response, socket) => { socket.on('error', () => {}); resolve({ status: response.statusCode, socket }) })
    request.on('response', (response) => { response.resume(); resolve({ status: response.statusCode }) })
    request.on('error', (error) => resolve({ status: `error ${error.message}` }))
    request.end()
  })
}

const first = await open()
console.log('first tunnel', first.status)
const state1 = await (await fetch(`${REAL}/ui-port-mirror/state`)).json()
console.log('active after first', state1.ws)

const second = await open()
console.log('second tunnel', second.status)
if (second.socket) second.socket.destroy()
if (first.socket) first.socket.destroy()

await new Promise((r) => setTimeout(r, 300))
const state2 = await (await fetch(`${REAL}/ui-port-mirror/state`)).json()
console.log('active after close', state2.ws)

const restore = await fetch(`${REAL}/ui-port-mirror/config`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: JSON.stringify({ maxWsTunnels: 8 }),
})
console.log('restore ->', restore.status, (await restore.json()).ws)
