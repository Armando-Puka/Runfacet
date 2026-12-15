import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { PreviewCoverage } from '../dist/main/preview/preview-coverage.js'

const origin = 'http://localhost:3000'
const source = 'export function handle() { return 42 }'
const script = {
  scriptId: '1', url: origin + '/app.js?session=private', length: source.length,
  executionContextAuxData: { isDefault: true, frameId: 'main' },
}
const call = (count, functionName = 'handle', startOffset = 7) => ({
  functionName, ranges: [{ startOffset, endOffset: source.length, count }],
})
const sample = (id, ...functions) => ({ scriptId: id, functions })

function fixture(t, resolve = async () => () => 'fn-handle', initiator, sourceText = source) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const port = new EventEmitter()
  port.isAttached = () => port.attached
  port.attach = () => { port.attached = true }
  port.detach = () => { port.attached = false; port.emit('detach') }
  const contents = new EventEmitter()
  contents.debugger = port
  contents.isDestroyed = () => false
  contents.getURL = () => origin + '/'
  const messages = []
  const failures = []
  const sources = []
  const network = []
  const samples = [[sample('1', call(99))]] // calls made before watching
  const parsed = (data = {}, session) => port.emit('message', {}, 'Debugger.scriptParsed',
    { ...script, length: sourceText.length, ...data }, session)
  port.sendCommand = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
    if (method === 'Debugger.enable') parsed()
    if (method === 'Network.enable') network.push(params)
    if (method === 'Profiler.takePreciseCoverage') return { result: samples.shift() ?? [] }
    if (method === 'Debugger.getScriptSource') {
      sources.push(params.scriptId)
      return { scriptSource: sourceText }
    }
  }
  const coverage = new PreviewCoverage(contents, () => true, resolve,
    (hits, unmatched) => messages.push({ hits: [...hits], unmatched }), () => failures.push('failed'), initiator)
  t.after(() => coverage.stop())
  const tick = async (...scripts) => {
    samples.push(scripts)
    t.mock.timers.tick(500)
    await setImmediate()
  }
  return { port, contents, coverage, parsed, messages, failures, sources, tick, network }
}

test('live coverage drains startup counts, lazily resolves executed scripts and reports only count deltas', async t => {
  const inputs = []
  const { coverage, port, sources, messages, failures, tick, network } = fixture(t, async input => {
    inputs.push(input)
    return (start, end, name) => start === 7 && end === source.length && name === 'handle' ? 'fn-handle' : undefined
  })
  assert.ok(!port.isAttached())
  await coverage.start()
  assert.deepEqual(network, [])
  await tick(sample('1', call(1, '', 0), call(0)))
  assert.deepEqual(sources, [])
  assert.deepEqual(messages, [])
  await tick(sample('1', call(2), call(3), call(4, 'unknown')))
  await tick(sample('1', call(1)))
  assert.deepEqual(inputs, [{ url: origin + '/app.js', source, sourceMapURL: undefined }])
  assert.deepEqual(sources, ['1'])
  assert.deepEqual(messages, [
    { hits: [['fn-handle', 5]], unmatched: 4 },
    { hits: [['fn-handle', 1]], unmatched: 0 },
  ])
  await coverage.stop()
  await tick(sample('1', call(3)))
  assert.equal(messages.length, 2)
  assert.deepEqual(failures, [])
  assert.equal(port.isAttached(), false)
  assert.equal(port.listenerCount('message'), 0)
})

test('coverage ignores other origins, dependency scripts, subframes, isolated worlds and oversized scripts', async t => {
  const { coverage, parsed, sources, tick } = fixture(t)
  await coverage.start()
  const blocked = [
    { url: 'chrome-extension://abc/a.js' }, { url: 'http://localhost:8080/a.js' },
    { url: 'https://example.org/a.js' }, { url: origin + '/%6eode_modules/a.js' },
    { url: origin + '/@vite/client' }, { length: 4 * 1024 * 1024 }, { scriptLanguage: 'WebAssembly' },
    { executionContextAuxData: { isDefault: true, frameId: 'iframe' } },
    { executionContextAuxData: { isDefault: false, frameId: 'main' } },
  ]
  blocked.forEach((data, i) => parsed({ ...data, scriptId: String(i + 2) }))
  parsed({ scriptId: 'child' }, 'other-session')
  await tick(...blocked.map((_, i) => sample(String(i + 2), call(2))), sample('child', call(2)))
  assert.deepEqual(sources, [])
})

test('navigation discards an in-flight lookup and resolves the new document without breaking same-page navigation', async t => {
  const pending = Promise.withResolvers()
  let first = true
  const { coverage, contents, parsed, messages, tick, sources } = fixture(t, async () => {
    if (!first) return () => 'new'
    first = false
    await pending.promise
    return () => 'old'
  })
  await coverage.start()
  await tick(sample('1', call(1)))
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  parsed()
  pending.resolve()
  await setImmediate()
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  await tick(sample('1', call(2)))
  assert.deepEqual(sources, ['1', '1'])
  assert.deepEqual(messages, [{ hits: [['new', 2]], unmatched: 0 }])
})

test('coverage never takes over an existing debugger or leaves listeners after a failed start', async t => {
  const { coverage, port, contents, failures } = fixture(t)
  port.attach()
  await assert.rejects(coverage.start())
  await coverage.stop()
  assert.equal(port.isAttached(), true)
  port.detach()
  contents.getURL = () => 'https://example.org/'
  await assert.rejects(coverage.start())
  contents.getURL = () => origin
  port.sendCommand = async () => { throw new Error('unavailable') }
  await assert.rejects(coverage.start(), /unavailable/)
  assert.equal(port.isAttached(), false)
  assert.equal(contents.listenerCount('did-start-navigation'), 0)
  assert.deepEqual(failures, [])
})

test('a debugger disconnect or polling failure ends the session and signals exactly once', async t => {
  const { coverage, port, failures, tick } = fixture(t)
  await coverage.start()
  port.detach()
  await tick()
  assert.deepEqual(failures, ['failed'])
  await coverage.start()
  port.sendCommand = async () => { throw new Error('session closed') }
  await tick()
  await tick()
  assert.deepEqual(failures, ['failed', 'failed'])
  assert.equal(port.isAttached(), false)
})

const tokenA = 'rf-00000001-1234-4567-89ab-000000000001'
const tokenB = 'rf-00000002-1234-4567-89ab-000000000002'
const frame = (scriptId = '1', lineNumber = 0, columnNumber = 10) => ({
  scriptId, lineNumber, columnNumber, functionName: 'misleadingName', url: origin + '/private.js',
})
const sendFrames = (port, requestId, callFrames, options = {}) => {
  port.emit('message', {}, 'Network.requestWillBeSent', { requestId, frameId: 'main',
    initiator: { stack: { callFrames } }, ...options })
}
const sendToken = (port, requestId, token) => {
  port.emit('message', {}, 'Network.requestWillBeSentExtraInfo',
    { requestId, headers: { 'X-Runfacet-Request': token, Authorization: 'not retained' } })
}

test('matches initiators in either packet order by token, script and UTF-16 position after emitting hits', async t => {
  const text = 'function outer() {\r\n  const run = () => "🚩" + fetch("/")\n  run()\n}'
  const inner = text.indexOf('() =>')
  const innerEnd = text.indexOf('\n  run()')
  const messages = []
  const f = fixture(t, async ({ url }) => (start, end) =>
    url.endsWith('entry.js') ? 'entry' : start === inner && end === innerEnd ? 'run' : 'outer',
  (token, ids) => messages.push([token, ids, f.messages.length]), text)
  await f.coverage.start()
  assert.deepEqual(f.network, [{ maxPostDataSize: 0 }])
  f.parsed({ scriptId: '2', url: origin + '/entry.js', startLine: 9, startColumn: 20 })
  const frames = [frame('1', 1, innerEnd - text.indexOf('  const') - 1), frame('1', 2, 2), frame('2', 9, 30)]
  sendFrames(f.port, '1.1', frames)
  sendToken(f.port, '1.2', tokenB)
  sendToken(f.port, '1.1', tokenA)
  sendFrames(f.port, '1.2', [frame('1', 2, 2)])
  frames[0].lineNumber = 99
  const fn = (startOffset, endOffset) => ({ functionName: 'anonymous', ranges: [{ startOffset, endOffset, count: 1 }] })
  await f.tick(sample('1', fn(inner, innerEnd), fn(0, text.length)), sample('2', fn(0, text.length)))
  assert.deepEqual(messages, [[tokenA, ['entry', 'outer', 'run'], 1], [tokenB, ['outer'], 1]])
  await f.tick()
  assert.equal(messages.length, 2)
})

test('retains verified positions across coverage batches, discarding redirects and unverified nested ranges', async t => {
  const seen = []
  const { coverage, port, tick } = fixture(t, async () => start => start === 7 ? 'outer' : undefined,
    (token, ids) => seen.push([token, ids]))
  await coverage.start()
  sendFrames(port, 'late-header', [frame()])
  sendToken(port, 'late-frame', tokenB)
  await tick(sample('1', call(1), call(1, 'hidden', 18)))
  assert.deepEqual(seen, [])
  sendToken(port, 'late-header', tokenA)
  sendFrames(port, 'late-frame', [frame()])
  await tick()
  assert.deepEqual(seen, [[tokenA, ['outer']], [tokenB, ['outer']]])
  seen.length = 0
  for (const [id, frames] of [
    ['nested', [frame('1', 0, 22)]], ['invalid-line', [frame('1', 1, 0)]],
    ['past-end', [frame('1', 0, source.length)]], ['negative', [frame('1', 0, -1)]],
    ['unknown', [frame('999')]], ['redirect', [frame()]],
  ]) {
    sendFrames(port, id, frames)
    sendToken(port, id, tokenA)
  }
  sendFrames(port, 'redirect', [frame()], { redirectResponse: {} })
  sendFrames(port, 'subframe', [frame()], { frameId: 'child' })
  sendToken(port, 'subframe', tokenA)
  sendFrames(port, 'invalid', [frame()])
  sendToken(port, 'invalid', 'untrusted')
  await tick(sample('1', call(1)))
  assert.deepEqual(seen, [])
})

test('pending initiators expire and cannot cross a document change or profiler restart', async t => {
  const seen = []
  const { coverage, port, tick, contents, parsed } = fixture(t, undefined, (...args) => seen.push(args))
  await coverage.start()
  sendToken(port, 'navigation', tokenA)
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  parsed()
  sendFrames(port, 'navigation', [frame()])
  await tick(sample('1', call(1)))
  sendFrames(port, 'restart', [frame()])
  await coverage.stop()
  assert.equal(port.listenerCount('message'), 0)
  await coverage.start()
  sendToken(port, 'restart', tokenB)
  sendToken(port, 'expired', tokenA)
  for (let i = 0; i < 20; i++) await tick()
  sendFrames(port, 'expired', [frame()])
  await tick(sample('1', call(1)))
  assert.deepEqual(seen, [])
})
