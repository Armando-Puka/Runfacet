import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardLabels, readableName } from '../dist/renderer/map/map-labels.js'

const file = path => ({
  id: path, kind: 'module', label: path.split('/').at(-1), detail: path, source: { path, start: 1, end: 1 },
})

const fn = (path, name, kind = 'function', options = {}) => ({
  id: path + name, parent: path, label: name, kind: 'function', detail: path + ':2',
  source: { path, start: 2, end: 2 }, fn: { kind, exported: false, inbound: 0, ...options },
})

test('canvas titles surface the intent of symbols without changing their identifiers or paths', () => {
  const node = fn('src/client/http.ts', 'parseHTTPResponse')
  assert.equal(readableName(node), 'Parse HTTP response')
  assert.equal(node.label, 'parseHTTPResponse')
  assert.equal(node.source.path, 'src/client/http.ts')
  assert.equal(readableName(fn('api.ts', 'Client.constructor', 'constructor')), 'Create Client')
  assert.equal(readableName(fn('app.ts', 'loadItems › filter', 'callback')), 'Load items · Filter')
  assert.equal(readableName(fn('app.ts', 'Module scope', 'module')), 'Top-level calls')
  assert.equal(readableName({ kind: 'logic', label: 'src/add-to-cart.ts:12', source: { path: 'src/add-to-cart.ts' } }), 'Add to cart')
  assert.equal(readableName({ kind: 'logic', label: 'Check HTTP request ID' }), 'Check HTTP request ID')
})

test('file cards highlight real named exports, falling back to locally defined functions', () => {
  const module = file('src/billing/payment-loader.ts')
  const helpers = [fn(module.id, 'parseData', 'arrow', { inbound: 4 }), fn(module.id, 'Module scope', 'module')]
  const nodes = [...helpers, fn(module.id, 'submitPayment', 'function', { exported: true })]
  const card = cardLabels([module], nodes).get(module.id)
  assert.equal(card.title, 'Payment loader')
  assert.equal(card.count, 3)
  assert.equal(card.representative.label, 'submitPayment')
  assert.equal(cardLabels([module], helpers).get(module.id).representative.label, 'parseData')
  assert.equal(cardLabels([module], [fn(module.id, 'click', 'callback')]).get(module.id).representative, undefined)
})

test('compact labels disambiguate repeated folders, file names and function owners', () => {
  const folder = label => ({ id: label, kind: 'folder', label })
  const labels = nodes => [...cardLabels(nodes, nodes).values()]
  assert.equal(readableName(folder('src/ui')), 'User interface')
  assert.equal(readableName(file('src/orders/index.tsx')), 'Orders')
  assert.deepEqual(labels([folder('src/orders/forms'), folder('src/users/forms')]).map(x => x.title),
    ['Orders · Forms', 'Users · Forms'])
  const files = ['src/client/api/orders/index.ts', 'src/server/api/orders/index.ts']
  assert.deepEqual(labels(files.map(file)).map(x => x.title), ['Client · Orders', 'Server · Orders'])
  assert.deepEqual(labels(files.map(path => fn(path, 'submit'))).map(x => x.module),
    ['Client · Orders', 'Server · Orders'])
})
