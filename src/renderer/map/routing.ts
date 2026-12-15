import type { Point, Position } from './map-layout.js'

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}
interface Candidate {
  state: number
  cost: number
}
interface Segment {
  to: number
  axis: number
  length: number
}
type Pair = [string, string]

const clearance = 12
const markerLength = 8
function prioritize(queue: Candidate[], entry: Candidate) {
  let index = queue.length
  while (index > 0) {
    const parent = (index - 1) >> 1
    if (queue[parent].cost <= entry.cost) break
    queue[index] = queue[parent]
    index = parent
  }
  queue[index] = entry
}
function cheapest(queue: Candidate[]) {
  const first = queue[0]
  const tail = queue.pop()!
  if (!queue.length) return first
  let index = 0
  while (index * 2 + 1 < queue.length) {
    let child = index * 2 + 1
    if (child + 1 < queue.length && queue[child + 1].cost < queue[child].cost) child++
    if (tail.cost <= queue[child].cost) break
    queue[index] = queue[child]
    index = child
  }
  queue[index] = tail
  return first
}
function ports(box: Box) {
  const x = (box.left + box.right) / 2
  const y = (box.top + box.bottom) / 2
  return [0, -14, 14].flatMap((offset) => {
    const cx = x + offset,
      cy = y + offset
    return [
      { inner: { x: box.left, y: cy }, outer: { x: box.left - clearance, y: cy }, axis: 0, offset },
      { inner: { x: box.right, y: cy }, outer: { x: box.right + clearance, y: cy }, axis: 0, offset },
      { inner: { x: cx, y: box.top }, outer: { x: cx, y: box.top - clearance }, axis: 1, offset },
      { inner: { x: cx, y: box.bottom }, outer: { x: cx, y: box.bottom + clearance }, axis: 1, offset },
    ]
  })
}
function pointIn(box: Box, point: Point) {
  return point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom
}
function crosses(box: Box, a: Point, b: Point, axis: number) {
  return axis === 0
    ? a.y > box.top && a.y < box.bottom && Math.max(a.x, b.x) > box.left && Math.min(a.x, b.x) < box.right
    : a.x > box.left && a.x < box.right && Math.max(a.y, b.y) > box.top && Math.min(a.y, b.y) < box.bottom
}
function segmentKey(a: number, b: number) {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}
function routeThroughGrid(nodes: Position[], links: Pair[], width: number, height: number) {
  const boxes = nodes.map(({ x, y }) => ({ left: x, top: y, right: x + width, bottom: y + height }))
  const barriers = boxes.map(({ left, top, right, bottom }) => ({
    left: left - clearance,
    top: top - clearance,
    right: right + clearance,
    bottom: bottom + clearance,
  }))
  const allPorts = boxes.map(ports)
  const coordinates = (axis: 'x' | 'y') => {
    const values = allPorts.flatMap((group) => group.map((port) => port.outer[axis]))
    const sorted = [...new Set(values)].sort((a, b) => a - b)
    return sorted.flatMap((v, i) => (sorted[i + 1] - v > 22 ? [v, (sorted[i + 1] + v) / 2] : [v]))
  }
  const xs = coordinates('x'),
    ys = coordinates('y')
  const points = ys.flatMap((y) => xs.map((x) => ({ x, y })))
  const pointIndex = (point: Point) => ys.indexOf(point.y) * xs.length + xs.indexOf(point.x)
  const edges: Segment[][] = points.map(() => [])
  const blocked = points.map((point) => barriers.some((box) => pointIn(box, point)))
  for (let index = 0; index < points.length; index++) {
    if (blocked[index]) continue
    const connect = (to: number, axis: number) => {
      if (to >= points.length || blocked[to]) return
      const a = points[index],
        b = points[to]
      if (barriers.some((box) => crosses(box, a, b, axis))) return
      const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
      edges[index].push({ to, axis, length })
      edges[to].push({ to: index, axis, length })
    }
    if (index % xs.length < xs.length - 1) connect(index + 1, 0)
    connect(index + xs.length, 1)
  }
  const usedSegments = new Set<string>()
  const usedPorts = new Set<number>()
  const usedDirections = new Uint8Array(points.length)
  const paths = new Map<string, string>()
  const nodeIndex = new Map(nodes.map((node, index) => [node.id, index]))
  for (const [from, to] of links) {
    const startNode = nodeIndex.get(from),
      endNode = nodeIndex.get(to)
    if (startNode === undefined || endNode === undefined) continue
    const starts = new Map(
      allPorts[startNode]
        .filter((port) => !blocked[pointIndex(port.outer)])
        .map((port) => [pointIndex(port.outer) * 2 + port.axis, port]),
    )
    const ends = new Map(
      allPorts[endNode]
        .filter((port) => !blocked[pointIndex(port.outer)])
        .map((port) => [pointIndex(port.outer) * 2 + port.axis, port]),
    )
    const distance = new Float64Array(points.length * 2).fill(Infinity)
    const parent = new Int32Array(points.length * 2).fill(-1)
    const queue: Candidate[] = []
    for (const [state, port] of starts) {
      const cost = (usedPorts.has(state) ? 120 : 0) + Math.abs(port.offset)
      distance[state] = cost
      prioritize(queue, { state, cost })
    }
    let end = -1
    let bestEnd = Infinity
    while (queue.length > 0) {
      const { state, cost } = cheapest(queue)
      if (cost !== distance[state]) continue
      if (cost >= bestEnd) break
      const port = ends.get(state)
      if (port) {
        const finalCost = cost + (usedPorts.has(state) ? 120 : 0) + Math.abs(port.offset)
        if (finalCost < bestEnd) {
          end = state
          bestEnd = finalCost
        }
      }
      const point = state >> 1,
        incoming = state % 2
      for (const edge of edges[point]) {
        const next = edge.to * 2 + edge.axis
        const bend = edge.axis === incoming ? 0 : 24
        const overlap = usedSegments.has(segmentKey(point, edge.to)) ? 170 + edge.length : 0
        const intersection = usedDirections[edge.to] & (1 << (1 - edge.axis)) ? 42 : 0
        const total = cost + edge.length + bend + overlap + intersection
        if (total >= distance[next]) continue
        distance[next] = total
        parent[next] = state
        prioritize(queue, { state: next, cost: total })
      }
    }
    if (end < 0) continue
    const states: number[] = []
    for (let state = end; state >= 0; state = parent[state]) states.push(state)
    states.reverse()
    usedPorts.add(states[0])
    usedPorts.add(end)
    const route = states.map((state) => state >> 1)
    for (let i = 1; i < route.length; i++) {
      usedSegments.add(segmentKey(route[i - 1], route[i]))
      const axis = states[i] % 2
      usedDirections[route[i - 1]] |= 1 << axis
      usedDirections[route[i]] |= 1 << axis
    }
    const first = starts.get(states[0])!,
      last = ends.get(end)!
    const line = [first.inner, ...route.map((index) => points[index]), last.inner]
    const corners = line.filter((point, index) => {
      if (index === 0 || index === line.length - 1) return true
      const a = line[index - 1],
        b = line[index + 1]
      return !(a.x === point.x && point.x === b.x) && !(a.y === point.y && point.y === b.y)
    })
    paths.set(`${from}:${to}`, rounded(corners))
  }
  return paths
}
export function canPlace(position: Point, neighbors: Point[], width: number, height: number) {
  const gap = markerLength + clearance * 2
  return neighbors.every(
    (node) =>
      position.x + width + gap <= node.x ||
      node.x + width + gap <= position.x ||
      position.y + height + gap <= node.y ||
      node.y + height + gap <= position.y,
  )
}

function rounded(points: Point[]) {
  const toward = (p: Point, q: Point, r: number) =>
    [p.x + Math.sign(q.x - p.x) * r, p.y + Math.sign(q.y - p.y) * r].join(' ')
  const distance = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y)
  const parts = ['M', points[0].x, points[0].y]
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1],
      p = points[i],
      next = points[i + 1]
    const radius = Math.min(12, distance(p, prev) / 2, distance(p, next) / 2)
    parts.push('L', toward(p, prev, radius), 'Q', p.x, p.y, toward(p, next, radius))
  }
  parts.push('L', points.at(-1)!.x, points.at(-1)!.y)
  return parts.join(' ')
}

// The common case (including very long traces) needs no search grid.
export function routeEdges(nodes: Position[], links: Pair[], width: number, height: number) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const paths = new Map<string, string>()
  const detours: Pair[] = []
  for (const [from, to] of links) {
    const a = byId.get(from),
      b = byId.get(to)
    if (!a || !b) continue
    const dx = Math.sign(b.x - a.x),
      dy = Math.sign(b.y - a.y)
    const start = { x: a.x + ((1 + dx) * width) / 2, y: a.y + ((1 + dy) * height) / 2 }
    const end = { x: b.x + ((1 - dx) * width) / 2, y: b.y + ((1 - dy) * height) / 2 }
    if (
      (dx && dy) ||
      paths.has(to + ':' + from) ||
      nodes.some(
        (n) =>
          n !== a &&
          n !== b &&
          crosses(
            {
              left: n.x - clearance,
              top: n.y - clearance,
              right: n.x + width + clearance,
              bottom: n.y + height + clearance,
            },
            start,
            end,
            dx ? 0 : 1,
          ),
      )
    ) {
      detours.push([from, to])
    } else paths.set(from + ':' + to, rounded([start, end]))
  }
  if (detours.length) {
    // Route small branched graphs as a group to reserve ports for both
    // directions of a cycle and avoid drawing two links on the same line.
    if (nodes.length <= 40) return routeThroughGrid(nodes, links, width, height)
    const routes = routeThroughGrid(nodes, detours, width, height)
    for (const [key, path] of routes) paths.set(key, path)
  }
  return paths
}
