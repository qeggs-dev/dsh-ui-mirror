/**
 * Pure-JavaScript crypto for the mirror tunnel.
 *
 * The page is served over plain HTTP on a LAN address, which is not a secure
 * context: `crypto.subtle` does not exist there. So the tunnel needs its own
 * AES-256-CTR, HMAC-SHA256 and HKDF. SHA-256 comes from the vendored
 * `js-sha256` (loaded before this file, exposing `globalThis.sha256`).
 *
 * Everything here is byte-array to byte-array; no DOM, no Node APIs, so the
 * same file runs in the browser and inside the verification scripts.
 */
(function (global) {
  'use strict'

  /** Multiply by x in GF(2^8) modulo the AES polynomial. */
  function xtime(value) {
    return ((value << 1) ^ (value & 0x80 ? 0x1b : 0)) & 0xff
  }

  /** Rotate one byte left by n bits, staying inside 8 bits. */
  function rotl8(value, shift) {
    return ((value << shift) | (value >>> (8 - shift))) & 0xff
  }

  /** Build the AES substitution box from the field inverse and affine map. */
  function buildSbox() {
    const exp = new Uint8Array(512)
    const log = new Uint8Array(256)
    let value = 1
    for (let index = 0; index < 255; index += 1) {
      exp[index] = value
      log[value] = index
      value ^= xtime(value)
      value &= 0xff
    }
    for (let index = 255; index < 512; index += 1) exp[index] = exp[index - 255]
    const box = new Uint8Array(256)
    for (let index = 0; index < 256; index += 1) {
      const inverse = index === 0 ? 0 : exp[255 - log[index]]
      box[index] = (inverse ^ rotl8(inverse, 1) ^ rotl8(inverse, 2) ^ rotl8(inverse, 3) ^ rotl8(inverse, 4) ^ 0x63) & 0xff
    }
    return box
  }

  const SBOX = buildSbox()

  /** Expand a 32-byte key into 60 AES-256 round words. */
  function expandKey(key) {
    if (key.length !== 32) throw new Error('AES-256 needs a 32-byte key')
    const words = new Uint8Array(240)
    words.set(key)
    const rcon = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40]
    for (let index = 8; index < 60; index += 1) {
      const offset = index * 4
      let t0 = words[offset - 4]
      let t1 = words[offset - 3]
      let t2 = words[offset - 2]
      let t3 = words[offset - 1]
      if (index % 8 === 0) {
        const rotated = t0
        t0 = SBOX[t1] ^ rcon[index / 8 - 1]
        t1 = SBOX[t2]
        t2 = SBOX[t3]
        t3 = SBOX[rotated]
      } else if (index % 8 === 4) {
        t0 = SBOX[t0]
        t1 = SBOX[t1]
        t2 = SBOX[t2]
        t3 = SBOX[t3]
      }
      words[offset] = words[offset - 32] ^ t0
      words[offset + 1] = words[offset - 31] ^ t1
      words[offset + 2] = words[offset - 30] ^ t2
      words[offset + 3] = words[offset - 29] ^ t3
    }
    return words
  }

  /** Encrypt one 16-byte block in place-safe form. */
  function encryptBlock(words, input) {
    const state = new Uint8Array(input)
    for (let index = 0; index < 16; index += 1) state[index] ^= words[index]

    for (let round = 1; round <= 14; round += 1) {
      for (let index = 0; index < 16; index += 1) state[index] = SBOX[state[index]]

      // ShiftRows: row r rotates left by r columns.
      let temporary = state[1]
      state[1] = state[5]
      state[5] = state[9]
      state[9] = state[13]
      state[13] = temporary
      temporary = state[2]
      state[2] = state[10]
      state[10] = temporary
      temporary = state[6]
      state[6] = state[14]
      state[14] = temporary
      temporary = state[3]
      state[3] = state[15]
      state[15] = state[11]
      state[11] = state[7]
      state[7] = temporary

      if (round !== 14) {
        for (let column = 0; column < 16; column += 4) {
          const a0 = state[column]
          const a1 = state[column + 1]
          const a2 = state[column + 2]
          const a3 = state[column + 3]
          const all = a0 ^ a1 ^ a2 ^ a3
          state[column] ^= all ^ xtime(a0 ^ a1)
          state[column + 1] ^= all ^ xtime(a1 ^ a2)
          state[column + 2] ^= all ^ xtime(a2 ^ a3)
          state[column + 3] ^= all ^ xtime(a3 ^ a0)
        }
      }

      const offset = round * 16
      for (let index = 0; index < 16; index += 1) state[index] ^= words[offset + index]
    }
    return state
  }

  /** AES-256-CTR keystream XOR; `iv` is the initial 16-byte counter block. */
  function aesCtr(key, iv, data) {
    const words = expandKey(key)
    if (iv.length !== 16) throw new Error('AES-CTR needs a 16-byte counter')
    const counter = new Uint8Array(iv)
    const output = new Uint8Array(data.length)
    for (let offset = 0; offset < data.length; offset += 16) {
      const block = encryptBlock(words, counter)
      const limit = Math.min(16, data.length - offset)
      for (let index = 0; index < limit; index += 1) output[offset + index] = data[offset + index] ^ block[index]
      // Big-endian 128-bit increment.
      for (let index = 15; index >= 0; index -= 1) {
        counter[index] = (counter[index] + 1) & 0xff
        if (counter[index] !== 0) break
      }
    }
    return output
  }

  /** UTF-8 encode without TextEncoder (available anyway, kept explicit). */
  function utf8(text) {
    return new TextEncoder().encode(text)
  }

  /** SHA-256 of bytes, as bytes. */
  function sha256Bytes(bytes) {
    if (typeof global.sha256 !== 'function') throw new Error('sha256 helper is not loaded')
    return new Uint8Array(global.sha256.arrayBuffer(bytes))
  }

  /** HMAC-SHA256. */
  function hmac(key, message) {
    const block = 64
    let normalized = key.length > block ? sha256Bytes(key) : new Uint8Array(key)
    const padded = new Uint8Array(block)
    padded.set(normalized)
    const inner = new Uint8Array(block + message.length)
    const outer = new Uint8Array(block + 32)
    for (let index = 0; index < block; index += 1) {
      inner[index] = padded[index] ^ 0x36
      outer[index] = padded[index] ^ 0x5c
    }
    inner.set(message, block)
    outer.set(sha256Bytes(inner), block)
    return sha256Bytes(outer)
  }

  /** HKDF-SHA256: extract then expand one label into `length` bytes. */
  function hkdf(inputKey, salt, info, length) {
    const prk = hmac(salt, inputKey)
    const chunks = []
    let previous = new Uint8Array(0)
    let counter = 1
    let total = 0
    while (total < length) {
      const message = new Uint8Array(previous.length + utf8(info).length + 1)
      message.set(previous)
      message.set(utf8(info), previous.length)
      message[message.length - 1] = counter
      previous = hmac(prk, message)
      chunks.push(previous)
      total += previous.length
      counter += 1
    }
    const output = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      output.set(chunk, offset)
      offset += chunk.length
    }
    return output.subarray(0, length)
  }

  /** Base64url helpers. */
  const b64 = {
    encode(bytes) {
      let text = ''
      for (let index = 0; index < bytes.length; index += 1) text += String.fromCharCode(bytes[index])
      return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    },
    decode(text) {
      const normalized = text.replace(/-/g, '+').replace(/_/g, '/')
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
      const raw = atob(padded)
      const bytes = new Uint8Array(raw.length)
      for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
      return bytes
    },
  }

  global.UipmCrypt = { aesCtr, hmac, hkdf, sha256Bytes, utf8, b64 }
})(typeof globalThis === 'undefined' ? this : globalThis)
