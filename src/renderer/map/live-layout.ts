import type { Link, MapNode } from '../../shared/map-types.js'
import { cardHeight, cardWidth, type Position } from './map-layout.js'

const gapX = 68, gapY = 44
const strideX = cardWidth + gapX, strideY = cardHeight + gapY

// The live view has at most twelve cards. Fit all of them, including
// disconnected reports, into one grid before assigning individual slots.
export function arrangeLive(nodes: Pick<MapNode, 'id'>[], edges: Link[], width: number, height: number): Position[] {
  if (!nodes.length) return []
  let columns = 1, best = 0
  for (let cols = 1; cols <= nodes.length; cols++) {
    const rows = Math.ceil(nodes.length / cols)
    const scale = Math.min(width / (cols * strideX - gapX), height / (rows * strideY - gapY))
    if (scale > best) { best = scale; columns = cols }
  }
  const rows = Math.ceil(nodes.length / columns)
  const slots = Array.from({ length: rows * columns }, (_, i) => ({
    x: i % columns, y: Math.floor(i / columns),
  }))

  const index = new Map(nodes.map(({ id }, i) => [id, i]))
  const children = nodes.map(() => new Set<number>())
  const incoming = new Set<number>()
  for (const edge of edges) {
    const from = index.get(edge.from), to = index.get(edge.to)
    if (from === undefined || to === undefined || from === to) continue
    children[from].add(to)
    incoming.add(to)
  }
  // Visit callers before callees, then cycles and isolated functions.
  const callers = [...index.values()].filter(i => children[i].size)
  const order = new Set<number>()
  for (const start of [...callers.filter(i => !incoming.has(i)), ...callers]) {
    if (order.has(start)) continue
    const queue = new Set([start])
    for (const i of queue) {
      order.add(i)
      for (const child of children[i]) if (!order.has(child)) queue.add(child)
    }
  }
  for (const i of index.values()) order.add(i)

  // A straight neighbour needs no bends. Prefer right and down, but allow
  // a chain to turn at a row boundary instead of crossing several cards.
  function cost(positions: number[]) {
    let total = 0
    for (const i of callers) {
      const a = slots[positions[i]]
      for (const j of children[i]) {
        const b = slots[positions[j]]
        const dx = b.x - a.x, dy = b.y - a.y
        total += 10 * (Math.abs(dx) + Math.abs(dy)) + (dy < 0 ? 5 : dx < 0 ? 2 : 0)
      }
    }
    return total
  }
  const positions: number[] = []
  let next = 0
  for (const i of order) positions[i] = next++
  while (next < slots.length) positions.push(next++)
  const vertical = positions.map(i => (i % rows) * columns + Math.floor(i / rows))
  const folded = positions.map(i => slots[i].y % 2 ? i + columns - 1 - 2 * slots[i].x : i)
  // A few local swaps straighten branches. Empty slots can move, too.
  const ideal = callers.reduce((sum, i) => sum + children[i].size * 10, 0)
  let layout = positions
  for (let trial of [positions, vertical, folded]) {
    let score = cost(trial)
    for (let pass = 0; pass < nodes.length && score > ideal; pass++) {
      const previous = trial
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < slots.length; j++) {
          const candidate = previous.slice()
          candidate[i] = previous[j]
          candidate[j] = previous[i]
          const value = cost(candidate)
          if (value < score) { score = value; trial = candidate }
        }
      }
      if (previous === trial) break
    }
    if (score < cost(layout)) layout = trial
    if (score === ideal) break
  }
  return nodes.map(({ id }, i) => ({ id, x: slots[layout[i]].x * strideX, y: slots[layout[i]].y * strideY }))
}
