/**
 * Verify desktop approval + remembered devices.
 *
 * Flow: scan (unlock) → claim appears for the desktop → approve with remember →
 * device poll gets the cookie and the remember material → app loads → the
 * remembered secret logs in again → a wrong secret is rejected.
 */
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
async function decide(body) {
  const response = await fetch(`${REAL}/ui-port-mirror/pending`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}
function cookieOf(response) {
  return (response.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))
}
async function newClaim() {
  const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
  const ticket = new URL(link.url).hash.replace('#t=', '')
  const nonce = randomBytes(12).toString('base64url')
  const response = await fetch(`${MIRROR}/__mirror/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'verify-approval' },
    body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
  })
  return { status: response.status, body: await response.json() }
}
async function poll(id) {
  const response = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(id)}`)
  return { status: response.status, body: await response.json(), cookie: cookieOf(response) }
}
async function classify(cookie) {
  const response = await fetch(`${MIRROR}/`, { headers: cookie === undefined ? {} : { cookie } })
  const html = await response.text()
  return html.includes('打开摄像头扫描') ? 'shell' : `app(${html.length}B)`
}

await config({ enabled: true, host: '0.0.0.0' })

const claim = await newClaim()
console.log(`unlock: ${claim.status} pending=${typeof claim.body.pending === 'string'}`)
console.log(`device before approval: ${await classify(undefined)} (expect shell)`)

console.log('poll before approval:', JSON.stringify(await poll(claim.body.pending)))

const list = await (await fetch(`${REAL}/ui-port-mirror/pending`)).json()
console.log(`desktop pending list: ${list.pending.length}, claim ip=${list.pending[0]?.ip}, ua=${String(list.pending[0]?.userAgent).slice(0, 20)}`)

const approved = await decide({ id: claim.body.pending, approve: true, remember: true })
console.log(`approve: ${approved.status} ok=${approved.body.ok}`)

const after = await poll(claim.body.pending)
console.log(`poll after approval: ${after.body.status} cookie=${after.cookie !== undefined} remember=${after.body.remember !== undefined}`)
console.log(`device after approval: ${await classify(after.cookie)}`)

const second = await poll(claim.body.pending)
console.log(`second poll: ${second.body.status} cookie=${second.cookie !== undefined} (material delivered once)`)

const remembered = await fetch(`${MIRROR}/__mirror/remember`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(after.body.remember),
})
const rememberedCookie = cookieOf(remembered)
console.log(`remember: ${remembered.status} cookie=${rememberedCookie !== undefined} page=${await classify(rememberedCookie)}`)

const wrong = await fetch(`${MIRROR}/__mirror/remember`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ secret: 'nope', at: after.body.remember.at }),
})
console.log(`remember wrong secret: ${wrong.status} (expect 401)`)

const deniedClaim = await newClaim()
const denied = await decide({ id: deniedClaim.body.pending, approve: false })
const deniedPoll = await poll(deniedClaim.body.pending)
console.log(`deny: ${denied.status} poll=${deniedPoll.body.status} (expect denied)`)

const devices = await (await fetch(`${REAL}/ui-port-mirror/pending`)).json()
console.log(`remembered devices listed: ${devices.devices.length}`)
