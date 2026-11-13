/** Exercise the stop switch: disable, verify the port is released, enable again. */
const REAL = 'http://127.0.0.1:10566'

const token = (await (await fetch(`${REAL}/ui-port-mirror/token`)).json()).token

async function save(patch) {
  const response = await fetch(`${REAL}/ui-port-mirror/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-ui-port-mirror': token },
    body: JSON.stringify(patch),
  })
  const body = await response.json()
  console.log('POST', JSON.stringify(patch), '->', response.status,
    JSON.stringify({ enabled: body.enabled, port: body.port, listening: body.listening, error: body.error }))
  return body
}

async function probe(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(3000) })
    return `${port} -> HTTP ${response.status}`
  } catch (error) {
    return `${port} -> unreachable (${error.cause?.code ?? error.name})`
  }
}

console.log('initial:', await probe(8081))
await save({ port: 8082 })
console.log('after move:', await probe(8082), '|', await probe(8081))

await save({ enabled: false })
console.log('after disable:', await probe(8082))

await save({ enabled: true })
console.log('after enable:', await probe(8082))

await save({ port: 8081 })
console.log('back:', await probe(8081), '|', await probe(8082))
