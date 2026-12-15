import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createOrder, readStock, restock } from './store.mjs'

const html = await readFile(new URL('./index.html', import.meta.url))
const script = await readFile(new URL('./orders.mjs', import.meta.url))
const host = '127.0.0.1'
const server = createServer(serveRequest)
server.listen(0, host, () => console.log(`Order desk  http://${host}:${server.address().port}/`))

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function serveRequest(request, response) {
  const address = host + ':' + server.address().port
  response.setHeader('Cache-Control', 'no-store')
  if (request.headers.host !== address || (request.headers.origin && request.headers.origin !== 'http://' + address)) {
    return sendJson(response, 403, { error: 'Open the local Order desk URL.' })
  }
  try {
    if (request.method === 'GET' && request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return response.end(html)
    }
    if (request.method === 'GET' && request.url === '/orders.mjs') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      return response.end(script)
    }
    if (request.method === 'GET' && request.url === '/stock') return sendJson(response, 200, readStock())
    if (request.method === 'POST' && request.url === '/restock') return sendJson(response, 200, restock())
    if (request.method !== 'POST' || request.url !== '/orders') {
      return sendJson(response, 404, { error: 'Unknown route.' })
    }
    let body = ''
    for await (const chunk of request) {
      if (body.length + chunk.length > 256) return sendJson(response, 413, { error: 'Order is too large.' })
      body += chunk
    }
    const quantity = JSON.parse(body)?.quantity
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      return sendJson(response, 400, { error: 'Choose a whole number of lamps.' })
    }
    const receipt = createOrder(quantity)
    sendJson(response, receipt.error ? 409 : 201, receipt)
  } catch (error) {
    if (error instanceof SyntaxError) return sendJson(response, 400, { error: 'Expected a JSON order.' })
    sendJson(response, 500, { error: 'Unable to process the order.' })
  }
}
