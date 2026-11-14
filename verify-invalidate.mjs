/** Turning the mirror off and on must invalidate every old session and ticket. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import { createHash, randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:3340'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (value) => createHash('sha256').update(value).digest('base64url')

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
async function config(patch) {
  const response = await fetch(`${REAL}/ui-port-mirror/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(patch),
  })
  return response.json()
}

async function unlockFresh() {
  const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
  const ticket = new URL(link.url).hash.replace('#t=', '')
  const nonce = randomBytes(12).toString('base64url')
  const response = await fetch(`${MIRROR}/__mirror/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'verify-invalidate' },
    body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
  })
  const claim = await response.json().catch(() => ({}))
  if (response.status !== 200) return { ticket, status: response.status, cookie: undefined }
  await fetch(`${REAL}/ui-port-mirror/pending`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify({ id: claim.pending, approve: true, remember: false }),
  })
  const poll = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(claim.pending)}`)
  const cookie = (poll.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))
  return { ticket, status: poll.status, cookie }
}

async function classify(cookie) {
  const response = await fetch(`${MIRROR}/`, { headers: cookie === undefined ? {} : { cookie } })
  const html = await response.text()
  return html.includes('打开摄像头扫描') ? 'shell' : `app(${html.length}B)`
}

await config({ enabled: true, host: '0.0.0.0' })
const first = await unlockFresh()
console.log(`unlock: ${first.status} cookie=${first.cookie !== undefined} before=${await classify(first.cookie)}`)

const beforeTicket = (await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()).url

await config({ enabled: false })
await config({ enabled: true })

console.log(`after off/on: ${await classify(first.cookie)} (expect shell)`)

const afterTicket = (await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()).url
console.log(`ticket rotated: ${beforeTicket !== afterTicket}`)

const second = await unlockFresh()
console.log(`fresh unlock: ${second.status} new=${await classify(second.cookie)}`)
