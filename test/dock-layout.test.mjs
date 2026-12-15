import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workspacePanels } from '../dist/shared/dock-layout.js'

test('focused views open only the requested inspector and collapse on narrow screens', () => {
  assert.deepEqual(workspacePanels('chat', null, []), ['chat'])
  assert.deepEqual(workspacePanels('map', 'evidence', []), ['map', 'evidence'])
  assert.deepEqual(workspacePanels('preview', 'evidence', [], true), ['preview'])
  assert.deepEqual(workspacePanels('all', null, [], true), ['chat'])
})

test('detached panels never occupy a second place in the workspace', () => {
  assert.deepEqual(workspacePanels('all', null, ['chat']), ['map', 'evidence', 'preview'])
  assert.deepEqual(workspacePanels('map', 'evidence', ['map']), ['evidence'])
  assert.deepEqual(workspacePanels('map', 'evidence', ['evidence']), ['map'])
  assert.deepEqual(workspacePanels('chat', null, ['chat', 'map', 'evidence', 'preview']), [])
})
