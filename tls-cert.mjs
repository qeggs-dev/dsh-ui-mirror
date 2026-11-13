/**
 * Self-signed TLS material for the LAN listener.
 *
 * The certificate is generated once with the OpenSSL CLI and carries a SAN for
 * every address the QR code may advertise, so a browser shows a warning (an
 * unknown issuer) but the certificate still matches the host it dials.
 *
 * The GTK-shipped OpenSSL on this machine bakes a build-time openssl.cnf path
 * that no longer exists, so every invocation passes its own minimal `-config`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Certificate lifetime in days. */
const DAYS = 825

/** Where openssl usually sits on this machine when PATH lacks it. */
const FALLBACKS = [
  'openssl',
  'D:\\Apps\\GTK\\bin\\openssl.exe',
  'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
]

/**
 * Run the OpenSSL CLI.
 * @param {string[]} args - arguments.
 * @param {Record<string,string>} env - extra environment.
 * @returns stdout text.
 * @throws when no openssl binary works.
 */
function runOpenSsl(args, env) {
  let lastError
  for (const binary of FALLBACKS) {
    try {
      return execFileSync(binary, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
      })
    } catch (error) {
      lastError = error
      if (error?.code !== 'ENOENT') throw error
    }
  }
  throw new Error(`openssl is unavailable: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

/**
 * Ensure a certificate whose SANs cover `addresses`, generating it when the
 * material is missing or the address set changed.
 * @param {string} dir - directory that owns the certificate.
 * @param {string[]} addresses - IPv4 literals to certify.
 * @returns {{ key: string, cert: string, dir: string }} PEM material.
 */
export function ensureCertificate(dir, addresses) {
  const ones = addresses.filter((address) => address.includes(':') === false)
  const sans = [...new Set(['127.0.0.1', ...ones])].sort()
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  const markerPath = join(dir, 'sans.json')
  const configPath = join(dir, 'openssl.cnf')

  if (existsSync(keyPath) && existsSync(certPath) && existsSync(markerPath)) {
    try {
      const marker = JSON.parse(readFileSync(markerPath, 'utf8'))
      if (Array.isArray(marker.sans) && marker.sans.join(',') === sans.join(',')) {
        return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8'), dir }
      }
    } catch {
      // Fall through and regenerate.
    }
  }

  mkdirSync(dir, { recursive: true })
  const entries = sans.map((address, index) => `IP.${String(index + 1)} = ${address}`)
  entries.push('DNS.1 = localhost')
  const config = [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = v3',
    'prompt = no',
    '[dn]',
    'CN = DSH UI Port Mirror',
    '[v3]',
    'subjectAltName = @alt',
    '[alt]',
    ...entries,
    '',
  ].join('\n')
  writeFileSync(configPath, config, 'utf8')

  runOpenSsl([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', String(DAYS),
    '-config', configPath,
  ], { OPENSSL_CONF: configPath })

  writeFileSync(markerPath, `${JSON.stringify({ sans, generatedAt: Date.now() }, null, 2)}\n`, 'utf8')
  return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8'), dir }
}
