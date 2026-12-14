/** Unit: a settings-driven revoke keeps remembered devices; only the explicit forget drops them. */
import { createHash, randomBytes } from 'node:crypto'
import { LanGate } from './lan-gate.mjs'

const b64 = (value) => createHash('sha256').update(value).digest('base64url')
const gate = new LanGate([])
const ticket = gate.currentTicket()
const nonce = randomBytes(12).toString('base64url')
const claim = gate.redeem({ ticketHash: b64(ticket.value), nonce, proof: b64(`${ticket.value}|${nonce}`) }, '127.0.0.1', false, 'unit')
const pendingId = claim.pending.id
gate.decide(pendingId, true, true)
const poll = gate.pollPending(pendingId)
const secret = poll.remember?.secret
const at = poll.remember?.at
if (typeof secret !== 'string' || typeof at !== 'number') { console.log('FAIL no remember material'); process.exit(1) }

// A later plugin start restores the devices from disk.
const restarted = new LanGate(gate.deviceRecords())
console.log('restored devices:', restarted.deviceRecords().length, '(expect 1)')
console.log('remember login before revoke:', restarted.remember(secret, at, '127.0.0.1', false) !== undefined ? 'ok' : 'FAIL')
restarted.revoke('settings changed')
console.log('after settings revoke -> devices:', restarted.deviceRecords().length, '(expect 1) sessions:', restarted.sessionCount(), '(expect 0)')
console.log('remember login after settings revoke:', restarted.remember(secret, at, '127.0.0.1', false) !== undefined ? 'ok (expect ok)' : 'FAIL')
const forgotten = restarted.forgetDevices()
console.log('after explicit forget -> devices:', restarted.deviceRecords().length, '(expect 0) forgotten:', forgotten, '(expect 1)')
console.log('remember login after forget:', restarted.remember(secret, at, '127.0.0.1', false) === undefined ? 'rejected (expect rejected)' : 'FAIL')
