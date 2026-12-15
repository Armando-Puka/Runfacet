import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FunctionWatch } from '../dist/main/preview/function-watch.js'
import { activityText, liveGraph } from '../dist/renderer/map/live-functions.js'

const fn = (id, start, end, kind = 'function') => ({
  id, kind: 'function', source: { path: 'order.ts', start }, fn: { kind, end },
})
const graph = { id: 'overview', nodes: [fn('submit', 10, 22), fn('validate', 13, 15),
  fn('script', 1, 40, 'module'), { id: 'file', kind: 'module' }], edges: [{ from: 'submit', to: 'validate' }] }
const step = (start, end = start, path = 'order.ts') => JSON.stringify({
  type: 'step', step: { source: { path, start, end }, input: 'sensitive value' },
})
const start = '{"type":"start"}'

test('aggregates positive project execution hits only during live observation', () => {
  const watch = new FunctionWatch(graph)
  const counts = new Map([['submit', 2], ['validate', 1], ['file', 9], ['unknown', 4], ['script', 1]])
  assert.equal(watch.browser(counts, 2), false)
  watch.state.status = 'live'
  assert.equal(watch.browser(new Map([['validate', -1], ['unknown', 4], ['submit', 2.5]]), 0), false)
  assert.equal(watch.browser(counts, 3), true)
  watch.browser(new Map([['submit', 1]]), 0)
  assert.deepEqual(watch.state.hits, [
    { id: 'submit', calls: 3, reports: 0, revision: 2 }, { id: 'validate', calls: 1, reports: 0, revision: 1 },
  ])
  assert.equal(watch.state.unmatched, 3)
  watch.state.paused = true
  assert.equal(watch.browser(counts, 50), false)
  assert.equal(watch.state.revision, 2)
  watch.reset('Save order')
  assert.deepEqual(watch.state.hits, [])
  assert.equal(watch.state.label, 'Save order')
  assert.equal(watch.state.unmatched, 0)
})

test('separates reported steps from browser hits and discards prior actions and payloads', () => {
  const watch = new FunctionWatch(graph)
  watch.state.status = 'live'
  assert.equal(watch.report('run', step(14)), false)
  watch.report('run', start)
  for (const packet of ['{', 'null', step(-1), step(14, 13), step(13, 20, 'wrong.ts'), step(25), step(9, 16)]) {
    assert.equal(watch.report('run', packet), false)
  }
  watch.report('run', step(14))
  watch.report('run', step(13, 15))
  watch.report('run', step(12, 18))
  watch.browser(new Map([['submit', 1]]), 0)
  assert.deepEqual(watch.state.hits.map(activityText), ['2 reported steps', '1 browser hit · 1 reported step'])
  assert.doesNotMatch(JSON.stringify(watch.state), /sensitive value/)
  watch.reset()
  assert.equal(watch.report('run', step(11)), false)
  watch.report('next', start)
  watch.state.paused = true
  assert.equal(watch.report('next', step(11)), false)
  watch.report('next', '{"type":"finish"}')
  watch.state.paused = false
  assert.equal(watch.report('next', step(11)), false)
})

test('does not choose between functions with indistinguishable source ranges', () => {
  const watch = new FunctionWatch({ ...graph, nodes: [...graph.nodes, fn('other', 13, 15)] })
  watch.state.status = 'live'
  watch.report('run', start)
  assert.equal(watch.report('run', step(14)), false)
  assert.deepEqual(watch.state.hits, [])
})

test('shows only static links between observed nodes and keeps offscreen selections visible', () => {
  const nodes = Array.from({ length: 15 }, (_, i) => fn('fn' + i, i + 1, i + 1))
  const edge = { from: 'fn0', to: 'fn1' }
  const map = { ...graph, nodes, edges: [edge, { from: 'fn0', to: 'fn2' }] }
  const watch = new FunctionWatch(map)
  watch.state.status = 'live'
  for (const node of nodes) watch.browser(new Map([[node.id, 1]]), 0)
  const latest = liveGraph(map, watch.state, null, null)
  assert.deepEqual(latest.nodes, nodes.slice(3))
  assert.deepEqual(latest.edges, [])
  const pinned = liveGraph(map, watch.state, null, edge)
  assert.deepEqual(pinned.edges, [edge])
  assert.equal(pinned.nodes.length, 12)
  assert.equal(pinned.hits.size, 15)
  assert.equal(liveGraph(map, watch.state, 'fn2', null).nodes[0], nodes[2])
})

test('binds out-of-order responses, browser stacks, server calls and queries to exact request tokens', () => {
  const watch = new FunctionWatch(graph)
  watch.state.status = 'live'
  watch.reset('Order')
  const first = watch.request(1, 'POST', 'http://localhost:3344/orders?token=private')
  const second = watch.request(2, 'GET', 'http://localhost:3344/stock')
  assert.notEqual(first, second)
  assert.equal(watch.complete(2, 200, false), true)
  assert.equal(watch.backend(second, [{ kind: 'receive' }, { kind: 'finish', duration: 2, aborted: false }]), true)
  assert.equal(watch.backend(first, [
    { kind: 'receive' }, { kind: 'enter', id: 'validate', at: 0.2 },
    { kind: 'query', index: 1, operation: 'SELECT', engine: 'SQLite', at: 0.3, owner: 'validate', sql: 'private' },
  ]), true)
  assert.equal(watch.backend(first, [
    { kind: 'settle', index: 1, failed: true, duration: 1.5, message: 'private' },
    { kind: 'finish', duration: 2.1, aborted: false },
  ]), true)
  watch.complete(1, 409, false)
  assert.equal(watch.initiators(first, ['submit']), false)
  watch.browser(new Map([['submit', 1]]), 0)
  assert.equal(watch.initiators(first, ['submit']), true)
  const [order, stock] = watch.state.requests
  assert.equal(order.path, '/orders')
  assert.equal(order.status, 409)
  assert.equal(stock.status, 200)
  assert.equal(stock.steps.length, 0)
  assert.deepEqual(order.steps[1], { kind: 'query', index: 1, operation: 'SELECT', engine: 'SQLite', at: 0.3,
    owner: 'validate', duration: 1.5, failed: true })
  assert.equal(watch.state.hits.find(hit => hit.id === 'validate').server, 1)
  assert.equal(watch.backend(first, [{ kind: 'enter', id: 'submit', at: 3 }]), false)
  assert.doesNotMatch(JSON.stringify(watch.state), /private|rf-/)
  const projected = liveGraph({ ...graph, edges: [] }, watch.state, null, null)
  assert.equal(projected.nodes.at(-1).label, 'SQLite')
  assert.ok(projected.edges.some(e => e.network && e.from === 'submit' && e.to === 'validate'))
  assert.ok(projected.edges.some(e => e.database && e.from === 'validate'))
})

test('ignores unknown traffic, malformed events and late signals across clicks and pauses', () => {
  const watch = new FunctionWatch(graph)
  watch.state.status = 'live'
  const token = watch.request(10, 'GET', 'http://localhost:4321/items')
  assert.equal(watch.backend('unknown', [{ kind: 'receive' }]), false)
  assert.equal(watch.backend(token, [{ kind: 'enter', id: 'validate', at: 0 }]), false)
  watch.backend(token, [{ kind: 'receive' }])
  assert.equal(watch.backend(token, [
    null, { kind: 'query', index: 2, at: 0, engine: 'SQLite', operation: 'SELECT * FROM users' },
    { kind: 'enter', id: 'unknown', at: 1 }, { kind: 'enter', id: 'validate', at: -1 },
    { kind: 'finish', duration: Infinity },
  ]), false)
  watch.state.paused = true
  assert.equal(watch.backend(token, [{ kind: 'enter', id: 'validate', at: 2 }]), false)
  assert.equal(watch.request(11, 'POST', 'http://localhost:4321/save'), undefined)
  watch.state.paused = false
  watch.reset('Next')
  assert.equal(watch.complete(10, 200, false), false)
  assert.equal(watch.backend(token, [{ kind: 'enter', id: 'validate', at: 2 }]), false)
  assert.deepEqual(watch.state.requests, [])
  assert.deepEqual(watch.state.hits, [])
})
