import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { stateChanges } from '../dist/shared/state-changes.js'
import { dockLayout } from '../dist/shared/dock-layout.js'
import { reserve } from '../examples/browser-sandbox/reservation.mjs'
import { createInvestigation } from '../dist/main/runs/investigation.js'
import { alignRuns, diffValues, finalState } from '../dist/shared/run-comparison.js'
import { RunRecorder } from '../dist/main/runs/run-recorder.js'
import { LiveTraces } from '../dist/main/runs/traces.js'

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
  assert.equal(state.activeNodeId, 'step-1')
  const reopened = createInvestigation(repo)
  new RunRecorder(reopened, dir, () => {})
  assert.equal(reopened.evidence, 'compare')
  assert.deepEqual(reopened.comparison, state.comparison)
  assert.equal(reopened.traces.length, 2)
  assert.equal(reopened.source.start, 22)
  assert.equal(reopened.activeNodeId, 'step-1')
  const otherRevision = createInvestigation({ ...repo, revision: 'updated' })
  new RunRecorder(otherRevision, dir, () => {})
  assert.equal(otherRevision.traces.length, 0)
})

test('pausing live following preserves the selected step and resuming catches up', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'runfacet-follow-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const state = createInvestigation({ id: 'follow', revision: null, kind: 'local' })
  const recorder = new RunRecorder(state, dir, () => {})
  const action = { id: 'interaction', label: 'Reserve stock', path: '/' }
  const emit = packet => recorder.receive('run', JSON.stringify(packet), action)
  emit({ type: 'start', title: 'Reservation' })
  assert.equal(state.activeNodeId, 'browser-action')
  emit({ type: 'step', step: { label: 'Parse' } })
  assert.equal(state.activeNodeId, 'step-0')
  recorder.setFollowing(false)
  emit({ type: 'step', step: { label: 'Reserve' } })
  assert.equal(state.activeNodeId, 'step-0')
  assert.equal(state.traces[0].steps.length, 2)
  recorder.setFollowing(true)
  assert.equal(state.activeNodeId, 'step-1')
  assert.deepEqual(state.focus, ['browser-action', 'step-0', 'step-1'])

  // Browsing a file switches to the project map. Seeking a run step should
  // restore the trace graph while retaining the user's inspector.
  const traceMap = state.mapId
  state.maps.push({ id: 'overview', provenance: 'static', project: {}, nodes: [], edges: [] })
  for (const tab of ['run', 'payload', 'state-changes']) {
    state.mapId = 'overview'
    state.evidence = tab
    recorder.seek(0)
    assert.equal(state.evidence, tab)
    assert.equal(state.mapId, traceMap)
  }
})

test('record diffs follow stable IDs instead of array positions, and dock rows collapse', () => {
  const a = { records: [{ id: '1', name: 'Item', quantity: 6 }, { id: '2', name: 'Other', quantity: 4 }] }
  const b = { records: [{ id: '2', name: 'Other', quantity: 4 }, { id: '1', name: 'Item', quantity: 2 }] }
  assert.deepEqual(stateChanges(a, b), [{ label: 'Item', key: 'records/1', rows: [['$.quantity', 6, 2]] }])
  assert.deepEqual(dockLayout(['map', 'chat', 'preview']), {
    areas: '"map . chat" ". . ." "preview preview preview"', columns: [1], splitRows: true,
  })
  assert.deepEqual(dockLayout(['evidence']), {
    areas: '"evidence evidence evidence"', columns: [], splitRows: false,
  })
})
