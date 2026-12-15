import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import * as modules from 'node:module'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { requestHeader } from '../dist/backend/backend-protocol.js'
import { BackendRunner, backendManifest } from '../dist/backend/backend-runner.js'
import { analyzeFunctions } from '../dist/analysis/function-analysis.js'
import { addFunctions } from '../dist/analysis/function-graph.js'

const repo = { kind: 'local', root: fileURLToPath(new URL('../', import.meta.url)) }
const entry = 'examples/order-desk/server.mjs'
const store = 'examples/order-desk/store.mjs'
const sources = new Map()
for (const path of [entry, store]) sources.set(path, await readFile(join(repo.root, path), 'utf8'))
const nodes = [...sources].map(([path, text], index) => ({
  kind: 'module', id: 'file-' + index, detail: path, source: { path, start: 1, end: 1 },
  sourceHash: createHash('sha256').update(text).digest('hex'),
}))
const graph = { nodes, edges: [], project: {} }
addFunctions(graph, analyzeFunctions(sources, (_, name) => name === './store.mjs' ? store : undefined))
const labels = new Map(nodes.map(node => [node.id, node.label]))

test('a launch requires a local checkout and an unchanged, indexed entry file', async () => {
  for (const kind of ['remote', 'pull', 'experiment']) {
    await assert.rejects(backendManifest({ ...repo, kind }, graph, entry), /local workspace/)
  }
  await assert.rejects(backendManifest(repo, graph, '../server.mjs'), /indexed/)
  const stale = structuredClone(graph)
  stale.nodes[0].sourceHash = '0'.repeat(64)
  await assert.rejects(backendManifest(repo, stale, entry), /changed/)
  const missing = 'examples/order-desk/' + randomUUID() + '.mjs'
  stale.nodes[0].source.path = missing
  await assert.rejects(backendManifest(repo, stale, missing), { code: 'ENOENT' })
})

test('stopping during entry validation cancels startup and prevents another launch', async () => {
  const runner = new BackendRunner(assert.fail, assert.fail)
  const pending = runner.start(repo, graph, entry)
  runner.stop()
  await assert.rejects(pending, /canceled/)
  await assert.rejects(runner.start(repo, graph, entry), /canceled/)
})

function checkRequest(events, functions, statements) {
  assert.deepEqual(events[0], { kind: 'receive' })
  assert.equal(events.at(-1).kind, 'finish')
  assert.equal(events.at(-1).aborted, false)
  assert.deepEqual(events.filter(e => e.kind === 'enter').map(e => labels.get(e.id)), functions)
  const queries = events.filter(e => e.kind === 'query')
  assert.deepEqual(queries.map(e => [e.operation, labels.get(e.owner)]), statements)
  assert.equal(events.length, 2 + functions.length + 2 * statements.length)
  const completed = events.filter(e => e.kind === 'settle')
  for (const [i, query] of queries.entries()) {
    assert.equal(query.engine, 'SQLite')
    assert.equal(query.index, i + 1)
    assert.equal(completed[i].index, query.index)
    assert.equal(completed[i].failed, false)
  }
  // An exact allowlist catches SQL, argument, payload and exception fields,
  // including raw data that would not be caught by a keyword search.
  const fields = {
    receive: ['kind'], enter: ['at', 'id', 'kind'],
    query: ['at', 'engine', 'index', 'kind', 'operation', 'owner'],
    settle: ['duration', 'failed', 'index', 'kind'], finish: ['aborted', 'duration', 'kind'],
  }
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), fields[event.kind])
    const time = event.at ?? event.duration
    if (event.kind !== 'receive') assert.ok(Number.isFinite(time) && time >= 0)
  }
}

test('the launched order desk correlates parallel HTTP requests, SQLite transactions and responses', {
  skip: !modules.registerHooks && 'Requires synchronous Node module hooks',
  timeout: 30_000,
}, async t => {
  // Some CI sandboxes disallow even loopback sockets. Probe that permission
  // separately so a real child-process startup failure always fails the test.
  const socket = createServer()
  try {
    socket.listen(0, '127.0.0.1')
    await once(socket, 'listening')
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Loopback sockets are disabled')
    throw error
  } finally {
    socket.close()
  }

  const traces = new Map()
  const errors = []
  const runner = new BackendRunner((token, batch) => {
    if (!traces.has(token)) traces.set(token, [])
    traces.get(token).push(...batch)
  }, error => errors.push(error))
  t.after(() => runner.stop())
  const origin = await runner.start(repo, graph, entry)
  assert.equal(runner.accepts(origin + '/orders'), true)
  assert.equal(runner.accepts(origin.replace('127.0.0.1', 'example.com')), false)
  assert.equal(runner.accepts(origin.replace('http:', 'https:')), false)
  assert.equal(runner.accepts(origin.replace('127.0.0.1', 'user@127.0.0.1')), false)
  await (await fetch(origin + '/stock')).json()
  await (await fetch(origin + '/stock', { headers: { [requestHeader]: 'rf-invalid' } })).json()

  const success = 'rf-' + randomUUID()
  const conflict = 'rf-' + randomUUID()
  const invalid = 'rf-' + randomUUID()
  async function order(token, body, expected) {
    const result = await fetch(origin + '/orders', { method: 'POST', body,
      headers: { [requestHeader]: token, 'Content-Type': 'application/json' } })
    assert.equal(result.status, expected)
    return result.json()
  }
  const [receipt, rejected] = await Promise.all([
    order(success, '{"quantity":2}', 201),
    order(conflict, '{"quantity":90}', 409),
    order(invalid, 'private-invalid-body', 400),
  ])
  assert.deepEqual(receipt, { id: 1, quantity: 2, total: 9600, price: 4800, available: 6 })
  assert.match(rejected.error, /Insufficient stock/)
  assert.equal((await (await fetch(origin + '/stock')).json()).available, 6)

  // The response and the signal closing its trace use separate transports.
  const tokens = [success, conflict, invalid]
  const deadline = Date.now() + 3000
  while (Date.now() < deadline && !tokens.every(token => traces.get(token)?.at(-1).kind === 'finish')) await wait(10)
  assert.deepEqual(new Set(traces.keys()), new Set(tokens))
  checkRequest(traces.get(success),
    ['serveRequest', 'createOrder', 'readStock', 'takeUnits', 'saveOrder', 'sendJson'],
    [['BEGIN', 'createOrder'], ['SELECT', 'readStock'], ['UPDATE', 'takeUnits'], ['INSERT', 'saveOrder'], ['COMMIT', 'createOrder']])
  checkRequest(traces.get(conflict), ['serveRequest', 'createOrder', 'readStock', 'sendJson'],
    [['BEGIN', 'createOrder'], ['SELECT', 'readStock'], ['ROLLBACK', 'createOrder']])
  checkRequest(traces.get(invalid), ['serveRequest', 'sendJson'], [])

  // Verify the launched HTTP server actually releases its sockets.
  const endpoint = new URL(origin)
  const client = createConnection({ host: endpoint.hostname, port: Number(endpoint.port) })
  t.after(() => client.destroy())
  await once(client, 'connect')
  const closed = once(client, 'close').catch(error => {
    if (error.code !== 'ECONNRESET') throw error
  })
  runner.stop()
  assert.equal(runner.accepts(origin), false)
  await closed
  assert.deepEqual(errors, [])
  for (const [path, text] of sources) assert.equal(await readFile(join(repo.root, path), 'utf8'), text)
})
