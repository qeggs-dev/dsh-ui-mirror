/**
 * Self-signed TLS material for the LAN listener.
 *
 * Two sources, in this order:
 * 1. an explicit certificate + key pair from the plugin config (`tlsCertFile` /
 *    `tlsKeyFile`) — nothing is generated;
 * 2. a generated pair built with Node's own crypto: RSA keypair from
 *    `generateKeyPairSync`, a minimal X.509 v3 certificate assembled here as
 *    DER (SAN for every IPv4 the mirror may advertise plus `localhost`), and a
 *    SHA-256 RSA signature. No OpenSSL binary, no shell, no vendored crypto.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Certificate lifetime in days. */
const DAYS = 825

/* ------------------------------------------------------------------ DER ---- */

/**
 * DER length prefix.
 * @param {number} length - content length.
 * @returns {Buffer} encoded length.
 */
function derLength(length) {
  if (length < 0x80) return Buffer.from([length])
  const bytes = []
  let value = length
  while (value > 0) {
    bytes.unshift(value & 0xff)
    value >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

/**
 * One tag-length-value element.
 * @param {number} tag - DER tag byte.
 * @param {Buffer} content - encoded content.
 * @returns {Buffer} encoded element.
 */
function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

/** SEQUENCE of the given encoded elements. */
function sequence(...items) {
  return tlv(0x30, Buffer.concat(items))
}

/** SET of the given encoded elements. */
function set(...items) {
  return tlv(0x31, Buffer.concat(items))
}

/**
 * Non-negative INTEGER with the minimum number of bytes.
 * @param {number|Buffer} value - number or raw bytes.
 */
function integer(value) {
  let bytes = Buffer.isBuffer(value) ? value : Buffer.from([value])
  if (Buffer.isBuffer(value) === false) {
    const parts = []
    let left = value
    do {
      parts.unshift(left & 0xff)
      left = Math.floor(left / 256)
    } while (left > 0)
    bytes = Buffer.from(parts)
  }
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1)
  if ((bytes[0] & 0x80) !== 0) bytes = Buffer.concat([Buffer.from([0]), bytes])
  return tlv(0x02, bytes)
}

/** OBJECT IDENTIFIER from dotted notation. */
function oid(dotted) {
  const parts = dotted.split('.').map(Number)
  const bytes = [40 * parts[0] + parts[1]]
  for (const part of parts.slice(2)) {
    const chunk = []
    let value = part
    do {
      chunk.unshift(value & 0x7f)
      value = Math.floor(value / 128)
    } while (value > 0)
    for (let index = 0; index < chunk.length - 1; index += 1) chunk[index] |= 0x80
    bytes.push(...chunk)
  }
  return tlv(0x06, Buffer.from(bytes))
}

/** OCTET STRING. */
function octetString(content) {
  return tlv(0x04, content)
}

/** BIT STRING whose first content byte carries the unused-bit count. */
function bitString(content, unusedBits = 0) {
  return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), content]))
}

/** BOOLEAN. */
function boolean(value) {
  return tlv(0x01, Buffer.from([value ? 0xff : 0x00]))
}

/** Context-specific EXPLICIT wrapper. */
function explicit(tagNumber, content) {
  return tlv(0xa0 | tagNumber, content)
}

/** UTCTime (YYMMDDHHMMSSZ), valid for years 1950–2049. */
function utcTime(date) {
  const text = date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'
  return tlv(0x17, Buffer.from(text, 'ascii'))
}

/** One RDN with a CN attribute (UTF8String). */
function commonName(value) {
  return sequence(set(sequence(oid('2.5.4.3'), tlv(0x0c, Buffer.from(value, 'utf8')))))
}

/* -------------------------------------------------------------- certificate ---- */

/**
 * Build a self-signed certificate with the given SANs.
 * @param {string[]} addresses - IPv4 literals to certify.
 * @returns {{ key: string, cert: string }} PEM material.
 */
function generateSelfSigned(addresses) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = privateKey.export({ type: 'pkcs1', format: 'pem' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })

  const signatureAlgorithm = sequence(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]))
  const name = commonName('DSH UI Port Mirror')
  const now = new Date()
  const validity = sequence(
    utcTime(new Date(now.getTime() - 24 * 60 * 60 * 1000)),
    utcTime(new Date(now.getTime() + DAYS * 24 * 60 * 60 * 1000)),
  )

  const altNames = []
  for (const address of addresses) {
    const parts = address.split('.').map(Number)
    if (parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) {
      altNames.push(tlv(0x87, Buffer.from(parts)))
    }
  }
  altNames.push(tlv(0x82, Buffer.from('localhost', 'ascii')))

  const extensions = sequence(
    // keyUsage: digitalSignature | keyEncipherment (bits 0 and 2).
    sequence(oid('2.5.29.15'), boolean(true), octetString(bitString(Buffer.from([0xa0]), 5))),
    // extKeyUsage: serverAuth.
    sequence(oid('2.5.29.37'), octetString(sequence(oid('1.3.6.1.5.5.7.3.1')))),
    // subjectAltName.
    sequence(oid('2.5.29.17'), octetString(sequence(...altNames))),
  )

  const tbs = sequence(
    explicit(0, integer(2)),
    integer(randomBytes(16)),
    signatureAlgorithm,
    name,
    validity,
    name,
    spki,
    explicit(3, extensions),
  )

  const signature = sign('sha256', tbs, privateKey)
  const der = sequence(tbs, signatureAlgorithm, bitString(signature))
  const body = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')
  const cert = `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`
  return { key: privatePem, cert }
}

/**
 * Ensure a certificate whose SANs cover `addresses`, generating it when the
 * material is missing or the address set changed.
 * @param {string} dir - directory that owns the certificate.
 * @param {string[]} addresses - IPv4 literals to certify.
 * @param {{ certFile?: string, keyFile?: string }} options - explicit PEM files.
 * @returns {{ key: string, cert: string, dir: string, source: 'files'|'generated' }}
 */
export function ensureCertificate(dir, addresses, options = {}) {
  const certFile = typeof options.certFile === 'string' && options.certFile.trim() !== '' ? resolve(options.certFile.trim()) : undefined
  const keyFile = typeof options.keyFile === 'string' && options.keyFile.trim() !== '' ? resolve(options.keyFile.trim()) : undefined
  if (certFile !== undefined || keyFile !== undefined) {
    if (certFile === undefined || keyFile === undefined) {
      throw new Error('tlsCertFile and tlsKeyFile must be configured together')
    }
    if (!existsSync(certFile) || !existsSync(keyFile)) {
      throw new Error(`configured TLS files are missing: ${certFile} / ${keyFile}`)
    }
    const cert = readFileSync(certFile, 'utf8')
    const key = readFileSync(keyFile, 'utf8')
    // Fail early with a clear message instead of at listen time.
    createPrivateKey(key)
    createPublicKey(cert)
    return { key, cert, dir, source: 'files' }
  }

  const ones = [...new Set(addresses.filter((address) => address.includes(':') === false))].sort()
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  const markerPath = join(dir, 'sans.json')

  if (existsSync(keyPath) && existsSync(certPath) && existsSync(markerPath)) {
    try {
      const marker = JSON.parse(readFileSync(markerPath, 'utf8'))
      if (Array.isArray(marker.sans) && marker.sans.join(',') === ones.join(',')) {
        return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8'), dir, source: 'generated' }
      }
    } catch {
      // Fall through and regenerate.
    }
  }

  mkdirSync(dir, { recursive: true })
  const material = generateSelfSigned(ones)
  createPrivateKey(material.key)
  createPublicKey(material.cert)
  writeFileSync(keyPath, material.key, 'utf8')
  writeFileSync(certPath, material.cert, 'utf8')
  writeFileSync(markerPath, `${JSON.stringify({ sans: ones, generatedAt: Date.now(), generator: 'node-crypto-der' }, null, 2)}\n`, 'utf8')
  return { ...material, dir, source: 'generated' }
}
