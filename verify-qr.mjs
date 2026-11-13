/** Prove the QR the settings page renders is decodable by the scanner page's jsQR. */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import qrcode from './vendor/qrcode.cjs'

const sandbox = { console, self: undefined }
sandbox.self = sandbox
vm.createContext(sandbox)
vm.runInContext(readFileSync(new URL('./vendor/jsqr.js', import.meta.url), 'utf8'), sandbox)
const jsQR = sandbox.jsQR
if (typeof jsQR !== 'function') throw new Error('jsQR did not load')

const text = 'https://192.168.0.113:8443/#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-abc'
const code = qrcode(0, 'M')
code.addData(text)
code.make()

const quiet = 4
const scale = 6
const count = code.getModuleCount()
const size = (count + quiet * 2) * scale
const pixels = new Uint8ClampedArray(size * size * 4)
for (let y = 0; y < size; y += 1) {
  for (let x = 0; x < size; x += 1) {
    const row = Math.floor(y / scale) - quiet
    const column = Math.floor(x / scale) - quiet
    const dark = row >= 0 && column >= 0 && row < count && column < count && code.isDark(row, column)
    const value = dark ? 0 : 255
    const at = (y * size + x) * 4
    pixels[at] = value
    pixels[at + 1] = value
    pixels[at + 2] = value
    pixels[at + 3] = 255
  }
}

const found = jsQR(pixels, size, size, { inversionAttempts: 'dontInvert' })
console.log('decoded:', found === null ? 'none' : found.data.slice(0, 80) + '…')
console.log('matches:', found !== null && found.data === text)
if (found === null || found.data !== text) process.exitCode = 1
