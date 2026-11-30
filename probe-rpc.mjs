/** Call real unary RPC endpoints through the LAN mirror and print their responses. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import { createHash, randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:14641'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (value) => createHash('sha256').update(value).digest('base64url')

async function openSession() {
  const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
  const ticket = new URL(link.url).hash.replace('#t=', '')
  const nonce = randomBytes(12).toString('base64url')
  const claim = await (await fetch(`${MIRROR}/__mirror/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'rpc-probe' },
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

const cookie = await openSession()
console.log('session:', cookie !== undefined)

const endpoints = [
  ['settings/describe', { args: {} }],
  ['session/modelCatalog', { args: {} }],
  ['agentPresets/list', { args: {} }],
]
for (const [endpoint, payload] of endpoints) {
  const body = { type: 'client-request', rpcId: `probe-${Math.random().toString(16).slice(2)}`, method: endpoint, payload }
  const response = await fetch(`${MIRROR}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: MIRROR, cookie },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  console.log(`\n${endpoint} -> ${response.status} ${response.headers.get('content-type')}`)
  console.log(text.slice(0, 400).replace(/\n/g, ' '))
}
