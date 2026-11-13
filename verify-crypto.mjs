/** Validate the pure-JS tunnel crypto against Node's OpenSSL implementations. */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createCipheriv, createHmac, hkdfSync, randomBytes, createHash } from 'node:crypto'

const sandbox = {
  btoa: (text) => Buffer.from(text, 'binary').toString('base64'),
  atob: (text) => Buffer.from(text, 'base64').toString('binary'),
  TextEncoder,
  console,
  self: undefined,
}
sandbox.self = sandbox
vm.createContext(sandbox)
vm.runInContext(readFileSync(new URL('./vendor/sha256.js', import.meta.url), 'utf8'), sandbox)
vm.runInContext(readFileSync(new URL('./vendor/tunnel-crypt.js', import.meta.url), 'utf8'), sandbox)

const { aesCtr, hmac, hkdf, b64 } = sandbox.UipmCrypt
const equal = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0
const report = (name, ok) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)

// AES-256-CTR against OpenSSL, several lengths including non-block multiples.
let aesOk = true
for (const length of [0, 1, 15, 16, 17, 64, 1000, 4097]) {
  const key = randomBytes(32)
  const iv = randomBytes(16)
  const data = randomBytes(length)
  const cipher = createCipheriv('aes-256-ctr', key, iv)
  const expected = Buffer.concat([cipher.update(data), cipher.final()])
  const actual = Buffer.from(aesCtr(new Uint8Array(key), new Uint8Array(iv), new Uint8Array(data)))
  if (!equal(actual, expected)) { aesOk = false; console.log('  mismatch at length', length) }
}
report('AES-256-CTR matches OpenSSL', aesOk)

// HMAC-SHA256.
let hmacOk = true
for (const keyLength of [0, 1, 32, 63, 64, 65, 100]) {
  const key = randomBytes(keyLength)
  const message = randomBytes(37)
  const expected = createHmac('sha256', key).update(message).digest()
  const actual = Buffer.from(hmac(new Uint8Array(key), new Uint8Array(message)))
  if (!equal(actual, expected)) { hmacOk = false; console.log('  mismatch at key length', keyLength) }
}
report('HMAC-SHA256 matches OpenSSL', hmacOk)

// HKDF-SHA256.
const ikm = randomBytes(32)
const salt = randomBytes(32)
const info = 'uipm-tunnel-v1'
const expectedHkdf = Buffer.from(hkdfSync('sha256', ikm, salt, info, 64))
const actualHkdf = Buffer.from(hkdf(new Uint8Array(ikm), new Uint8Array(salt), info, 64))
report('HKDF-SHA256 matches OpenSSL', equal(actualHkdf, expectedHkdf))

// Base64url round trip.
const bytes = randomBytes(45)
report('base64url round trip', equal(b64.decode(b64.encode(new Uint8Array(bytes))), bytes))

// Sanity: SHA-256 of "abc".
const abc = Buffer.from(createHash('sha256').update('abc').digest())
report('SHA-256 of abc', equal(Buffer.from(b64.decode(b64.encode(new Uint8Array(abc)))), abc))
