/** Validate the built-in X.509 generator: parse, signature, TLS handshake, files mode. */
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto'
import https from 'node:https'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureCertificate } from './tls-cert.mjs'

const dir = mkdtempSync(join(tmpdir(), 'uipm-tls-'))
const material = ensureCertificate(dir, ['192.168.0.113', '10.0.0.5'], {})
console.log('source:', material.source)

const cert = new X509Certificate(material.cert)
console.log('subject:', cert.subject.replace(/\n/g, ' '))
console.log('issuer eq subject:', cert.subject === cert.issuer)
console.log('SAN:', cert.subjectAltName)
console.log('valid days:', Math.round((cert.validToDate - cert.validFromDate) / 86400000))
console.log('signature verifies:', cert.verify(cert.publicKey))

const key = createPrivateKey(material.key)
const spki = createPublicKey(key).export({ type: 'spki', format: 'pem' })
console.log('key matches cert:', cert.publicKey.export({ type: 'spki', format: 'pem' }) === spki)

const server = https.createServer({ key: material.key, cert: material.cert }, (req, res) => {
  res.writeHead(200).end('tls-ok')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const body = await new Promise((resolve, reject) => {
  https.get({ host: '127.0.0.1', port, path: '/', rejectUnauthorized: false }, (response) => {
    let text = ''
    response.setEncoding('utf8')
    response.on('data', (chunk) => { text += chunk })
    response.on('end', () => resolve(text))
  }).on('error', reject)
})
console.log('handshake body:', body)
server.close()

// Explicit files mode: the same PEM pair, read from disk.
const certPath = join(dir, 'given-cert.pem')
const keyPath = join(dir, 'given-key.pem')
writeFileSync(certPath, material.cert)
writeFileSync(keyPath, material.key)
const fromFiles = ensureCertificate(dir, ['192.168.0.113'], { certFile: certPath, keyFile: keyPath })
console.log('files mode source:', fromFiles.source, 'same cert:', fromFiles.cert === material.cert)

let threw = false
try {
  ensureCertificate(dir, ['192.168.0.113'], { certFile: certPath })
} catch (error) {
  threw = true
  console.log('half-configured rejected:', error.message)
}
console.log('half-configured threw:', threw)

// Cached regeneration: same SANs reuse the same certificate.
const again = ensureCertificate(dir, ['192.168.0.113', '10.0.0.5'], {})
console.log('cached same cert:', again.cert === material.cert, 'source:', again.source)
