/** Load the LAN app page and verify every referenced asset/bundle through the mirror. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import { createHash, randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:14641'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (value) => createHash('sha256').update(value).digest('base64url')

const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
const ticket = new URL(link.url).hash.replace('#t=', '')
const nonce = randomBytes(12).toString('base64url')
const claim = await (await fetch(`${MIRROR}/__mirror/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'assets-probe' },
  body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
})).json()
const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
await fetch(`${REAL}/ui-port-mirror/pending`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: JSON.stringify({ id: claim.pending, approve: true, remember: false }),
})
const poll = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(claim.pending)}`)
const cookie = (poll.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))

const home = await fetch(`${MIRROR}/`, { headers: { cookie } })
const html = await home.text()
console.log('index', home.status, html.length)

const urls = new Set()
for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) urls.add(match[1].replace(/&amp;/g, '&'))
console.log('referenced urls:', urls.size)

const failures = []
for (const url of urls) {
  if (url.startsWith('data:') || url.startsWith('#') || url === './') continue
  const target = new URL(url, MIRROR).href
  const response = await fetch(target, { headers: { cookie } })
  const body = await response.text()
  const status = response.status
  const contentType = response.headers.get('content-type') ?? ''
  if (status !== 200 || contentType.includes('text/html')) {
    failures.push({ url, status, bytes: body.length, contentType })
  } else {
    console.log(`ok ${status} ${body.length} ${url.slice(0, 90)}`)
  }
}
console.log('\nFAILURES:')
for (const item of failures) console.log(JSON.stringify(item))
