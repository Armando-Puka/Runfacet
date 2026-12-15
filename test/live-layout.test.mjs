import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrangeLive } from '../dist/renderer/map/live-layout.js'
import { bounds, cardHeight, cardWidth } from '../dist/renderer/map/map-layout.js'

const nodes = ids => ids.map(id => ({ id }))
const links = pairs => pairs.map(([from, to]) => ({ from, to }))

test('the split preview fits the reservation branches and a separate reported function at reading size', () => {
  const cards = nodes(['busy', 'begin', 'capture', 'step', 'submit', 'reserve', 'action', 'report'])
  const edges = links([
    ['action', 'busy'], ['action', 'reserve'], ['reserve', 'begin'],
    ['reserve', 'submit'], ['submit', 'step'], ['step', 'capture'],
  ])
  for (const [width, height] of [[613, 670], [553, 558]]) {
    const points = arrangeLive(cards, edges, width, height)
    const box = bounds(points)
    assert.equal(new Set(points.map(p => p.x)).size, 2)
    assert.equal(new Set(points.map(p => p.y)).size, 4)
    assert.ok(box.width <= width && box.height <= height)
    const byId = new Map(points.map(p => [p.id, p]))
    for (const { from, to } of edges) {
      const a = byId.get(from), b = byId.get(to)
      assert.ok((b.x === a.x && b.y === a.y + cardHeight + 44) ||
        (b.y === a.y && b.x === a.x + cardWidth + 68), from + ' → ' + to)
    }
    assert.equal(byId.get('report').y, box.height - cardHeight)
  }
})

test('a long chain folds at the screen edge and keeps every linked pair adjacent', () => {
  const ids = Array.from('abcdefg')
  const edges = links(ids.slice(1).map((id, i) => [ids[i], id]))
  for (const [width, height] of [[1200, 260], [610, 600], [270, 950]]) {
    const points = arrangeLive(nodes(ids), edges, width, height)
    for (const [i, next] of points.slice(1).entries()) {
      const dx = Math.abs(next.x - points[i].x) / (cardWidth + 68)
      const dy = Math.abs(next.y - points[i].y) / (cardHeight + 44)
      assert.equal(dx + dy, 1)
    }
  }
})

test('cycles and disconnected calls keep distinct stable slots on partial grids', () => {
  const edges = links(['ab', 'bc', 'ca', 'cc', 'df', 'df', 'ax'])
  for (let count = 0; count <= 12; count++) {
    const cards = nodes(Array.from('abcdefghijkl').slice(0, count))
    for (const [w, h] of [[510, 620], [940, 400], [1400, 360]]) {
      const points = arrangeLive(cards, edges, w, h)
      assert.deepEqual(points, arrangeLive(cards, edges, w, h))
      assert.deepEqual(points.map(p => p.id), cards.map(n => n.id))
      assert.equal(new Set(points.map(p => p.x + ',' + p.y)).size, count)
    }
  }
})
