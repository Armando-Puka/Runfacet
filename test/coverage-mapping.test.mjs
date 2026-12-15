import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { Session } from 'node:inspector/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { coverageResolver } from '../dist/main/preview/coverage-mapping.js'
import { analyzeFunctions } from '../dist/analysis/function-analysis.js'
import { addFunctions } from '../dist/analysis/function-graph.js'

function fixture(files, root = '/project', hash = true) {
  const sources = new Map(Object.entries(files))
  const nodes = [...sources].map(([path, source], i) => ({
    kind: 'module', id: 'file-' + i, detail: path, source: { path, start: 1, end: 1 },
    sourceHash: hash ? createHash('sha256').update(source).digest('hex') : undefined,
  }))
  const map = { nodes, edges: [], project: {} }
  addFunctions(map, analyzeFunctions(sources, () => {}))
  const resolve = coverageResolver({ root }, map)
  const find = (name, path) => nodes.find(n => n.label === name && (!path || n.source.path === path))
  return { resolve, find }
}

async function v8Functions(source, url) {
  // Local in-process profiler. Only evaluate the fixed fixture below.
  const session = new Session()
  session.connect()
  try {
    await session.post('Profiler.enable')
    await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
    runInNewContext(source, {}, url)
    const { result } = await session.post('Profiler.takePreciseCoverage')
    return result.find(script => script.url === url).functions
  } finally {
    session.disconnect()
  }
}

test('maps real V8 ranges for methods, constructors, nested arrows and Unicode offsets from a subdirectory mount', async () => {
  const path = 'examples/browser-sandbox/client.js'
  const url = 'http://127.0.0.1:4321/client.js?v=2'
  const source = `// 🍊
function sum(a,b){ return a+b }
class Cart {
  constructor() {}
  static order(){ return sum(2,3) }
  read = () => Cart.order()
}
const nested = () => () => 1
new Cart().read()
nested()()`
  const { resolve, find } = fixture({ [path]: source, 'other/client.js': 'function sum(){}' })
  const lookup = await resolve({ url, source })
  assert.equal(source.slice(find('Cart.order').fn.startOffset, find('Cart.order').fn.endOffset), 'static order(){ return sum(2,3) }')
  const observed = []
  for (const { ranges, functionName } of await v8Functions(source, url)) {
    const { startOffset, endOffset, count } = ranges[0]
    if (!count) continue
    const id = lookup(startOffset, endOffset, functionName)
    if (id) observed.push(id)
  }
  const expected = ['sum', 'Cart.constructor', 'Cart.order', 'Cart.read', 'nested', 'anonymous']
  assert.deepEqual(observed.sort(), expected.map(name => find(name, path).id).sort())
  assert.equal(lookup(0, source.length, ''), undefined)
  assert.equal(lookup(3, 20, 'sum'), undefined)
  assert.equal(lookup(0, source.length + 1, 'sum'), undefined)
})

test('accepts the V8 start after export and distinguishes same-line arrows by position', async () => {
  const source = 'export default function run(){}\r\nconst a=()=>1,b=()=>2'
  const { resolve, find } = fixture({ 'src/entry.mjs': source })
  const lookup = await resolve({ url: 'https://localhost:8000/src/entry.mjs', source })
  const end = source.indexOf('}') + 1
  assert.equal(lookup(source.indexOf('function'), end, 'run'), find('run').id)
  assert.equal(lookup(source.indexOf('function'), end - 1, 'run'), undefined)
  assert.equal(lookup(source.indexOf('()=>1'), source.indexOf(',b'), ''), find('a').id)
  assert.equal(lookup(source.indexOf('()=>2'), source.length, ''), find('b').id)
})

test('uses the inline source map from a real TypeScript transform and verifies its original content', async () => {
  const source = `export function run(x: number) { return twice(x) }
const twice = (a: number) => a*2
export class Task { static start(){ return run(3) } }`
  const { resolve, find } = fixture({ 'src/code.ts': source })
  const js = ts.transpileModule(source, {
    fileName: 'src/code.ts',
    compilerOptions: { inlineSourceMap: true, inlineSources: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  }).outputText
  const url = 'http://[::1]:3000/src/code.ts?t=987'
  const sourceMapURL = js.split('sourceMappingURL=')[1].trim()
  const lookup = await resolve({ url, source: js, sourceMapURL })
  assert.equal(lookup(js.indexOf('function run'), js.indexOf('}') + 1, 'run'), find('run').id)
  assert.equal(lookup(js.indexOf('(a) =>'), js.indexOf(';', js.indexOf('=>')), 'twice'), find('twice').id)
  assert.equal(lookup(js.indexOf('start()'), js.lastIndexOf('}') - 1, 'start'), find('Task.start').id)
  const content = JSON.parse(Buffer.from(sourceMapURL.split(',')[1], 'base64').toString())
  const modified = data => resolve({ url, source: js, sourceMapURL: 'data:application/json;charset=utf-8,' +
    encodeURIComponent(JSON.stringify({ ...content, ...data })) })
  assert.ok(await modified({ sources: ['/project/src/code.ts'] }))
  assert.equal(await modified({ sourcesContent: [source.replace('2', '3')] }), undefined)
  assert.equal(await modified({ sourcesContent: [] }), undefined)
  assert.equal(await modified({ sources: ['https://other.test/src/code.ts'] }), undefined)
  assert.equal(await modified({ sources: ['http://[::1]:3001/src/code.ts'] }), undefined)
  assert.equal(await modified({ sources: ['file:///outside/src/code.ts'] }), undefined)
  assert.equal(await modified({ mappings: 'bad!' }), undefined)
  assert.equal(await resolve({ url, source: js, sourceMapURL: '/src/code.js.map' }), undefined)
})

test('rejects ambiguous duplicates, changed source, dependencies and nonlocal script origins', async () => {
  const source = 'function same(){}'
  const { resolve } = fixture({ 'a/x.js': source, 'b/x.js': source, 'node_modules/library/x.js': source })
  const base = 'http://localhost/'
  assert.equal(await resolve({ url: base + 'x.js', source }), undefined)
  assert.equal(await resolve({ url: base + 'a/x.js', source: source + ' ' }), undefined)
  assert.ok(await resolve({ url: base + 'a/x.js', source }))
  for (const url of ['file:///project/a/x.js', 'http://user@localhost/a/x.js', 'http://remote.test/a/x.js',
    base + 'node_modules/library/x.js', base + 'unknown.js', base + '@fs/outside/a/x.js']) {
    assert.equal(await resolve({ url, source }), undefined)
  }
})

test('without a stored digest, reads only eligible, matching regular files inside the checkout', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'runfacet-coverage-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = 'const test = () => 9'
  const url = 'http://localhost/test.js'
  const { resolve } = fixture({ 'test.js': source, 'link.js': source }, root, false)
  await writeFile(join(root, 'test.js'), source)
  await symlink(join(root, 'test.js'), join(root, 'link.js'))
  assert.ok(await resolve({ url, source }))
  assert.equal(await resolve({ url: 'http://localhost/link.js', source }), undefined)
  await writeFile(join(root, 'test.js'), source + ' // changed')
  assert.equal(await resolve({ url, source }), undefined)
})
