import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { canPlace } from '../dist/renderer/map/routing.js'
import { addFunctions } from '../dist/analysis/function-graph.js'
import { buildProjectMap } from '../dist/analysis/import-map.js'
import { createInvestigation } from '../dist/main/runs/investigation.js'
import { ProjectIndex } from '../dist/analysis/project-index.js'
import { localRepository, readSource } from '../dist/main/repository.js'
import { functionPage, indexFor } from '../dist/renderer/map/function-view.js'
import { arrange, bounds, cardHeight, cardWidth, pathsFrom, shortestPath } from '../dist/renderer/map/map-layout.js'

async function checkout(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'runfacet-functions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '--quiet', '--template='], { cwd: root })
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return localRepository(root)
}

// Enough files to exercise folder summaries as well as individual file links.
const documents = Object.fromEntries(Array.from({ length: 11 }, (_, i) => ['docs/' + i + '.md', 'Notes']))

test('call analysis preserves folder evidence and traces aliased calls independently of imports', async t => {
  const repo = await checkout(t, {
    ...documents,
    'tsconfig.json': '{"compilerOptions":{"paths":{"@lib/*":["./lib/*"]}}}',
    'src/main.ts': [
      'import { quote as price } from "@lib/pricing"',
      'import { audit } from "@lib/audit"',
      'export function checkout(n: number) {',
      '  audit(n)',
      '  const first = price(n)',
      '  return first + price(n - 1)',
      '}',
      'export function run(n: number) {',
      '  if (n > 1) return run(n - 1)',
      '  return checkout(n)',
      '}',
      'run(3)',
    ].join('\n'),
    'lib/audit.ts': 'export function audit(n: number) {}',
    'lib/pricing.ts': 'import { fee } from "./fee.js"\nexport const quote = (n: number) => n + fee(n)',
    'lib/fee.ts': 'export function fee(n: number) { return n / 10 }',
  })
  let early
  const map = await buildProjectMap(repo, undefined, graph => { early = structuredClone(graph) })
  assert.equal(early.project.functionScan, 'scanning')
  assert.equal(map.project.functionScan, 'ready')
  assert.equal(map.id, early.id)
  assert.equal(map.project.imports, 3)
  assert.equal(map.project.imports, early.project.imports)
  assert.equal(map.project.files, early.project.files)
  assert.deepEqual(map.project.composition, early.project.composition)
  assert.deepEqual(map.edges.slice(0, early.edges.length), early.edges)
  const summary = map.edges.find(edge => edge.members)
  assert.equal(summary.members.length, 2)
  for (const i of summary.members) assert.equal(map.edges[i].source.path, 'src/main.ts')

  const { files, children } = indexFor(map)
  const main = files.get('src/main.ts')
  const symbols = map.nodes.filter(node => node.kind === 'function')
  const named = name => symbols.find(node => node.label === name)
  const moduleScope = symbols.find(node => node.fn.kind === 'module')
  const run = named('run'), checkoutNode = named('checkout'), quote = named('quote'), fee = named('fee')
  assert.equal(main.functionCount, 3)
  assert.equal(children.get(main.id).length, main.functionCount)
  assert.equal(moduleScope.parent, main.id)
  assert.equal(quote.parent, files.get('lib/pricing.ts').id)
  assert.equal(map.project.functions, 5)
  assert.equal(map.project.calls, 7)
  assert.equal(map.project.crossFileCalls, 4)
  assert.equal(checkoutNode.fn.outbound, 2)
  assert.equal(quote.fn.inbound, 1)
  assert.equal(run.fn.recursive, true)
  assert.deepEqual(map.edges.find(edge => edge.from === run.id && edge.to === run.id).sites, [9])
  const repeated = map.edges.filter(edge => edge.from === checkoutNode.id && edge.to === quote.id)
  assert.equal(repeated.length, 1)
  assert.deepEqual(repeated[0].sites, [5, 6])
  assert.deepEqual(repeated[0].source, { path: 'src/main.ts', start: 5, end: 5 })
  for (const line of repeated[0].sites) {
    const source = await readSource(repo, { path: repeated[0].source.path, start: line, end: line })
    assert.match(source.lines[line - source.offset - 1], /price\(/)
  }
  assert.deepEqual(shortestPath(map.edges, moduleScope.id, fee.id),
    [moduleScope.id, run.id, checkoutNode.id, quote.id, fee.id])
  assert.deepEqual(shortestPath(map.edges, fee.id, run.id), [])
  assert.ok(!pathsFrom(map.edges, main.id).has(quote.id))
  assert.ok(!pathsFrom(map.edges, run.id).has(files.get('lib/fee.ts').id))
  assert.deepEqual(shortestPath(map.edges, summary.from, summary.to), [])
})

test('function discovery excludes ignored dependencies, failed parses and non-source files', async t => {
  const repo = await checkout(t, {
    '.gitignore': 'generated/',
    'generated/file.ts': 'export function generated() {}',
    'vendor/node_modules/package/file.js': 'export function dependency() {}',
    'types.d.ts': 'export declare function typeOnly(): void',
    'readme.md': 'function example() {}',
    'broken.ts': 'function broken( {',
    'empty.js': '',
  })
  const map = await buildProjectMap(repo, undefined, () => {})
  assert.equal(map.project.functionScan, 'ready')
  assert.equal(map.project.functions, 0)
  assert.equal(map.project.calls, 0)
  assert.equal(map.project.unparsed, 1)
  assert.deepEqual(map.nodes.map(node => node.detail), ['.gitignore', 'broken.ts', 'empty.js', 'readme.md', 'types.d.ts'])
  for (const node of map.nodes) {
    if (node.detail === 'empty.js') assert.equal(node.functionCount, 0)
    else assert.equal(node.functionCount, undefined)
  }
  const empty = await checkout(t, {})
  const blank = await buildProjectMap(empty, undefined, () => assert.fail('Empty checkout has no compiler stage'))
  assert.deepEqual(blank.nodes, [])
  assert.deepEqual(blank.edges, [])
})

test('local and external function pages cover all peers and keep the selected symbol visible', async t => {
  const repo = await checkout(t, { 'main.ts': '', 'lib.ts': '' })
  const graph = await buildProjectMap(repo)
  const symbols = (path, prefix, count) => Array.from({ length: count }, (_, i) => ({
    id: prefix + i, path, name: prefix + i, kind: 'function', line: i + 1, end: i + 1,
    signature: prefix + i + '()', exported: true, async: false,
  }))
  const local = symbols('main.ts', 'local', 39)
  const external = symbols('lib.ts', 'external', 21)
  const calls = external.map(({ id }, i) => i % 2
    ? { from: 'local0', to: id, lines: [1] }
    : { from: id, to: 'local0', lines: [i + 1] })
  calls.push({ from: 'local0', to: 'local1', lines: [1] }, { from: 'local0', to: 'local38', lines: [1] })
  addFunctions(graph, { functions: [...local, ...external], calls })
  const file = indexFor(graph).files.get('main.ts')
  const view = (page, selected = null, includeExternal = false, other = 0) =>
    functionPage(graph, file, page, selected, includeExternal, other)
  const first = view(0)
  assert.equal(first.pages, 3)
  assert.equal(first.externalPages, 3)
  assert.equal(first.nodes.length, 16)
  assert.equal(first.edges.length, 1)
  assert.equal(first.edges[0].to, 'local1')
  assert.equal(first.external.length, external.length)
  assert.deepEqual([0, 1, 2].flatMap(page => view(page).nodes.map(node => node.id)), local.map(node => node.id))
  assert.equal(view(0, 'local38').page, 2)
  assert.ok(view(0, 'local38').nodes.some(node => node.id === 'local38'))
  assert.equal(view(99).page, 2)
  assert.equal(view(-1).page, 0)
  const seen = []
  for (let i = 0; i < first.externalPages; i++) {
    const page = view(0, null, true, i)
    const ids = new Set(page.nodes.map(node => node.id))
    const peers = page.nodes.filter(node => node.parent !== file.id)
    assert.ok(peers.length <= 8)
    assert.equal(page.edges.length, peers.length + 1)
    for (const edge of page.edges) assert.ok(ids.has(edge.from) && ids.has(edge.to))
    seen.push(...peers.map(node => node.id))
  }
  assert.deepEqual(seen.sort(), external.map(node => node.id).sort())
})

test('the named function filter hides callback links without leaving a callback-only file blank', async t => {
  const repo = await checkout(t, {
    'main.js': 'export function refresh() {}\nsubscribe(() => refresh())',
    'events.js': 'import { refresh } from "./main.js"\nsubscribe(() => refresh())',
  })
  const map = await buildProjectMap(repo, undefined, () => {})
  const { files } = indexFor(map)
  const all = functionPage(map, files.get('main.js'), 0, null, false, 0)
  assert.equal(all.nodes.length, 2)
  assert.equal(all.edges.length, 1)
  const filtered = functionPage(map, files.get('main.js'), 0, null, false, 0, false)
  assert.deepEqual(filtered.nodes.map(node => node.label), ['refresh'])
  assert.deepEqual(filtered.edges, [])
  const callbacks = functionPage(map, files.get('events.js'), 0, null, true, 0, false)
  assert.equal(callbacks.items[0].fn.kind, 'callback')
  assert.equal(callbacks.edges.length, 1)
  assert.equal(callbacks.external[0].label, 'refresh')
})

test('the worker preserves a file selected during analysis and removes stale functions on refresh', { timeout: 15000 }, async t => {
  const repo = await checkout(t, {
    ...documents,
    'src/app.ts': 'import { work } from "./work"\nexport function start() { work() }',
    'src/work.ts': 'export function work() {}',
  })
  const state = createInvestigation(repo)
  let notify
  const index = new ProjectIndex(repo.root, state, () => notify())
  t.after(() => index.close())
  function scan(onFiles) {
    return new Promise((resolve, reject) => {
      notify = () => {
        const map = state.maps[0]
        if (state.projectScan.phase === 'scanning') return
        if (state.projectScan.phase !== 'ready' || !map?.project) return reject(new Error('Project scan failed'))
        if (map.project.functionScan === 'ready') return resolve(map)
        if (map.project.functionScan !== 'scanning') return reject(new Error('Function scan failed'))
        try { onFiles(map) } catch (error) { reject(error) }
      }
      index.scan()
    })
  }
  let selected, provisional
  const first = await scan(map => {
    provisional = map
    selected = indexFor(map).files.get('src/app.ts')
    Object.assign(state, { nodeId: selected.id, scope: selected.parent, source: selected.source })
  })
  assert.equal(state.mapId, provisional.id)
  assert.equal(first.id, provisional.id)
  assert.equal(state.nodeId, selected.id)
  assert.ok(state.scope)
  assert.equal(state.scope, selected.parent)
  assert.deepEqual(state.source, selected.source)
  assert.equal(first.project.crossFileCalls, 1)
  const start = first.nodes.find(node => node.label === 'start')
  Object.assign(state, { nodeId: start.id, source: start.source, scope: start.parent })
  await writeFile(join(repo.root, 'src/app.ts'), 'export function replacement() {}')
  const refreshed = await scan(map => {
    assert.notEqual(map.id, first.id)
    assert.equal(state.nodeId, null)
    assert.equal(state.scope, null)
    assert.equal(state.source, null)
  })
  assert.equal(state.maps.length, 1)
  assert.equal(state.mapId, refreshed.id)
  assert.equal(refreshed.project.imports, 0)
  assert.equal(refreshed.project.calls, 0)
  assert.ok(refreshed.nodes.some(node => node.label === 'replacement'))
  assert.ok(!refreshed.nodes.some(node => node.label === 'start'))
  assert.deepEqual(refreshed.edges, [])
})

test('busy call graphs use space around the central function without overlapping cards', () => {
  for (let count = 6; count <= 17; count++) {
    const nodes = Array.from({ length: count }, (_, i) => ({ id: 'fn-' + i, kind: 'function' }))
    const edges = nodes.slice(1).map((node, i) => i % 2 ? { from: node.id, to: 'fn-0' } : { from: 'fn-0', to: node.id })
    const points = arrange(nodes, edges, 'auto', 1100, 700)
    assert.equal(points.length, count)
    for (const p of points) assert.ok(canPlace(p, points.filter(other => other !== p), cardWidth, cardHeight))
    if (count <= 9) {
      const box = bounds(points)
      assert.ok(box.width < 1000 && box.height < 550)
    }
  }
})

test('filtering callbacks also hides remote listeners while retaining their links in the index', async t => {
  const repo = await checkout(t, {
    'lib.ts': 'export const refresh = () => {}',
    'view.ts': 'import {refresh} from "./lib"; onClick(() => refresh())',
  })
  const map = await buildProjectMap(repo, undefined, () => {})
  const { files } = indexFor(map)
  const page = callbacks => functionPage(map, files.get('lib.ts'), 0, null, true, 0, callbacks)
  assert.equal(page(false).hasCallbacks, true)
  assert.equal(page(false).nodes.length, 1)
  assert.equal(page(false).edges.length, 0)
  assert.equal(page(true).nodes.length, 2)
  assert.equal(page(true).edges.length, 1)
})
