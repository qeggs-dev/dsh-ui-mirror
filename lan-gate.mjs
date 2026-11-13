/**
 * LAN gate for the UI port mirror: one-time QR tickets, sessions, and the
 * proxy-issued cookie.
 *
 * The mirror keeps two independent credentials:
 * - the DSH browser cookie, which the proxy mints once with the process launch
 *   token and never hands to a LAN browser;
 * - this gate's `uipm_session` cookie, which only proves "this browser redeemed
 *   a ticket recently". Tickets are random 32-byte secrets that travel only in
 *   the URL fragment of a QR code, are single-use, and expire in two minutes.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** How long a QR ticket stays redeemable. */
export const TICKET_TTL_MS = 120_000
/** How long one redeemed ticket keeps its browser session. */
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000
/** Failed unlocks allowed per peer before the gate starts refusing outright. */
const FAILURE_LIMIT = 8
/** Window over which failures are counted. */
const FAILURE_WINDOW_MS = 60_000
/** Artificial delay on a failed unlock, to make guessing pointless. */
export const FAILURE_DELAY_MS = 700
/** The cookie this gate issues. */
export const SESSION_COOKIE = 'uipm_session'

/**
 * Base64url of a buffer.
 * @param {Buffer|Uint8Array|string} value - bytes.
 * @returns base64url text.
 */
function encode(value) {
  return Buffer.from(value).toString('base64url')
}

/**
 * Constant-time string comparison over equal-length digests.
 * @param {string} left - first text.
 * @param {string} right - second text.
 * @returns true when both are identical.
 */
function sameText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}

/** One QR ticket and its redemption state. */
class Ticket {
  constructor() {
    /** The secret itself; only lives in Host memory. */
    this.value = encode(randomBytes(32))
    /** What the browser sends back instead of the secret. */
    this.hash = createHash('sha256').update(this.value).digest('base64url')
    this.expiresAt = Date.now() + TICKET_TTL_MS
    this.consumed = false
  }

  get alive() {
    return this.consumed === false && this.expiresAt > Date.now()
  }
}

/** One browser session created by redeeming a ticket. */
class Session {
  /**
   * @param {Buffer} key - ticket bytes, kept for the future encrypted tunnel.
   * @param {string} ip - peer that redeemed the ticket.
   */
  constructor(key, ip) {
    this.id = encode(randomBytes(16))
    this.key = key
    this.ip = ip
    this.createdAt = Date.now()
    this.lastSeen = Date.now()
    this.expiresAt = Date.now() + SESSION_TTL_MS
    /** Last time the page reported a real user input (desensitized: counts only). */
    this.lastUserInputAt = 0
    /** Open presence streams (SSE) for this browser tab. */
    this.streams = new Set()
    /** Open tunnel sockets, so revocation can close them. */
    this.tunnels = new Set()
  }

  get alive() {
    return this.expiresAt > Date.now()
  }
}

/** Ticket and session store for LAN access. */
export class LanGate {
  constructor() {
    /** Signing key for this gate's own cookie. */
    this.secret = randomBytes(32)
    /** The single redeemable ticket. */
    this.ticket = new Ticket()
    /** session id → Session. */
    this.sessions = new Map()
    /** peer → failure timestamps. */
    this.failures = new Map()
  }

  /** Issue a fresh ticket, replacing any previous one. */
  issueTicket() {
    this.ticket = new Ticket()
    return this.ticket
  }

  /** The live ticket, or a fresh one when the old one expired or was used. */
  currentTicket() {
    if (!this.ticket.alive) this.issueTicket()
    return this.ticket
  }

  /**
   * Serialize the gate cookie for one session.
   * @param {Session} session - created session.
   * @returns the Set-Cookie value.
   */
  cookieFor(session, secure = false) {
    const expiresAt = String(session.expiresAt)
    const signature = createHmac('sha256', this.secret).update(`${session.id}.${expiresAt}`).digest('base64url')
    const maxAge = Math.floor((session.expiresAt - Date.now()) / 1000)
    const attributes = `${SESSION_COOKIE}=${session.id}.${expiresAt}.${signature}; Max-Age=${String(maxAge)}; Path=/; HttpOnly; SameSite=Lax`
    return secure ? `${attributes}; Secure` : attributes
  }

  /**
   * Resolve the session named by a request's cookies.
   * @param {import('node:http').IncomingMessage} req - incoming request.
   * @returns the live session, or undefined.
   */
  sessionFrom(req) {
    const header = req.headers.cookie
    if (typeof header !== 'string') return undefined
    for (const part of header.split(';')) {
      const at = part.indexOf('=')
      if (at === -1) continue
      if (part.slice(0, at).trim() !== SESSION_COOKIE) continue
      const value = part.slice(at + 1).trim()
      const [id, expiresAt, signature] = value.split('.')
      if (id === undefined || expiresAt === undefined || signature === undefined) return undefined
      const expected = createHmac('sha256', this.secret).update(`${id}.${expiresAt}`).digest('base64url')
      if (!sameText(signature, expected)) return undefined
      if (Number(expiresAt) <= Date.now()) return undefined
      const session = this.sessions.get(id)
      if (session === undefined || !session.alive) return undefined
      session.lastSeen = Date.now()
      return session
    }
    return undefined
  }

  /**
   * Redeem one ticket.
   * @param {{ ticketHash?: string, nonce?: string, proof?: string }} input - unlock body.
   * @param {string} ip - peer address.
   * @returns {{ session: Session, cookie: string } | { status: number, error: string }}.
   */
  redeem(input, ip, secure = false) {
    const ticket = this.ticket
    if (typeof input.ticketHash !== 'string' || typeof input.nonce !== 'string' || typeof input.proof !== 'string') {
      return { status: 400, error: 'malformed unlock body' }
    }
    if (!ticket.alive) return { status: 401, error: 'ticket expired; show a new QR code' }
    if (!sameText(input.ticketHash, ticket.hash)) return { status: 401, error: 'unknown ticket' }
    const expected = createHash('sha256').update(`${ticket.value}|${input.nonce}`).digest('base64url')
    if (!sameText(input.proof, expected)) return { status: 401, error: 'ticket proof rejected' }
    ticket.consumed = true
    const session = new Session(Buffer.from(ticket.value, 'base64url'), ip)
    this.sessions.set(session.id, session)
    return { session, cookie: this.cookieFor(session, secure) }
  }

  /**
   * Resolve the session named by a request's cookies WITHOUT refreshing its
   * activity clock. Control traffic (presence reports) uses this so a tab that
   * only heartbeats still idles out.
   * @param {import('node:http').IncomingMessage} req - incoming request.
   * @returns the live session, or undefined.
   */
  peekSession(req) {
    const header = req.headers.cookie
    if (typeof header !== 'string') return undefined
    for (const part of header.split(';')) {
      const at = part.indexOf('=')
      if (at === -1) continue
      if (part.slice(0, at).trim() !== SESSION_COOKIE) continue
      const value = part.slice(at + 1).trim()
      const [id, expiresAt, signature] = value.split('.')
      if (id === undefined || expiresAt === undefined || signature === undefined) return undefined
      const expected = createHmac('sha256', this.secret).update(`${id}.${expiresAt}`).digest('base64url')
      if (!sameText(signature, expected)) return undefined
      if (Number(expiresAt) <= Date.now()) return undefined
      const session = this.sessions.get(id)
      return session !== undefined && session.alive ? session : undefined
    }
    return undefined
  }

  /**
   * Record a desensitized input report: only the count of presses is known, and
   * only if there was at least one.
   * @param {Session} session - reporting session.
   * @param {number} count - presses since the previous report.
   */
  noteInput(session, count) {
    if (typeof count === 'number' && count > 0) session.lastUserInputAt = Date.now()
  }

  /**
   * Close one session: tell its presence streams, then drop it.
   * @param {Session} session - session to close.
   * @param {string} reason - why (surfaced to the page).
   */
  closeSession(session, reason) {
    if (!this.sessions.has(session.id)) return
    this.sessions.delete(session.id)
    for (const stream of [...session.streams]) {
      try {
        stream.write(`data: ${JSON.stringify({ type: 'closed', reason })}\n\n`)
        stream.end()
      } catch {
        // Already gone.
      }
    }
    session.streams.clear()
    for (const socket of session.tunnels) {
      try {
        socket.destroy()
      } catch {
        // Already gone.
      }
    }
    session.tunnels.clear()
  }

  /**
   * Drop every session and the current ticket.
   * @param {string} reason - surfaced to open pages so they can explain why.
   * @returns the revoked count.
   */
  revoke(reason = 'revoked') {
    const count = this.sessions.size
    for (const session of [...this.sessions.values()]) this.closeSession(session, reason)
    this.issueTicket()
    return count
  }

  /** Number of live sessions. */
  sessionCount() {
    let count = 0
    for (const session of this.sessions.values()) if (session.alive) count += 1
    return count
  }

  /**
   * Record one failed unlock and report whether the peer is now throttled.
   * @param {string} ip - peer address.
   * @returns true when the caller should refuse instead of only delaying.
   */
  noteFailure(ip) {
    const now = Date.now()
    const recent = (this.failures.get(ip) ?? []).filter((at) => now - at < FAILURE_WINDOW_MS)
    recent.push(now)
    this.failures.set(ip, recent)
    return recent.length > FAILURE_LIMIT
  }

  /** Forget a peer's failure history after a success. */
  clearFailures(ip) {
    this.failures.delete(ip)
  }
}
