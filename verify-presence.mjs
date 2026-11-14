/**
 * Verify the desensitized presence channel and the idle sweep.
 *
 * Sets idleMinutes=1, unlocks a session, opens the SSE stream, answers the
 * probe with "not pressing", and expects the session to be closed.
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:3340'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
async function config(patch) {
  const response = await fetch(`${REAL}/ui-port-mirror/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(patch),
  })
  const body = await response.json()
  console.log('config', JSON.stringify(patch), '->', response.status, JSON.stringify({ listening: body.listening, idleMinutes: body.idleMinutes }))
}

await config({ enabled: true })
await config({ host: '0.0.0.0' })
await config({ idleMinutes: 1 })

const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
const ticket = new URL(link.url).hash.replace('#t=', '')
const { createHash, randomBytes } = await import('node:crypto')
const b64 = (value) => createHash('sha256').update(value).digest('base64url')
const nonce = randomBytes(12).toString('base64url')
const unlock = await fetch(`${MIRROR}/__mirror/unlock`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'verify-presence' },
  body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
})
const claim = await unlock.json().catch(() => ({}))
await fetch(`${REAL}/ui-port-mirror/pending`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
  body: JSON.stringify({ id: claim.pending, approve: true, remember: false }),
})
const poll = await fetch(`${MIRROR}/__mirror/pending?id=${encodeURIComponent(claim.pending)}`)
const setCookie = poll.headers.getSetCookie?.() ?? []
const cookie = setCookie.map((line) => line.split(';')[0]).find((line) => line.startsWith('uipm_session='))
console.log(`unlock ${unlock.status} approved=${poll.status} cookie=${cookie !== undefined}`)

const page = await fetch(`${MIRROR}/`, { headers: { cookie } })
const html = await page.text()
console.log(`index ${page.status} presence injected=${html.includes('/__mirror/assets/presence.js')}`)

const anonymousPresence = await fetch(`${MIRROR}/__mirror/presence`)
console.log(`presence without session: ${anonymousPresence.status} (expect 401)`)

const controller = new AbortController()
const stream = await fetch(`${MIRROR}/__mirror/presence`, { headers: { cookie }, signal: controller.signal })
console.log(`presence stream: ${stream.status} ${stream.headers.get('content-type')}`)
const reader = stream.body.getReader()
const decoder = new TextDecoder()
let buffer = ''
const started = Date.now()

const outcome = await new Promise((resolve) => {
  const finish = (value) => resolve(value)
  const timer = setTimeout(() => finish('timeout'), 110000)
  ;(async () => {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) { clearTimeout(timer); finish('stream ended'); return }
      buffer += decoder.decode(chunk.value, { stream: true })
      let split
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        const dataLine = frame.split('\n').find((line) => line.startsWith('data: '))
        if (dataLine === undefined) continue
        const data = JSON.parse(dataLine.slice(6))
        console.log(`frame after ${Math.round((Date.now() - started) / 1000)}s:`, JSON.stringify(data))
        if (data.type === 'probe') {
          await fetch(`${MIRROR}/__mirror/presence`, {
            method: 'POST',
            headers: { cookie, 'content-type': 'application/json' },
            body: JSON.stringify({ probe: data.id, pressed: false, count: 0 }),
          })
        }
        if (data.type === 'closed') { clearTimeout(timer); finish(`closed: ${data.reason}`); return }
      }
    }
  })().catch((error) => finish(`error ${error.message}`))
})
controller.abort()
console.log('outcome:', outcome)

const after = await fetch(`${MIRROR}/`, { headers: { cookie } })
const afterHtml = await after.text()
console.log(`after close: ${after.status} shell=${afterHtml.includes('打开摄像头扫描')}`)

