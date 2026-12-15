import assert from 'node:assert/strict'
import test from 'node:test'
import { localAddress, recentOrigins, fitViewport, validSize, filterEvents } from '../dist/shared/preview-tools.js'

test('preview accepts bare local ports and addresses and rejects remote or credentialed URLs', () => {
  assert.equal(localAddress(' 5173 ').href, 'http://localhost:5173/')
  assert.equal(localAddress('localhost:3000/shop?sort=id').pathname, '/shop')
  assert.equal(localAddress('[::1]:8000').origin, 'http://[::1]:8000')
  assert.equal(localAddress('https://127.0.0.1:3001/').protocol, 'https:')
  for (const bad of ['65536', 'localhost.evil.example', 'https://localhost.example.org', 'http://user:pass@localhost',
    'localhost:3000@outside.example', 'file:///etc/hosts', 'data:text/plain,x', '//example.org', null, '']) {
    assert.throws(() => localAddress(bad), /local address/)
  }
})

test('recent connections retain four distinct loopback origins and discard paths, queries and fragments', () => {
  const recent = recentOrigins(['http://localhost:4000/users/2?token=abc#private', 'localhost:4000/other',
    'http://localhost:3000', 'https://example.org', '8080', '8000', '8090'])
  assert.deepEqual(recent, ['http://localhost:4000', 'http://localhost:3000', 'http://localhost:8080', 'http://localhost:8000'])
  assert.deepEqual(recentOrigins({}), [])
})

test('native preview sizing keeps the full viewport within the panel at integer bounds', () => {
  const area = { width: 412, height: 663 }
  assert.deepEqual(fitViewport(area), { ...area, scale: 1 })
  const phone = { width: 390, height: 844 }
  assert.deepEqual(fitViewport({ width: 800, height: 1100 }, phone), { ...phone, scale: 1 })
  for (const target of [phone, { width: 1440, height: 900 }, { width: 2560, height: 2560 }]) {
    assert.equal(validSize(target), true)
    const { width, height, scale } = fitViewport(area, target)
    assert.ok(width <= area.width && height <= area.height)
    assert.ok(Number.isInteger(width) && Number.isInteger(height))
    assert.ok(scale <= 1 && scale > 0)
    assert.ok(Math.abs(width - target.width * scale) < 1 && Math.abs(height - target.height * scale) < 1)
  }
  for (const width of [0, -1, 239, 2561, 500.7, NaN, Infinity, '900']) assert.equal(validSize({ width, height: 500 }), false)
})

test('activity filters keep chronological order and distinguish server errors from browser actions', () => {
  const click = { kind: 'click', label: 'Place order', path: '/' }
  const saved = { kind: 'http', label: 'POST /orders', status: 201 }
  const conflict = { kind: 'http', label: 'POST /orders', status: 409 }
  const failed = { kind: 'http', label: 'GET /inventory', error: 'net::ERR_CONNECTION_REFUSED' }
  const events = [failed, conflict, saved, click]
  assert.deepEqual(filterEvents(events, 'actions', 'Order'), [click])
  assert.deepEqual(filterEvents(events, 'network', 'POST'), [conflict, saved])
  assert.deepEqual(filterEvents(events, 'errors', ''), [failed, conflict])
  assert.deepEqual(filterEvents(events, 'errors', 'refused'), [failed])
  assert.deepEqual(filterEvents(events, 'all', '201'), [saved])
  assert.deepEqual(filterEvents(events, 'all', ''), events)
})
