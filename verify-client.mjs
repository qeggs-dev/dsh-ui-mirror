/** Confirm the served Settings page bundle carries the current feature set. */
const MIRROR = `http://127.0.0.1:${process.argv[2] ?? '8081'}`

const first = await fetch(`${MIRROR}/`, { redirect: 'manual' })
if (first.status !== 303) throw new Error(`mirror root answered ${first.status}`)
const exchange = await fetch(first.headers.get('location'), { redirect: 'manual' })
const cookie = (exchange.headers.getSetCookie?.() ?? []).map((line) => line.split(';')[0]).find((line) => /^[^=]+=v\d+\./.test(line))
const html = await (await fetch(`${MIRROR}/`, { headers: { cookie } })).text()
const raw = [...html.matchAll(/href="(plugins\/\?\?[^"]+)"/g)].map((match) => match[1]).find((href) => href.includes('dsh-ui-port-mirror'))
const response = await fetch(new URL(raw.replace(/&amp;/g, '&'), MIRROR), { headers: { cookie } })
const text = await response.text()
console.log(`client bundle ${response.status} bytes=${text.length}`)

const needles = [
  'sidebar.footer.action',
  'settings.section',
  'confirmShort',
  'FooterToggle',
  'EventSource',
  'hostLabel',
  'qrTitle',
  'revoke',
  'portsHint',
  'qrHoverTitle',
  'pendingTitle',
  'rememberDevice',
  'approve',
  'deny',
  'devices',
  'pendingShort',
  'data-uipm-qr-pop',
  'requestTitle',
  'shell.overlay',
  'ui-port-mirror-request',
  'settings.section.icon',
  'MirrorIcon',
  'mirrorFeed',
  'useMirrorState',
  'guard?.claims',
]
for (const needle of needles) {
  console.log(`  ${needle}: ${text.includes(needle)}`)
}
if (response.status !== 200) throw new Error('client bundle did not load')
if (!needles.every((needle) => text.includes(needle))) throw new Error('client bundle is stale')

// One shared feed, three consumers, and no residual pending polling.
const consumers = (text.match(/useMirrorState\(/g) ?? []).length
if (consumers < 3) throw new Error(`shared state hook used ${consumers} times, expected 3`)
if (/setInterval\([^)]*,\s*2000\)/.test(text)) throw new Error('a 2 s interval is still present')
if (/fetch\('\/ui-port-mirror\/pending',\s*\{\s*cache/.test(text)) {
  throw new Error('a GET poll of /ui-port-mirror/pending is still present')
}
console.log(`shared feed consumers: ${consumers}`)
console.log('OK')

