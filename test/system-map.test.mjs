import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildImportMap, buildProjectMap, entryFiles } from '../dist/analysis/import-map.js'
import { ProjectIndex, installProjectMap } from '../dist/analysis/project-index.js'
import { createInvestigation, rememberMap, selectMap } from '../dist/main/runs/investigation.js'
import { localRepository, readSource } from '../dist/main/repository.js'
import { RunRecorder } from '../dist/main/runs/run-recorder.js'
import { mapText } from '../dist/renderer/map/map-browser.js'
import { ancestors, arrange, bounds, cardHeight, cardWidth, connectionPage, connections, shortestPath } from '../dist/renderer/map/map-layout.js'
import { canPlace, routeEdges } from '../dist/renderer/map/routing.js'

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'runfacet-map-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function checkout(t, files) {
  const root = await temporary(t)
  execFileSync('git', ['init', '--quiet', '--template='], { cwd: root })
  for (const [name, source] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), source)
  }
  return localRepository(root)
}

test('maps literal relative imports, dynamic imports, re-exports and cycles to real source lines', async t => {
  const repo = await checkout(t, {
    'src/main.ts': [
      'throw new Error("This entry must never run")',
      'import type { Options } from "./types.js"',
      'export { render } from "./view"',
      'const plugin = require("../plugin.cjs")',
      'const lazy = import("./lazy.mjs")',
      'const nested = import(variable)',
      'import "./view"',
      'import "react"',
      '// import "./unused"',
      'const name = "require(\'./unused\')"',
    ].join('\n'),
    'src/view/index.tsx': 'import "../main"; export const render = () => <div/>',
    'src/types.ts': 'export type Options = { dark: boolean }',
    'src/lazy.mts': 'export const a = 1',
    'plugin.cjs': 'module.exports = 1',
    'src/unused.js': '',
    'src/types.d.ts': '',
  })
  assert.deepEqual(await entryFiles(repo, 'TYPE'), ['src/types.ts'])
  const map = await buildImportMap(repo, 'src/main.ts')
  assert.equal(map.provenance, 'static')
  assert.equal(map.skipped, 0)
  assert.deepEqual(map.nodes.map(node => node.detail),
    ['src/main.ts', 'src/types.ts', 'src/view/index.tsx', 'plugin.cjs', 'src/lazy.mts'])
  assert.deepEqual(map.edges.map(e => e.source.start), [2, 3, 4, 5, 1])
  assert.match(map.edges[0].reason, /types/)
  assert.match(map.edges[1].reason, /Re-exports/)
  assert.match(map.edges[2].reason, /Requires/)
  assert.match(map.edges[3].reason, /Dynamically/)
  assert.equal(map.edges.at(-1).to, map.nodes[0].id)
  for (const edge of map.edges) assert.equal((await readSource(repo, edge.source)).first, edge.source.start)
})

test('local maps skip unreadable and missing targets and respect source and checkout boundaries', async t => {
  const repo = await checkout(t, {
    'app.js': ['ignored', 'broken', 'link', 'missing', '.env.local', 'huge'].map(file => 'import "./' + file + '.js"').join('\n'),
    '.gitignore': 'ignored.js',
    'ignored.js': '',
    '.env.local.js': '',
    'broken.js': 'const {',
    'huge.js': ' '.repeat(512_001),
  })
  const external = join(await temporary(t), 'external.js')
  await writeFile(external, 'export const value = 1')
  await symlink(external, join(repo.root, 'link.js'))
  assert.deepEqual(await entryFiles(repo, 'ignored'), [])
  assert.deepEqual(await entryFiles(repo, '.env'), [])
  await assert.rejects(buildImportMap(repo, '../external.js'), /checkout/)
  await assert.rejects(buildImportMap(repo, 'link.js'), /Unable to parse/)
  const map = await buildImportMap(repo, 'app.js')
  assert.equal(map.skipped, 6)
  assert.equal(map.nodes.length, 1)
  assert.deepEqual(map.edges, [])

  await writeFile(join(repo.root, 'image.png'), Buffer.of(0xff, 0, 1))
  await mkdir(join(repo.root, 'node_modules'))
  await writeFile(join(repo.root, 'node_modules', 'lib.js'), 'throw 1')
  const project = await buildProjectMap(repo)
  assert.deepEqual(project.nodes.map(node => node.detail), ['.gitignore', 'app.js', 'broken.js'])
  assert.ok(project.nodes.at(-1).warning)
  assert.equal(project.project.unparsed, 1)
  assert.equal(project.project.skipped, 3)
  assert.equal(project.project.unresolved, 5)
  assert.equal(project.project.imports, 1)
})

test('the local graph limit retains reachable files and never emits dangling edges', async t => {
  const files = Array.from({ length: 44 }, (_, n) => 'child' + n + '.js')
  const source = files.map(file => 'import "./' + file + '"').join('\n')
  const repo = await checkout(t, { 'app.js': source, ...Object.fromEntries(files.map(path => [path, source])) })
  const map = await buildImportMap(repo, 'app.js')
  assert.equal(map.limited, true)
  assert.equal(map.nodes.length, 40)
  assert.equal(map.edges.length, 80)
  const valid = new Set(map.nodes.map(node => node.id))
  assert.ok(map.edges.every(edge => valid.has(edge.from) && valid.has(edge.to)))
})

const nodes = ['entry', 'a', 'b', 'output', 'other'].map(id => ({ id }))
const edges = [['entry', 'a'], ['a', 'b'], ['b', 'a'], ['b', 'output'], ['entry', 'b']].map(([from, to]) => ({ from, to }))

test('path tracing respects direction, cycles, disconnected nodes and nested scopes', () => {
  assert.deepEqual(shortestPath(edges, 'entry', 'output'), ['entry', 'b', 'output'])
  assert.deepEqual(shortestPath(edges, 'output', 'entry'), [])
  assert.deepEqual(shortestPath(edges, 'entry', 'other'), [])
  assert.deepEqual(connections(nodes, edges, 'a'), { nodes: nodes.slice(0, 3), edges: edges.slice(0, 3) })
  const nested = [{ id: 'inner', parent: 'outer' }, { id: 'outer' }]
  assert.deepEqual(ancestors(nested, 'inner'), [nested[1], nested[0]])
})

test('copy includes the displayed path, provenance and citations, leaving out other files and trace values', () => {
  const source = { path: 'src/main.ts', start: 2, end: 4 }
  const visible = [{ id: 'start', label: 'Read token', source, detail: 'sensitive value' }, { id: 'end', label: 'Submit' }]
  const links = [{ from: 'start', to: 'end', reason: 'Imports submit', source }]
  const map = { title: 'Request', provenance: 'static', nodes: [...visible, { id: 'hidden', label: 'Other' }] }
  const text = mapText(map, visible, links)
  assert.match(text, /Request · Static imports/)
  assert.match(text, /1 → 2  Imports submit/)
  assert.match(text, /src\/main.ts:2–4/)
  assert.doesNotMatch(text, /Other|sensitive value/)
  assert.doesNotMatch(mapText({ ...map, traceId: 'test' }, visible, links), /Connections/)
})

test('automatic and manual directions lay out cycles and disconnected nodes without collisions', () => {
  for (const direction of ['auto', 'horizontal', 'vertical']) {
    const points = arrange(nodes, edges, direction, 450, 600)
    assert.equal(points.length, nodes.length)
    for (const p of points) assert.ok(canPlace(p, points.filter(other => other !== p), cardWidth, cardHeight))
    const routes = routeEdges(points, edges.map(e => [e.from, e.to]), cardWidth, cardHeight)
    assert.equal(routes.size, edges.length)
    for (const route of routes.values()) assert.doesNotMatch(route, /NaN|undefined|Infinity/)
    const start = route => route.split(' ').slice(1, 3)
    assert.notDeepEqual(start(routes.get('a:b')), routes.get('b:a').split(' ').slice(-2))
  }
})

test('a long run folds into adjacent rows, supports step 300 and restores truncated legacy maps', async t => {
  const directory = await temporary(t)
  const repo = { id: 'checkout', revision: 'abc' }
  const state = createInvestigation(repo)
  const recorder = new RunRecorder(state, directory, () => {})
  const trace = { id: 'full', title: 'All 300 steps', status: 'complete', provenance: 'hypothetical',
    browserAction: { label: 'Start', path: '/' }, steps: Array.from({ length: 300 }, (_, i) => ({ label: String(i + 1) })) }
  recorder.publish(trace, true)
  recorder.seek(299)
  assert.equal(state.activeNodeId, 'step-299')
  assert.equal(state.focus.length, 301)
  const [map] = state.maps
  const points = arrange(map.nodes, map.edges, 'auto', 920, 530)
  const area = bounds(points)
  assert.ok(area.width > area.height && area.width < area.height * 2)
  const routes = routeEdges(points, map.edges.map(e => [e.from, e.to]), cardWidth, cardHeight)
  assert.equal(routes.size, 300)
  for (const route of routes.values()) assert.match(route, /^M \d+ \d+ L \d+ \d+$/)
  const file = join(directory, 'checkout.json')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  saved.maps[0].nodes.length = 61
  saved.maps[0].edges.length = 60
  await writeFile(file, JSON.stringify(saved))
  const restored = createInvestigation(repo)
  const reopened = new RunRecorder(restored, directory, () => {})
  assert.equal(restored.maps[0].nodes.length, 301)
  assert.equal(restored.maps[0].edges.length, 300)
  restored.maps.push({ id: 'local', entry: 'main.ts', focus: [], nodes: [], edges: [] })
  selectMap(restored, 'local')
  reopened.seek(299)
  assert.equal(restored.mapId, 'run-full')
  assert.equal(restored.activeNodeId, 'step-299')
})

test('project overview includes independent entry points, files without imports and other languages', async t => {
  const repo = await checkout(t, {
    'bin/cli.ts': 'import "./commands"',
    'bin/commands.ts': 'export {}',
    'web/main.jsx': 'import "./theme.css"; import "./ui"',
    'web/ui.tsx': 'export const App = () => <div/>',
    'web/theme.css': 'body {}',
    'tools/report.py': 'raise RuntimeError()',
    'notes.md': 'Untracked',
    'types.d.ts': 'declare const a: number',
  })
  const progress = []
  const map = await buildProjectMap(repo, (processed, total) => progress.push([processed, total]))
  assert.deepEqual(progress, [[0, 8], [8, 8]])
  assert.equal(map.project.files, 8)
  assert.equal(map.project.modules, 4)
  assert.equal(map.project.imports, 3)
  assert.deepEqual(map.project.composition, { TypeScript: 4, JavaScript: 1, CSS: 1, Other: 2 })
  assert.equal(map.nodes.length, 8)
  for (const node of map.nodes) assert.equal(node.source.path, node.detail)
  assert.ok(map.nodes.every(node => node.parent === null))
  assert.equal(map.nodes.find(node => node.label === 'report.py').kind, 'file')
})

test('project indexing keeps every file and link across large directory groups', async t => {
  const files = {}
  const name = n => (n < 80 ? 'core' : 'packages/pkg' + n) + '/m' + n + '.ts'
  for (let n = 0; n < 100; n++) {
    const base = n < 80 ? '../' : '../../'
    files[name(n)] = [1, 2].map(delta => 'import "' + base + name((n + delta) % 100) + '"').join('\n')
  }
  files['docs/about.txt'] = 'No incoming links'
  const repo = await checkout(t, files)
  const map = await buildProjectMap(repo)
  assert.equal(map.project.files, 101)
  assert.equal(map.project.imports, 200)
  assert.equal(map.project.unresolved, 0)
  assert.equal(map.nodes.filter(n => n.kind !== 'folder').length, 101)
  const byId = new Map(map.nodes.map(node => [node.id, node]))
  const byName = path => map.nodes.find(n => n.detail === path).id
  const groups = map.nodes.filter(n => n.kind === 'folder')
  const top = map.nodes.filter(n => !n.parent)
  assert.ok(top.length <= 12)
  assert.equal(top.reduce((sum, group) => sum + group.files, 0), 101)
  assert.ok(groups.some(group => group.range))
  for (const group of groups) {
    const children = map.nodes.filter(n => n.parent === group.id)
    assert.ok(children.length > 0 && children.length <= 32)
    assert.equal(group.files, children.reduce((sum, child) => sum + (child.files ?? 1), 0))
  }
  const represented = new Set()
  for (const edge of map.edges.filter(e => e.members)) {
    assert.equal(byId.get(edge.from).parent, byId.get(edge.to).parent)
    assert.deepEqual(shortestPath(map.edges, edge.from, edge.to), [])
    for (const index of edge.members) {
      const item = map.edges[index]
      assert.ok(!item.members && !represented.has(index))
      assert.ok(ancestors(map.nodes, byId.get(item.from).parent).includes(byId.get(edge.from)))
      assert.ok(ancestors(map.nodes, byId.get(item.to).parent).includes(byId.get(edge.to)))
      represented.add(index)
    }
  }
  assert.equal(represented.size, map.edges.filter(e => !e.members && byId.get(e.from).parent !== byId.get(e.to).parent).length)
  assert.equal(shortestPath(map.edges, byName(name(78)), byName(name(86))).length, 5)
  assert.deepEqual(shortestPath(map.edges, byName(name(0)), byName('docs/about.txt')), [])
})

test('both map modes resolve direct paths and baseUrl from the nearest JSONC project config', async t => {
  const repo = await checkout(t, {
    'tsconfig.json': `{
      // No compiler or plugins need to be installed.
      "compilerOptions": {
        "baseUrl": "./src",
        "paths": {
          "@/*": ["./missing/*", "./*"],
          "@/ui/*": ["./widgets/*"],
          "@/ui/a": ["./preferred"],
          "outside": ["../../forbidden"],
        },
      },
    }`,
    'src/main.ts': ['import "node:path"', 'import "@/ui/a"', 'export * from "@/ui/b.js"', 'import "@/data"',
      'require("util/file")', 'import("outside")', 'import("react")'].join('\n'),
    'src/preferred.ts': 'throw new Error("Do not evaluate the checkout")',
    'src/widgets/a.ts': '',
    'src/widgets/b.ts': '',
    'src/data/index.ts': '',
    'src/util/file.ts': '',
    'tools/jsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./lib/*"]}}}',
    'tools/cli.js': 'import "@/data"; import "@/ui/b"',
    'tools/lib/data.js': '',
    'broken/tsconfig.json': '{oops',
    'broken/app.js': 'require("@/data")',
  })
  const targets = map => map.edges.filter(e => !e.members).map(e => map.nodes.find(n => n.id === e.to).detail)
  const focused = await buildImportMap(repo, 'src/main.ts')
  const expected = ['src/preferred.ts', 'src/widgets/b.ts', 'src/data/index.ts', 'src/util/file.ts']
  assert.deepEqual(targets(focused), expected)
  assert.equal(focused.nodes[0].source.start, 2)
  const map = await buildProjectMap(repo)
  assert.deepEqual(targets(map), [...expected, 'tools/lib/data.js'])
  assert.equal(map.project.unresolved, 0)
})

test('a renamed module resolves to its TypeScript source while the obsolete file is still in the Git index', async t => {
  const repo = await checkout(t, { 'lib.mjs': 'export {}', 'app.mjs': 'import "./lib.mjs"' })
  execFileSync('git', ['add', 'lib.mjs'], { cwd: repo.root })
  await rename(join(repo.root, 'lib.mjs'), join(repo.root, 'lib.mts'))
  const map = await buildProjectMap(repo)
  assert.deepEqual(map.nodes.map(n => n.detail), ['app.mjs', 'lib.mts'])
  assert.equal(map.project.skipped, 0)
  assert.equal(map.edges[0].to, map.nodes[1].id)
})

test('worker builds on open, retries after an empty checkout and preserves independent evidence', { timeout: 15000 }, async t => {
  const repo = await checkout(t, {})
  const state = createInvestigation(repo)
  const run = root => new Promise(resolve => {
    const index = new ProjectIndex(root, state, () => {
      if (state.projectScan.phase !== 'scanning') resolve(state.projectScan.phase)
    })
    t.after(() => index.close())
    index.scan()
    index.scan()
  })
  assert.equal(await run(repo.root), 'empty')
  assert.deepEqual(state.maps, [])
  await writeFile(join(repo.root, 'a.ts'), 'export {}')
  const scanning = run(repo.root)
  const citation = { path: 'a.ts', start: 1, end: 1 }
  state.source = citation
  assert.equal(await scanning, 'ready')
  assert.equal(state.mapId, state.maps[0].id)
  assert.equal(state.source, citation)
  assert.equal(state.maps[0].project.files, 1)
  const old = state.mapId
  await writeFile(join(repo.root, 'b.ts'), 'import "./a"')
  assert.equal(await run(repo.root), 'ready')
  assert.notEqual(state.mapId, old)
  assert.equal(state.maps.length, 1)
  assert.equal(state.maps[0].project.imports, 1)
  const good = state.mapId
  assert.equal(await run(join(repo.root, 'missing')), 'error')
  assert.equal(state.mapId, good)
})

test('refresh pins one temporary overview without displacing saved focused maps or run playback', async t => {
  const repo = await checkout(t, { 'a.ts': 'export {}' })
  const state = createInvestigation(repo)
  const data = await temporary(t)
  const recorder = new RunRecorder(state, data, () => {})
  const graph = await buildProjectMap(repo)
  const focused = await buildImportMap(repo, 'a.ts')
  state.maps = rememberMap(state.maps, focused)
  selectMap(state, focused.id)
  installProjectMap(state, graph)
  assert.equal(state.mapId, focused.id)
  assert.deepEqual(state.maps, [graph, focused])
  selectMap(state, graph.id)
  recorder.save()
  const saved = JSON.parse(await readFile(join(data, repo.id + '.json'), 'utf8'))
  assert.equal(saved.mapId, null)
  assert.deepEqual(saved.maps.map(m => m.id), [focused.id])
  const trace = { id: 'run', title: 'Run', status: 'complete', provenance: 'observed', steps: [{ label: 'First' }] }
  recorder.publish(trace, true)
  installProjectMap(state, await buildProjectMap(repo))
  assert.equal(state.mapId, 'run-run')
  assert.equal(state.maps.filter(m => m.project).length, 1)
  selectMap(state, state.maps[0].id)
  recorder.seek(0)
  assert.equal(state.mapId, 'run-run')
  for (let i = 0; i < 60; i++) state.maps = rememberMap(state.maps, { id: 'map' + i })
  assert.equal(state.maps.length, 41)
  assert.ok(state.maps[0].project)
})

test('a shared module can page through every importer and jump to a selected connection', () => {
  const nodes = Array.from({ length: 201 }, (_, i) => ({ id: 'f' + i }))
  const links = nodes.slice(1).map(n => ({ from: n.id, to: 'f0' }))
  links.push({ from: 'f0', to: 'f187' })
  const page = (n, selected) => connectionPage(nodes, links, 'f0', n, selected)
  const seen = new Set()
  for (let i = 0; i < page(0).count; i++) {
    const group = page(i)
    assert.ok(group.nodes.some(n => n.id === 'f0'))
    assert.ok(group.nodes.length <= 17)
    for (const edge of group.edges) seen.add(edge)
  }
  assert.equal(seen.size, links.length)
  const jump = page(0, 'f187')
  assert.ok(jump.page > 0)
  assert.equal(jump.edges.filter(e => e.from === 'f187' || e.to === 'f187').length, 2)
})

test('compiled imports prefer real targets and infer missing outputs only with declared source and output roots', async t => {
  const repo = await checkout(t, {
    'tsconfig.json': '{"compilerOptions":{"outDir":"./build","rootDir":"./code"}}',
    'code/app.ts': 'export {}',
    'code/utils.mts': '',
    'code/real.ts': '',
    'build/real.js': '',
    'test/check.mjs': ['import "../build/app.js"', 'import "../build/utils.mjs"', 'import "../build/real.js"',
      'import "../unknown/app.js"', 'import "../node_modules/ui/index.js"'].join('\n'),
  })
  const map = await buildProjectMap(repo)
  assert.equal(map.project.unresolved, 1)
  assert.deepEqual(map.edges.map(edge => map.nodes.find(n => n.id === edge.to).detail), [
    'code/app.ts', 'code/utils.mts', 'build/real.js',
  ])
  assert.match(map.edges[0].reason, /Source inferred/)
  assert.doesNotMatch(map.edges[2].reason, /Source inferred/)
})

test('directory imports can resolve the checkout root and the current folder', async t => {
  const repo = await checkout(t, {
    'index.ts': 'export {}',
    'child/index.ts': 'export {}',
    'child/main.ts': 'import ".."; import "./"; import "."',
  })
  const focused = await buildImportMap(repo, 'child/main.ts')
  assert.deepEqual(focused.nodes.map(n => n.detail), ['child/main.ts', 'index.ts', 'child/index.ts'])
  assert.equal(focused.edges.length, 2)
})
