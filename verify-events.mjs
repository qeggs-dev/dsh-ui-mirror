/** Verify the state push: open the event stream, change the port, expect a frame. */
const REAL = process.env.DSH_WEB_URL ?? 'http://127.0.0.1:8081'

const abort = new AbortController()
const response = await fetch(`${REAL}/ui-port-mirror/events`, { signal: abort.signal, headers: { accept: 'text/event-stream' } })
console.log(`stream ${response.status} ${response.headers.get('content-type')}`)
const reader = response.body.getReader()
const decoder = new TextDecoder()
let buffer = ''
const frames = []

async function nextFrame(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const split = buffer.indexOf('\n\n')
    if (split !== -1) {
      const frame = buffer.slice(0, split)
      buffer = buffer.slice(split + 2)
      if (frame.includes('data: ')) {
        const line = frame.split('\n').find((entry) => entry.startsWith('data: '))
        if (line !== undefined) return JSON.parse(line.slice(6))
      }
      continue
    }
    const read = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), deadline - Date.now())),
    ])
    if (read.timeout === true) break
    if (read.done === true) break
    buffer += decoder.decode(read.value, { stream: true })
  }
  return undefined
}

const initial = await nextFrame()
console.log('initial frame:', initial === undefined ? 'none' : JSON.stringify({ enabled: initial.enabled, port: initial.port, listening: initial.listening }))

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token
async function save(patch) {
  const reply = await fetch(`${REAL}/ui-port-mirror/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(patch),
  })
  return reply.status
}

console.log('POST port 8083 ->', await save({ port: 8083 }))
const moved = await nextFrame()
console.log('pushed frame:', moved === undefined ? 'none' : JSON.stringify({ port: moved.port, listening: moved.listening }))

console.log('POST port 8081 ->', await save({ port: 8081 }))
const back = await nextFrame()
console.log('pushed frame:', back === undefined ? 'none' : JSON.stringify({ port: back.port, listening: back.listening }))

abort.abort()
console.log('ok:', moved?.port === 8083 && back?.port === 8081)
