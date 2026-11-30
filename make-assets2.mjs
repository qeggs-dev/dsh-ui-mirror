/** Same as probe-assets but decodes HTML entities before fetching. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

import { readFileSync, writeFileSync } from 'node:fs'

let source = readFileSync(new URL('./probe-assets.mjs', import.meta.url), 'utf8')
source = source.replace("urls.add(match[1])", "urls.add(match[1].replace(/&amp;/g, '&'))")
source = source.replace("if (url.startsWith('data:') || url.startsWith('#')) continue", "if (url.startsWith('data:') || url.startsWith('#') || url === './') continue")
writeFileSync(new URL('./probe-assets2.mjs', import.meta.url), source)
console.log('written probe-assets2.mjs')
