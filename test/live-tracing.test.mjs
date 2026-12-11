import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { reserve } from '../examples/browser-sandbox/reservation.mjs'
import { createInvestigation } from '../src/investigation.mjs'
import { alignRuns, diffValues, finalState } from '../src/run-comparison.mjs'
import { RunRecorder } from '../src/run-recorder.mjs'
import { LiveTraces } from '../src/traces.mjs'

test('aligns the two independent cases at the stock decision and compares final state', () => {
  const left = reserve('2', 6).trace
  const right = reserve('9', 6).trace
  const rows = alignRuns(left, right)
  assert.deepEqual(rows[0], { left: 0, right: 0, diverged: false })
  assert.deepEqual(rows[1], { left: 1, right: 1, diverged: true })
  assert.deepEqual(rows.slice(2), [{ left: 2, right: null, diverged: true }, { left: null, right: 2, diverged: true }])
  assert.deepEqual(diffValues(finalState(left), finalState(right)), [['$.available', 4, 6]])
})

test('captures concurrently, joins packets by run, and bounds incomplete capture', () => {
  const relay = new LiveTraces()
  const context = { browserAction: { id: 'clicked', label: 'Compare stock', path: '/' }, revision: null }
  const emit = (id, packet, size = 50) => relay.accept(id, packet, size, context)
  const a = emit('a', { type: 'start', title: 'Reserve 2' })
  const b = emit('b', { type: 'start', title: 'Reserve 9' })
  assert.notEqual(a.id, b.id)
  assert.deepEqual(a.browserAction, context.browserAction)
  assert.equal(emit('a', { type: 'step', step: { label: 'Parsed A' } }).steps[0].label, 'Parsed A')
  assert.equal(emit('b', { type: 'step', step: { label: 'Parsed B' } }).steps[0].label, 'Parsed B')
  assert.equal(emit('a', { type: 'finish', outcome: 'Reserved' }).status, 'complete')
  assert.equal(emit('a', { type: 'step', step: { label: 'Unexpected' } }), null)
  assert.equal(emit('b', { type: 'step', step: { label: 'Too large' } }, 360_000).status, 'incomplete')
  assert.deepEqual(relay.end(), [])
})

test('restores saved runs, their map source, and the selected comparison', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'runfacet-live-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const repo = { id: 'fixture', revision: 'abc', kind: 'local' }
  const state = createInvestigation(repo)
  const recorder = new RunRecorder(state, dir, () => {})
  recorder.publish({ ...reserve('2', 6).trace, id: 'a', status: 'complete' })
  recorder.publish({ ...reserve('9', 6).trace, id: 'b', status: 'complete' })
  recorder.showComparison()
  assert.deepEqual(state.comparison, { left: 'a', right: 'b', row: 1 })
  assert.equal(state.source.start, 22)
  assert.equal(state.focus[0], 'step-1')
  const reopened = createInvestigation(repo)
  new RunRecorder(reopened, dir, () => {})
  assert.equal(reopened.evidence, 'compare')
  assert.deepEqual(reopened.comparison, state.comparison)
  assert.equal(reopened.traces.length, 2)
  assert.equal(reopened.source.start, 22)
  assert.equal(reopened.focus[0], 'step-1')
  const otherRevision = createInvestigation({ ...repo, revision: 'updated' })
  new RunRecorder(otherRevision, dir, () => {})
  assert.equal(otherRevision.traces.length, 0)
})
