/** The veil script ships, and revocation pushes a `closed` frame to open pages. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import { createHash, randomBytes } from 'node:crypto'

// This script revokes every session AND forgets every remembered device.
if (process.env.UIPM_TEST_ALLOW_DESTRUCTIVE !== '1') {
  console.log('verify-veil is destructive: it calls the revoke-all endpoint. Set UIPM_TEST_ALLOW_DESTRUCTIVE=1 on a throwaway profile.')
  process.exit(0)
}

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:3971'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (value) => createHash('sha256').update(value).digest('base64url')

const asset = await (await fetch(`${MIRROR}/__mirror/assets/presence.js`)).text()
console.log(`veil asset ${asset.length}B`)
for (const needle of ['连接已断开', '重新扫码', 'grayscale', 'revoked', 'idle', 'disabled', 'restarted']) {
  console.log(`  ${needle}: ${asset.includes(needle)}`)
}

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
await fetch(`${REAL}/ui-port-mirror/config`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: JSON.stringify({ enabled: true, host: '0.0.0.0' }),
})

const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
const ticket = new URL(link.url).hash.replace('#t=', '')
const nonce = randomBytes(12).toString('base64url')
const unlock = await fetch(`${MIRROR}/__mirror/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
})
const cookie = (unlock.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))
const stream = await fetch(`${MIRROR}/__mirror/presence`, { headers: { cookie } })
console.log(`presence stream ${stream.status}`)

const reader = stream.body.getReader()
const decoder = new TextDecoder()
let buffer = ''
const started = Date.now()

const revoke = fetch(`${REAL}/ui-port-mirror/revoke`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: '{}',
})

const outcome = await new Promise((resolve) => {
  const timer = setTimeout(() => resolve('timeout'), 10000)
  ;(async () => {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) { clearTimeout(timer); resolve('ended'); return }
      buffer += decoder.decode(chunk.value, { stream: true })
      let split
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        const line = frame.split('\n').find((entry) => entry.startsWith('data: '))
        if (line === undefined) continue
        const data = JSON.parse(line.slice(6))
        console.log(`frame after ${Date.now() - started}ms:`, JSON.stringify(data))
        if (data.type === 'closed') { clearTimeout(timer); resolve(`closed:${data.reason}`); return }
      }
    }
  })().catch((error) => resolve(`error ${error.message}`))
})
console.log('outcome:', outcome, '| revoke status:', (await revoke).status)
