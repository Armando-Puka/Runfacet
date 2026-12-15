import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { findSources, localRepository, parsePullRequest, parseRemote, readChanges, readSource, createExperiment, listExperiments, loadExperiment, resolveReference } from '../dist/main/repository.js'
import { linkDestination } from '../dist/shared/references.js'
import { createInvestigation, selectMap, selectStep, validateMap, validateTrace } from '../dist/main/runs/investigation.js'

async function fixture(t) {
  const path = await mkdtemp(join(tmpdir(), 'runfacet-test-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: path }).toString().trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  await mkdir(join(path, 'src'))
  await writeFile(join(path, 'src/order.js'), 'export function placeOrder(cart) {\n  return cart.items.length\n}\n')
  git('add', '.')
  git('commit', '-qm', 'Order fixture')
  return { path, git, repo: await localRepository(join(path, 'src')) }
}

test('normalizes hosted sources and rejects unsafe transports and inline HTTPS credentials', () => {
  assert.equal(parseRemote('git@github.com:example/orders.git').url, 'ssh://git@github.com/example/orders.git')
  assert.equal(parseRemote('https://git.example.com/team/orders').title, 'orders')
  assert.throws(() => parseRemote('ext::anything'))
  assert.throws(() => parseRemote('file:///tmp/checkout'))
  assert.throws(() => parseRemote('https://token@git.example.com/team/orders'))
  assert.equal(parsePullRequest('https://github.com/example/orders/pull/42/files#diff-a').number, 42)
  assert.throws(() => parsePullRequest('https://github.com.example.net/example/orders/pull/42'))
})

test('opens a local Git root, restricts source paths, and shows exact line ranges', async t => {
  const { path, git, repo } = await fixture(t)
  assert.equal(repo.branch, 'main')
  assert.equal(repo.revision, git('rev-parse', 'HEAD'))
  assert.equal((await readSource(repo, { path: 'src/order.js', start: 2, end: 2 })).lines[1], '  return cart.items.length')
  await writeFile(join(path, '.env.local'), 'TEST_SECRET=synthetic')
  await symlink(join(path, '.env.local'), join(path, 'src/link'))
  await assert.rejects(readSource(repo, { path: 'src/link' }), /directly/)
  await assert.rejects(readSource(repo, { path: '../other.txt' }))
  await assert.rejects(readSource(repo, { path: '.env.local' }))
  await assert.rejects(readSource(repo, { path: 'src/order.js', start: 200 }))
})

test('keeps PR merge-base changes independent of working tree changes', async t => {
  const { path, repo, git } = await fixture(t)
  const base = repo.revision
  await writeFile(join(path, 'src/order.js'), 'export const approved = true\n')
  git('add', '.')
  git('commit', '-qm', 'Change order code')
  const head = git('rev-parse', 'HEAD')
  await writeFile(join(path, 'draft.js'), 'const unpublished = true\n')
  await writeFile(join(path, '.env'), 'TEST_SECRET=synthetic')
  const pull = { ...repo, kind: 'pull', base, revision: head }
  assert.deepEqual((await readChanges(pull)).paths, ['src/order.js'])
  assert.match((await readChanges(pull, 'src/order.js')).patch, /\+export const approved = true/)
  assert.deepEqual((await readChanges({ ...repo, revision: head })).paths, ['draft.js'])
})

test('validates map evidence, restores saved investigations, and links trace steps', async t => {
  const { repo } = await fixture(t)
  const source = { path: 'src/order.js', start: 2, end: 2 }
  const node = { id: 'place', label: 'Place order', kind: 'logic', detail: 'Counts items.', source, parent: null }
  const map = await validateMap(repo, { title: 'Checkout', nodes: [node], edges: [], focus: ['place'] })
  await assert.rejects(validateMap(repo, { title: 'Invalid', nodes: [{ ...node, parent: 'place' }], edges: [], focus: [] }))
  await assert.rejects(validateMap(repo, {
    title: 'Invalid', nodes: [{ ...node, source: { ...source, start: 900, end: 900 } }], edges: [], focus: [],
  }))
  const state = createInvestigation(repo)
  state.maps.push(map)
  selectMap(state, map.id)
  const trace = await validateTrace(repo, { version: 1, title: 'One order', provenance: 'hypothetical',
    revision: repo.revision, steps: [{ label: 'Count order items', source, input: [1], output: 1, before: { count: 0 }, after: { count: 1 } }] })
  state.traces.push(trace)
  state.traceId = trace.id
  selectStep(state, 0)
  assert.equal(state.nodeId, 'place')
  assert.equal(state.evidence, 'source')
  assert.deepEqual(state.source, source)
  await assert.rejects(validateTrace(repo, { version: 1, title: 'Wrong revision',
    provenance: 'observed', revision: 'different', steps: [{ label: 'Trace' }] }))
})

test('resolves source links and rejects evidence outside the selected repository', async t => {
  const { path, repo } = await fixture(t)
  const reference = linkDestination(path + '/src/order.js#L2-L3')
  assert.deepEqual(await resolveReference(repo, reference), { source: { path: 'src/order.js', start: 2, end: 3 } })
  assert.equal((await resolveReference(repo, linkDestination('src/'))).directory.entries[0].path, 'src/order.js')
  assert.equal(linkDestination('javascript:alert(1)'), null)
  assert.equal(linkDestination('https://user:password@example.invalid/'), null)
  assert.equal(linkDestination('orders.js:4').start, 4)
  await assert.rejects(resolveReference(repo, linkDestination('file:///etc/hosts')))
})

test('creates and reopens a separate writable experiment from the committed tree', async t => {
  const { path, git, repo } = await fixture(t)
  const experiments = await mkdtemp(join(tmpdir(), 'runfacet-experiments-test-'))
  t.after(() => rm(experiments, { recursive: true, force: true }))
  await writeFile(join(path, 'src/order.js'), 'export const dirty = true\n')
  await writeFile(join(path, '.env.local'), 'TEST_KEY=synthetic\n')
  const experiment = await createExperiment(repo, experiments)
  assert.notEqual(experiment.root, repo.root)
  assert.equal(experiment.revision, git('rev-parse', 'HEAD'))
  assert.equal(execFileSync('git', ['remote'], { cwd: experiment.root }).toString(), '')
  assert.match(await readFile(join(experiment.root, 'src/order.js'), 'utf8'), /cart.items.length/)
  await assert.rejects(readFile(join(experiment.root, '.env.local')))
  await writeFile(join(experiment.root, 'src/order.js'), 'export const experimentOnly = true\n')
  assert.match((await readChanges(experiment, 'src/order.js')).patch, /\+export const experimentOnly = true/)
  assert.equal(await readFile(join(path, 'src/order.js'), 'utf8'), 'export const dirty = true\n')
  assert.deepEqual((await listExperiments(experiments)).map(item => item.id), [experiment.id])
  assert.equal((await loadExperiment(experiments, experiment.id)).root, experiment.root)
})


test('file completion respects Git ignores, includes new files and skips restricted paths', async t => {
  const { repo, path } = await fixture(t)
  await writeFile(join(path, '.gitignore'), 'build/\n')
  await mkdir(join(path, 'build'))
  await writeFile(join(path, 'build/order.js'), '')
  await writeFile(join(path, 'order.md'), '')
  await writeFile(join(path, '.env.order'), '')
  assert.deepEqual(await findSources(repo, 'ORDER'), ['order.md', 'src/order.js'])
})
