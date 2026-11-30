/** Probe the mirror mux WebSocket with a session cookie: open $events and log frames. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import https from 'node:https'
import { createHash, randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:14641'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (v) => createHash('sha256').update(v).digest('base64url')

async function sessionCookie() {
  const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
  const ticket = new URL(link.url).hash.replace('#t=', '')
  const nonce = randomBytes(12).toString('base64url')
  const claim = await (await fetch(`${MIRROR}/__mirror/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'ws-probe' },
    body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
  })).json()
  const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
  await fetch(`${REAL}/ui-port-mirror/pending`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify({ id: claim.pending, approve: true, remember: false }),
  })
  const poll = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(claim.pending)}`)
  return (poll.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))
}

function maskFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const mask = randomBytes(4)
  const header = payload.length < 126
    ? Buffer.from([0x81, 0x80 | payload.length])
    : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
  const body = Buffer.alloc(payload.length)
  for (let i = 0; i < payload.length; i += 1) body[i] = payload[i] ^ mask[i % 4]
  return Buffer.concat([header, mask, body])
}

const cookie = await sessionCookie()
console.log('cookie:', cookie !== undefined)

const socket = await new Promise((resolve, reject) => {
  const request = https.request({
    host: LAN, port: 8443, path: '/api/remote.mux', rejectUnauthorized: false,
    headers: {
      connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': randomBytes(16).toString('base64'),
      origin: MIRROR, cookie,
    },
  })
  request.on('upgrade', (response, sock) => resolve(sock))
  request.on('response', (response) => reject(new Error(`refused ${response.statusCode}`)))
  request.on('error', reject)
  request.end()
})
console.log('upgraded')

socket.on('data', (chunk) => {
  console.log('frame bytes:', chunk.length, JSON.stringify(chunk.toString('utf8').slice(0, 200)))
})
socket.on('close', (hadError, code) => console.log('closed', hadError, code))

setTimeout(() => {
  console.log('sending open $events')
  socket.write(maskFrame(JSON.stringify({ type: 'open', streamId: 'probe-1', endpoint: '$events', payload: { args: {} } })))
}, 300)

setTimeout(() => {
  socket.destroy()
  process.exit(0)
}, 5000)
