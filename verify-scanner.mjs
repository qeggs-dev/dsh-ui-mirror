/** Check the scanner shell: markup, camera hooks, approval wait, and assets. */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

const LAN = process.env.LAN_IP ?? '192.168.0.113'
const BASE = `https://${LAN}:8443`

// A browser navigation sends these; the mirror only serves the shell to documents.
const page = await fetch(`${BASE}/`, { headers: { accept: 'text/html', 'sec-fetch-dest': 'document' } })
const html = await page.text()
console.log(`shell ${page.status} bytes=${html.length}`)
const needles = [
  '连接 DSH',
  '打开摄像头扫描',
  'getUserMedia',
  'jsQR',
  'facingMode',
  'ticketFromText',
  '复制链接',
  '摄像头已打开',
  '正在请求摄像头权限',
  "stage.style.display = 'block'",
  'id="stage"',
  'id="status"',
  'maxZoom',
  'toggleZoom',
  '已放大',
  'onPreviewTap',
  'pollClaim',
  'tryRemember',
  '等待电脑上确认',
  'uipm.remember',
  'data-theme',
  'theme-toggle',
  'prefers-color-scheme',
  'uipm.theme',
  'prefers-reduced-motion',
]
for (const needle of needles) {
  console.log(`  ${needle}: ${html.includes(needle)}`)
}

for (const asset of ['sha256.js', 'jsqr.js']) {
  const response = await fetch(`${BASE}/__mirror/assets/${asset}`)
  const body = await response.text()
  console.log(`asset ${asset}: ${response.status} bytes=${body.length}`)
}

const missing = await fetch(`${BASE}/__mirror/assets/nope.js`)
console.log(`asset nope.js: ${missing.status} (expect 404)`)
