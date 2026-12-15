import type { MapNode, MapEdge, Orientation, Link } from '../../shared/map-types.js'

export interface Point { x: number; y: number }
export interface Position extends Point { id: string }
type Item = Pick<MapNode, 'id'> & Partial<Pick<MapNode, 'kind'>>

export const cardWidth = 222
export const cardHeight = 104
const strideX = cardWidth + 84
const strideY = cardHeight + 62

export function bounds(points: Point[]) {
  const x = Math.min(...points.map(p => p.x))
  const y = Math.min(...points.map(p => p.y))
  return { x, y, width: Math.max(...points.map(p => p.x)) - x + cardWidth,
    height: Math.max(...points.map(p => p.y)) - y + cardHeight }
}

// File paths use only literal connections. Folder summaries describe
// different files and cannot be chained into an inferred file path.
export function pathsFrom(edges: MapEdge[], start: string) {
  const outputs = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.members) continue
    if (!outputs.has(edge.from)) outputs.set(edge.from, [])
    outputs.get(edge.from)!.push(edge.to)
  }
  const previous = new Map<string, string | null>([[start, null]])
  for (const id of previous.keys()) {
    for (const next of outputs.get(id) ?? []) if (!previous.has(next)) previous.set(next, id)
  }
  return previous
}

export function shortestPath(edges: MapEdge[], from: string, to: string) {
  const previous = pathsFrom(edges, from)
  const path: string[] = []
  for (let id: string | null = to; id !== null && previous.has(id); id = previous.get(id)!) path.push(id)
  return path.reverse()
}

export function ancestors(nodes: MapNode[], parent: string | null) {
  const result: MapNode[] = []
  while (parent) {
    const node = nodes.find(n => n.id === parent)
    if (!node || result.includes(node)) break
    result.unshift(node)
    parent = node.parent
  }
  return result
}

export function connections(nodes: MapNode[], edges: MapEdge[], id: string) {
  const incident = edges.filter(edge => edge.from === id || edge.to === id)
  const ids = new Set([id, ...incident.flatMap(edge => [edge.from, edge.to])])
  return { nodes: nodes.filter(node => ids.has(node.id)), edges: incident }
}

// One shared module can have thousands of importers. Keep the selected
// module on every page, with reciprocal edges grouped with the same peer.
export function connectionPage(nodes: MapNode[], edges: MapEdge[], id: string, page: number, selected: string | null) {
  const limit = 16
  const adjacent = connections(nodes, edges, id)
  const peers = adjacent.nodes.filter(node => node.id !== id)
  const count = Math.max(1, Math.ceil(peers.length / limit))
  const index = peers.findIndex(node => node.id === selected)
  page = index < 0 ? Math.min(page, count - 1) : Math.floor(index / limit)
  const visible = new Set([id, ...peers.slice(page * limit, (page + 1) * limit).map(node => node.id)])
  return { page, count, nodes: adjacent.nodes.filter(node => visible.has(node.id)),
    edges: adjacent.edges.filter(edge => visible.has(edge.from) && visible.has(edge.to)) }
}

// Rank nodes by dependency depth. For cycles, break the tie at the node with
// fewest remaining inputs. Back-edges still appear in the rendered graph.
function ranks(nodes: Item[], edges: Link[]) {
  const ids = nodes.map(n => n.id)
  const pending = new Set(ids)
  const inputs = new Map<string, string[]>(ids.map(id => [id, []]))
  const outputs = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const { from, to } of edges) {
    inputs.get(to)!.push(from)
    outputs.get(from)!.push(to)
  }
  const count = new Map(ids.map(id => [id, inputs.get(id)!.length]))
  const depth = new Map(ids.map(id => [id, 0]))
  const layers: string[][] = []
  while (pending.size) {
    const batch = [...pending].filter(id => count.get(id) === 0)
    if (!batch.length) batch.push([...pending].sort((a, b) => count.get(a)! - count.get(b)!)[0])
    for (const id of batch) {
      pending.delete(id)
      const rank = depth.get(id)!
      layers[rank] ??= []
      layers[rank].push(id)
      for (const next of outputs.get(id)!) {
        if (!pending.has(next)) continue
        depth.set(next, Math.max(depth.get(next)!, rank + 1))
        count.set(next, count.get(next)! - 1)
      }
    }
  }
  // Order each layer by its neighbours to reduce crossings on branches.
  const positions = new Map<string, number>()
  function sweep(order: string[][], neighbours: Map<string, string[]>) {
    for (const layer of order) {
      const average = (id: string) => {
        const adjacent = neighbours.get(id)!.filter(i => positions.has(i))
        return adjacent.length ? adjacent.reduce((sum, i) => sum + positions.get(i)!, 0) / adjacent.length : 0
      }
      layer.sort((a, b) => average(a) - average(b))
      layer.forEach((id, i) => positions.set(id, (i + .5) / layer.length))
    }
  }
  sweep(layers, inputs)
  sweep([...layers].reverse(), outputs)
  sweep(layers, inputs)
  return layers
}

// A call tree often has one centre and many leaves. Two vertical stacks
// make six callees hard to read at fit zoom. Fill the immediate grid around
// the centre first, preferring left for callers and right for callees.
function callHub(nodes: Item[], edges: Link[]) {
  if (nodes.length < 6 || nodes.length > 17 || nodes[0].kind !== 'function' || !edges.length) return
  const hub = [edges[0].from, edges[0].to].find(id => edges.every(edge => edge.from === id || edge.to === id))
  if (!hub) return
  const callers = new Set(edges.filter(e => e.to === hub).map(e => e.from))
  const near = [[1, 0], [1, -1], [1, 1], [0, -1], [0, 1], [-1, -1], [-1, 1], [-1, 0]]
  const outer = [[1, -2], [1, 2], [0, -2], [0, 2], [-1, -2], [-1, 2], [2, -1], [2, 1], [2, 0], [-2, 0]]
  const slots = near.concat(outer.slice(0, Math.max(0, nodes.length - 9)))
  const positions = [{ id: hub, x: 0, y: 0 }]
  for (const { id } of nodes) {
    if (id === hub) continue
    const incoming = callers.has(id)
    const score = ([x, y]: number[]) => (incoming ? -x : x) * 3 - Math.abs(y) - (Math.max(Math.abs(x), Math.abs(y)) > 1 ? 6 : 0)
    slots.sort((a, b) => score(b) - score(a))
    const [x, y] = slots.shift()!
    positions.push({ id, x: x * strideX, y: y * strideY })
  }
  return positions
}

export function arrange(nodes: Item[], edges: Link[], orientation: Orientation, width: number, height: number): Position[] {
  if (!nodes.length) return []
  // Keep disconnected files in a compact grid below the connected component.
  // Otherwise a long column of documents can shrink every source card.
  if (orientation === 'auto' && edges.length) {
    const linked = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    const free = nodes.filter(node => !linked.has(node.id))
    if (free.length) {
      const main = arrange(nodes.filter(node => linked.has(node.id)), edges, orientation, width, Math.max(100, height - strideY))
      const box = bounds(main)
      let columns = 1, best = 0
      for (let n = 1; n <= free.length; n++) {
        const scale = Math.min(width / Math.max(box.width, n * strideX - 84),
          height / (box.height + Math.ceil(free.length / n) * strideY))
        if (scale >= best) { best = scale; columns = n }
      }
      const left = box.x + (box.width - (columns * strideX - 84)) / 2
      const top = box.y + box.height + 62
      return main.concat(free.map(({ id }, index) => ({ id, x: left + (index % columns) * strideX,
        y: top + Math.floor(index / columns) * strideY })))
    }
  }
  if (orientation === 'auto') {
    const hub = callHub(nodes, edges)
    if (hub) return hub
  }
  const layers = ranks(nodes, edges)
  const breadth = Math.max(...layers.map(group => group.length))
  const available = (cols: number, rows: number) => Math.min(width / (cols * strideX - 84), height / (rows * strideY - 62))
  const point = (id: string, x: number, y: number) => ({ id, x: x * strideX, y: y * strideY })
  // Fold long linear traces into adjacent rows rather than routing each
  // row's last edge backwards through the entire canvas.
  if (orientation === 'auto' && (breadth === 1 || !edges.length)) {
    const ids = layers.flat()
    let columns = 1, best = 0
    for (let n = 1; n <= ids.length; n++) {
      const rows = Math.ceil(ids.length / n)
      const score = Math.min(1.15, available(n, rows)) * (rows === 1 ? 1.1 : n === 1 ? 1.04 : 1)
      if (score > best) { best = score; columns = n }
    }
    return ids.map((id, index) => {
      const row = Math.floor(index / columns)
      const offset = index % columns
      return point(id, row % 2 && edges.length ? columns - 1 - offset : offset, row)
    })
  }
  const vertical = orientation === 'vertical' ||
    (orientation === 'auto' && available(breadth, layers.length) > available(layers.length, breadth))
  return layers.flatMap((group, level) => group.map((id, index) => {
    const cross = index + (breadth - group.length) / 2
    return vertical ? point(id, cross, level) : point(id, level, cross)
  }))
}
