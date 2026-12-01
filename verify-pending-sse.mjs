/**
 * Verify the pending-claim SSE contract: claims ride in every state frame and
 * a create / approve / deny pushes a frame immediately (no polling needed).
 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import { createHash, randomBytes } from 'node:crypto'

const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:12960'
const LAN = process.env.LAN_IP ?? '192.168.0.113'
const MIRROR = `https://${LAN}:8443`
const b64 = (value) => createHash('sha256').update(value).digest('base64url')

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token

async function stateSnapshot() {
  return await (await fetch(`${REAL}/ui-port-mirror/state`)).json()
}

async function newClaim() {
  const link = await (await fetch(`${REAL}/ui-port-mirror/pair-link`)).json()
  const ticket = new URL(link.url).hash.replace('#t=', '')
  const nonce = randomBytes(12).toString('base64url')
  const response = await fetch(`${MIRROR}/__mirror/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'pending-sse-test' },
    body: JSON.stringify({ ticketHash: b64(ticket), nonce, proof: b64(`${ticket}|${nonce}`) }),
  })
  const body = await response.json().catch(() => ({}))
  if (response.status !== 200 || typeof body.pending !== 'string') {
    throw new Error(`unlock failed: ${response.status}`)
  }
  return body.pending
}

async function decide(id, approve) {
  const response = await fetch(`${REAL}/ui-port-mirror/pending`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify({ id, approve, remember: false }),
  })
  if (response.status !== 200) throw new Error(`decision failed: ${response.status}`)
}

const controller = new AbortController()
const response = await fetch(`${REAL}/ui-port-mirror/events`, { signal: controller.signal })
if (response.status !== 200) throw new Error(`events status ${response.status}`)
const reader = response.body.getReader()
const decoder = new TextDecoder()
let buffer = ''

async function nextFrame(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const index = buffer.indexOf('\n\n')
    if (index !== -1) {
      const raw = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      const line = raw.split('\n').find((entry) => entry.startsWith('data: '))
      if (line !== undefined) {
        let value
        try {
          value = JSON.parse(line.slice(6))
        } catch {
          continue
        }
        if (predicate(value)) return value
      }
      continue
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('timed out waiting for a state frame')
    const result = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), remaining)),
    ])
    if (result.timedOut === true) throw new Error('timed out waiting for a state frame')
    if (result.done === true) throw new Error('state stream closed')
    buffer += decoder.decode(result.value, { stream: true })
  }
}

const claimsOf = (frame) => (Array.isArray(frame?.guard?.claims) ? frame.guard.claims : [])

const initial = await stateSnapshot()
if (!Array.isArray(initial?.guard?.claims)) throw new Error('state carries no guard.claims array')
console.log('state guard.claims is an array:', true, 'length:', initial.guard.claims.length)

const first = await nextFrame(() => true)
console.log('first SSE frame carries claims:', Array.isArray(first?.guard?.claims))

const created = await newClaim()
const shown = await nextFrame((frame) => claimsOf(frame).some((claim) => claim.id === created))
console.log('create pushed a frame:', true, 'pending =', shown.guard.pending, 'id =', created)

await decide(created, true)
const approved = await nextFrame((frame) => claimsOf(frame).every((claim) => claim.id !== created))
console.log('approve pushed a frame:', true, 'pending =', approved.guard.pending)

const deniedClaim = await newClaim()
await nextFrame((frame) => claimsOf(frame).some((claim) => claim.id === deniedClaim))
await decide(deniedClaim, false)
const denied = await nextFrame((frame) => claimsOf(frame).every((claim) => claim.id !== deniedClaim))
console.log('deny pushed a frame:', true, 'pending =', denied.guard.pending)

controller.abort()
console.log('OK')
