import assert from 'node:assert/strict'
import test from 'node:test'
import { readSource } from '../dist/main/repository.js'
import { stateChanges } from '../dist/shared/state-changes.js'
import { FunctionWatch } from '../dist/main/preview/function-watch.js'
import { changeType, display, entries, matchingLines, patchStats } from '../dist/renderer/evidence/evidence-data.js'
import { requestSummary } from '../dist/renderer/evidence/evidence-requests.js'

test('file inspection keeps the original citation and leaves bounded reads alone', async () => {
  const workspace = { root: process.cwd() }
  const ref = { path: 'src/main/repository.ts', start: 10, end: 12 }
  const snippet = await readSource(workspace, ref)
  const file = await readSource(workspace, ref, true)
  assert.equal(file.offset, 0)
  assert.deepEqual([file.first, file.last], [10, 12])
  assert.deepEqual(snippet.lines, file.lines.slice(5, 16))
  assert.ok(matchingLines(file.lines, 'async function readsource').some(n => n > 16))
  await assert.rejects(readSource(workspace, { ...ref, end: 131 }, true))
  await assert.rejects(readSource(workspace, { ...ref, path: '../outside' }, true))
})

test('find returns one-based line matches or a valid explicit line', () => {
  const lines = ['const order = orderId', 'send()', 'return Order']
  assert.deepEqual(matchingLines(lines, 'ORDER'), [1, 3])
  assert.deepEqual(matchingLines(lines, ' :2 '), [2])
  for (const input of [':0', ':4', ' ', 'missing']) assert.deepEqual(matchingLines(lines, input), [])
})

test('payload tree filters through arrays and preserves the paths of matching values', () => {
  const input = { 'item.list': [{ label: 'First' }, { label: 'Second', inactive: false }], status: null }
  const results = entries(input, 'second')
  assert.equal(results.length, 1)
  assert.equal(results[0].children[0].children[0].path, '$["item.list"][1].label')
  assert.equal(entries(input, 'false')[0].children[0].children[0].value, false)
  assert.equal(entries(input, 'null')[0].value, null)
  assert.equal(entries(input, 'item.list')[0].children, undefined)
  assert.deepEqual(entries(input, 'absent'), [])
})

test('state filters distinguish missing, false and null, and identify capped groups', () => {
  assert.equal(display(undefined), '—')
  assert.equal(display(null), 'null')
  const [group] = stateChanges({ old: null, value: 0 }, { value: false, added: null })
  assert.deepEqual(group.rows.map(changeType), ['Removed', 'Modified', 'Added'])
  const many = Array.from({ length: 150 }, (_, i) => i)
  assert.equal(stateChanges([], many)[0].rows.length, 100)
  assert.equal(stateChanges([], many, 101)[0].rows.length, 101)
})

test('patch navigation excludes Git headers while counting changes that resemble headers', () => {
  const lines = ['--- a/app.ts', '+++ b/app.ts', '@@ -1 +1 @@', '-before', '+after', '@@ -4 +4 @@', '--- a', '+++ b']
  assert.deepEqual(patchStats(lines), { added: 2, removed: 2, hunks: [2, 5] })
  assert.deepEqual(patchStats(['Binary files differ']), { added: 0, removed: 0, hunks: [] })
})

test('request selection resets on the next interaction and preserves the observed result', () => {
  const watch = new FunctionWatch({ id: 'project', nodes: [] })
  watch.state.status = 'live'
  watch.request(5, 'GET', 'http://localhost/items?secret=private')
  const request = watch.state.requests[0]
  assert.equal(request.path, '/items')
  assert.equal(requestSummary(request), 'Pending')
  watch.complete(5, 404, false)
  assert.match(requestSummary(request), /^404 · .* ms$/)
  watch.state.selectedRequest = 0
  watch.reset('Next')
  assert.equal(watch.state.selectedRequest, undefined)
  assert.deepEqual(watch.state.requests, [])
  assert.equal(requestSummary({ failed: true, elapsed: 0 }), 'Failed · <0.01 ms')
})
