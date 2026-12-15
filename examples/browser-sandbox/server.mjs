import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initialStock, reserve } from './reservation.mjs'

const page = await readFile(new URL('index.html', import.meta.url))
const inventory = await readFile(new URL('inventory.mjs', import.meta.url))
const traces = await mkdtemp(join(tmpdir(), 'runfacet-reservations-'))
let available = initialStock
let number = 0
const host = '127.0.0.1'
const server = createServer(async (request, response) => {
  const origin = 'http://' + host + ':' + server.address().port
  const reply = (status, data) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify(data))
  }
  if (request.headers.host !== new URL(origin).host || (request.headers.origin && request.headers.origin !== origin)) {
    reply(403, { error: 'Open the sandbox using its printed loopback URL.' })
    return
  }
  if (request.method === 'GET' && request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(page)
    return
  }
  if (request.method === 'GET' && request.url === '/inventory.mjs') {
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(inventory)
    return
  }
  if (request.method === 'GET' && request.url === '/stock') {
    reply(200, { available })
    return
  }
  if (request.method === 'POST' && request.url === '/reset') {
    available = initialStock
    reply(200, { available })
    return
  }
  if (request.method !== 'POST' || request.url !== '/reserve') {
    reply(404, { error: 'Unknown route.' })
    return
  }

  try {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 512) {
        reply(413, { error: 'Quantity payload is too large.' })
        return
      }
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const quantity = body?.quantity
    if (typeof quantity !== 'string' || quantity.length > 30) {
      reply(400, { error: 'Quantity must be a short string.' })
      return
    }
    const start = body.fresh === true ? initialStock : available
    const stream = request.headers.accept === 'application/x-ndjson'
    const emit = packet => { if (stream) response.write(JSON.stringify(packet) + '\n') }
    if (stream) response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
    const { accepted, code, remaining, trace } = reserve(quantity, start, step => emit({ step }))
    const file = join(traces, 'reservation-' + ++number + '.json')
    writeFileSync(file, JSON.stringify(trace, null, 2) + '\n', { mode: 0o600 })
    if (body.fresh !== true) available = remaining
    console.log('Trace saved to ' + file)
    if (stream) {
      emit({ result: { available: remaining, code } })
      response.end()
    } else reply(accepted ? 201 : code === 'INVALID_QUANTITY' ? 422 : 409, { available: remaining, code })
  } catch (error) {
    if (response.headersSent) {
      response.end(JSON.stringify({ error: 'The sandbox could not save its trace.' }) + '\n')
    } else if (error instanceof SyntaxError) reply(400, { error: 'Send a JSON object with a quantity.' })
    else {
      console.error(error.message)
      reply(500, { error: 'The sandbox could not save its trace. Check the terminal.' })
    }
  }
})
server.listen(0, host, () => {
  console.log('App preview  http://' + host + ':' + server.address().port)
  console.log('Trace folder ' + traces)
})
