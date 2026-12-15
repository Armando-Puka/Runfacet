import type { Composition, MapNode, MapEdge, NodeKind, Source, Orientation } from '../../shared/map-types.js'
import type { Point, Position } from './map-layout.js'
import { button, el, icon, svg } from '../dom.js'
import { arrange, bounds, cardWidth as width, cardHeight as height } from './map-layout.js'
import { arrangeLive } from './live-layout.js'
import { cardLabels, type CardLabel } from './map-labels.js'
import { routeEdges, canPlace } from './routing.js'
import { stages } from '../timeline.js'

interface CanvasActions {
  select(id: string): void
  scope(id: string): void
  edge(edge: MapEdge): void
  clear(): void
}

interface Model {
  key: string
  live?: boolean
  file?: string
  nodes: MapNode[]
  visible: MapNode[]
  edges: MapEdge[]
  orientation: Orientation
  focus: string[]
  filter: NodeKind | null
  path?: string[]
  reachable: Set<string> | null
  active: string | null
  selected: string | null
  relation: MapEdge | null
  locate: boolean
}

interface Camera extends Point {
  fit: 'connection' | 'auto' | 'all' | null
  points: Map<string, Position>
  positions: Position[]
  key?: string
  manual?: boolean
  zoom: number
}

interface Drag extends Point {
  id: number
  point?: Position
  ox: number
  oy: number
  moved: boolean
  target: HTMLElement
}

export const stageName = (node: MapNode) => {
  if (node.kind === 'folder') return node.range ? 'Group' : 'Folder'
  if (node.kind === 'file') return node.label.includes('.') ? node.label.split('.').at(-1)!.toUpperCase().slice(0, 12) || 'File' : 'File'
  if (node.kind === 'function') {
    const kind = node.fn?.kind ?? 'function'
    if (kind === 'module') return 'Module scope'
    return node.fn?.async ? 'Async ' + kind : kind[0].toUpperCase() + kind.slice(1)
  }
  if (node.kind !== 'module') return stages[node.kind] ?? node.kind
  return /tsx?$|[cm]ts$/.test(node.label) ? 'TypeScript' : 'JavaScript'
}

export const citation = (source: Source) => source.path.split('/').at(-1) + ':' + source.start +
  (source.end > source.start ? '–' + source.end : '')

const limit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const center = (p: Point) => ({ x: p.x + width / 2, y: p.y + height / 2 })

// Leave the central ports available for calls to other functions. A loop
// stays inside the minimum gap enforced even when a card is dragged.
function recursiveRoute(point: Point) {
  return 'M ' + (point.x + 36) + ' ' + point.y + ' v -9 q 0 -11 11 -11 h 24 q 11 0 11 11 v 9'
}

function compositionBar(mix: Composition) {
  const bar = el('span', 'language-bar')
  for (const [language, count] of Object.entries(mix)) {
    if (!count) continue
    const section = el('span', 'lang-' + language)
    section.style.flexGrow = String(count)
    bar.append(section)
  }
  return bar
}

export function legend(mix: Composition) {
  return el('span', 'language-key', Object.entries(mix).filter(([, n]) => n > 0).map(([name, count]) =>
    el('span', '', el('i', 'lang-' + name), name, el('b', '', count.toLocaleString()))))
}

function markers() {
  const defs = svg('defs')
  for (const id of ['arrowhead', 'brighthead']) {
    const marker = svg('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' })
    marker.append(svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: id }))
    defs.append(marker)
  }
  return defs
}

export function mapCanvas(actions: CanvasActions) {
  const connections = svg('svg', { class: 'connections', width: 1, height: 1 })
  const graph = el('div', 'graph', connections)
  const canvas = el('div', 'canvas', graph)
  canvas.tabIndex = -1
  canvas.setAttribute('role', 'group')
  canvas.setAttribute('aria-label', 'System map canvas')
  const percent = button('100%', () => zoomAt(1), { className: 'map-scale' })
  percent.dataset.tooltip = 'Actual size'
  percent.dataset.shortcut = '0'
  const quick = (label: string, glyph: string, run: () => void, shortcut?: string) => button(label, run, { icon: glyph, only: true, shortcut })
  const overview = svg('svg', { class: 'map-minimap', role: 'img', 'aria-label': 'Map overview', preserveAspectRatio: 'xMidYMid meet' })
  const windowRect = svg('rect', { class: 'mini-window', rx: 7 })
  const mini = quick('Toggle minimap', 'mini', () => {
    showMini = !overview.classList.contains('visible')
    paint()
  })
  const tools = el('div', 'map-zoom map-glass',
    quick('Zoom out', 'minus', () => zoomAt(camera.zoom / 1.2), '−'), percent,
    quick('Zoom in', 'plus', () => zoomAt(camera.zoom * 1.2), '+'),
    el('span', 'tool-divider'), quick('Fit map', 'fit', () => fit(true), 'F'), mini)
  const frame = el('div', 'map-viewport', canvas, tools, overview)
  const views = new Map<string, Camera>()
  const cards = new Map<string, HTMLDivElement>()
  const lines = new Map<MapEdge, SVGGElement>()
  const miniNodes = new Map<string, SVGRectElement>()
  let model: Model, camera: Camera, content: ReturnType<typeof bounds>, pendingFrame: number
  let hovered: string | null, showMini: boolean | undefined, drag: Drag | null, tabStop: string | null
  let lastSize: { w: number; h: number } | undefined
  const room = () => ({ w: canvas.clientWidth, h: canvas.clientHeight - (canvas.clientHeight > 235 ? 56 : 0) })

  function paint(smooth = false) {
    if (!camera || !content) return
    const { zoom, x, y } = camera
    const { w, h } = room()
    graph.classList.toggle('glide', smooth)
    graph.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + zoom + ')'
    canvas.style.backgroundPosition = (x % 22) + 'px ' + (y % 22) + 'px'
    percent.textContent = (zoom < .01 ? '<1' : Math.round(zoom * 100)) + '%'
    const visible = showMini ?? (content.width * zoom > w || content.height * zoom > h)
    mini.setAttribute('aria-pressed', String(visible))
    overview.classList.toggle('visible', visible)
    windowRect.setAttribute('x', String(-x / zoom))
    windowRect.setAttribute('y', String(-y / zoom))
    windowRect.setAttribute('width', String(w / zoom))
    windowRect.setAttribute('height', String(h / zoom))
  }

  function fit(explicit = false) {
    const { w, h } = room()
    if (!content || !w || !h) return
    const factor = Math.min(Math.max(w - 60, w * .78) / content.width, Math.max(h - 58, h * .76) / content.height)
    camera.fit = explicit ? 'all' : 'auto'
    camera.zoom = !explicit && !model.live && factor < .55 ? Math.min(.82, h / (height + 22)) : Math.min(factor, 1.12)
    centerOn(camera.points.get(model.selected ?? model.active ?? '') ?? camera.positions[0])
    paint(explicit)
  }

  function centerOn(point: Point) {
    const { w, h } = room()
    const { zoom } = camera
    const target = center(point)
    function axis(size: number, origin: number, length: number, coordinate: number) {
      const free = size - length * zoom
      const offset = size / 2 - (coordinate - origin) * zoom
      return (free >= 0 ? free / 2 : limit(offset, free - 26, 26)) - origin * zoom
    }
    camera.x = axis(w, content.x, content.width, target.x)
    camera.y = axis(h, content.y, content.height, target.y)
  }

  function frameConnection() {
    if (!model.relation) return
    const start = camera.points.get(model.relation.from)
    const end = camera.points.get(model.relation.to)
    if (!start || !end) return
    const { w, h } = room()
    const pair = bounds([start, end])
    const scale = Math.min((w - 50) / pair.width, (h - 40) / pair.height)
    camera.zoom = limit(scale, .45, 1.12)
    camera.fit = 'connection'
    centerOn({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 })
    paint(true)
  }

  function clampPan() {
    const { w, h } = room()
    const { zoom } = camera
    const margin = Math.min(w / 3, h / 3, 100)
    camera.x = limit(camera.x, margin - (content.x + content.width) * zoom, w - margin - content.x * zoom)
    camera.y = limit(camera.y, margin - (content.y + content.height) * zoom, h - margin - content.y * zoom)
  }

  function zoomAt(amount: number, x = room().w / 2, y = room().h / 2, smooth = true) {
    const zoom = limit(amount, Math.min(camera.zoom, .08), 2.5)
    const factor = zoom / camera.zoom
    camera.x = x - (x - camera.x) * factor
    camera.y = y - (y - camera.y) * factor
    camera.zoom = zoom
    camera.fit = null
    clampPan()
    paint(smooth)
  }

  function reveal(id: string | null, force = false) {
    if (!id) return
    const point = camera?.points.get(id)
    if (!point) return
    const { w, h } = room()
    const { zoom, x, y } = camera
    if (!force && point.x * zoom + x >= 8 && point.y * zoom + y >= 8 &&
        (point.x + width) * zoom + x <= w - 8 && (point.y + height) * zoom + y <= h - 8) return
    if (force && zoom < .95) {
      camera.fit = null
      camera.zoom = Math.min(.95, (w - 42) / width)
    }
    centerOn(point)
    paint(true)
  }

  function highlight() {
    if (!model) return
    const { selected, relation, focus, path, reachable, active } = model
    const anchor = relation ? null : hovered ?? (model.filter ? null : selected)
    const related = new Set(anchor ? [anchor] : [])
    const trail = new Set(path?.slice(1).map((id, i) => path[i] + ':' + id))
    const focused = new Set(focus)
    for (const [edge, group] of lines) {
      const adjacent = anchor && (edge.from === anchor || edge.to === anchor)
      const chosen = relation?.from === edge.from && relation.to === edge.to
      const traveled = focused.has(edge.from) && focused.has(edge.to)
      const traced = trail.has(edge.from + ':' + edge.to)
      const lit = path ? traced : chosen || adjacent || (!anchor && !relation && traveled)
      if (adjacent || chosen) { related.add(edge.from); related.add(edge.to) }
      group.classList.toggle('lit', !!lit)
      const outgoing = edge.sites && !path && edge.from === selected && anchor === selected
      group.classList.toggle('flowing', !!(chosen || traced || outgoing || (!model.live && active && edge.to === active)))
      group.classList.toggle('dim', !lit && !!(path || anchor || relation || focus.length))
    }
    for (const [id, card] of cards) {
      const marked = path ? path.includes(id) : related.size ? related.has(id) : !focus.length || focused.has(id)
      card.classList.toggle('dim', reachable ? !reachable.has(id) : !marked && (!!model.filter || id !== selected))
      card.classList.toggle('selected', selected === id)
      card.classList.toggle('current', active === id)
      card.classList.toggle('on-path', !!path?.includes(id))
      card.classList.toggle('related', related.has(id) && anchor !== id)
      miniNodes.get(id)?.classList.toggle('marked', id === selected || id === active || !!path?.includes(id))
      const control = card.firstElementChild!
      control.setAttribute('aria-pressed', String(selected === id))
      if (active === id) control.setAttribute('aria-current', 'step')
      else control.removeAttribute('aria-current')
    }
  }

  // A single click opens the inspector, which can move the card out from
  // under a second click. Keep the hit target still during a double-click.
  let pendingSelection: AbortController | undefined
  function delaySelection(control: HTMLButtonElement, id: string) {
    pendingSelection?.abort()
    const pending = pendingSelection = new AbortController()
    const cancel = () => pending.abort()
    const timer = setTimeout(() => {
      cancel()
      if (control.isConnected && model.visible.some(node => node.id === id)) actions.select(id)
    }, 300)
    control.classList.add('pending')
    pending.signal.onabort = () => {
      clearTimeout(timer)
      control.classList.remove('pending')
    }
    document.addEventListener('pointerdown', cancel, { capture: true, signal: pending.signal })
    document.addEventListener('keydown', cancel, { capture: true, signal: pending.signal })
  }

  function makeCard(node: MapNode, label: CardLabel) {
    const children = node.functionCount ?? label.count
    const title = stageName(node)
    const file = node.kind === 'module' || node.kind === 'file'
    const external = !!node.fn && !!model.file && node.source?.path !== model.file
    const context = node.fn && (external || !model.file) ? label.module : undefined
    const heading = el('span', 'node-head', el('span', 'node-icon', icon(node.kind)),
      el('span', 'node-role', file ? node.label : context ?? title),
      node.stepIndex !== undefined && node.stepIndex >= 0 ? el('span', 'step-number', String(node.stepIndex + 1).padStart(2, '0')) : null)
    const select: HTMLButtonElement = button('', event => {
      if (drag?.moved) return
      if (children && event.detail && !model.reachable && !model.path) {
        if (event.detail === 2) actions.scope(node.id)
        else delaySelection(select, node.id)
      } else actions.select(node.id)
    }, { className: 'node-select' })
    if (node.fn) {
      const fn = node.fn
      heading.append(el('span', 'spacer'))
      if (fn.recursive) heading.append(icon('recursive'))
      if (fn.exported) heading.append(el('span', 'function-export', 'export'))
      const signature = fn.kind === 'module' ? node.source?.path.split('/').at(-1) :
        fn.kind === 'callback' ? node.label : fn.signature.replace(/^async /, '')
      const location = el('span', 'node-citation', external ? icon('diagonal') : null,
        el('bdi', 'function-symbol', signature), node.source ? el('span', 'function-line', 'L' + node.source.start) : null)
      select.append(heading, el('strong', '', label.title), location)
      const stats = [fn.inbound + (fn.inbound === 1 ? ' caller' : ' callers'),
        fn.outbound + (fn.outbound === 1 ? ' function called' : ' functions called'),
        fn.recursive && 'Recursive', external && 'Other file']
      select.dataset.tooltip = [fn.signature, node.detail, stats.filter(Boolean).join(' · ')].filter(Boolean).join('\n')
    } else if (model.live && node.kind === 'data') {
      heading.querySelector('.node-role')!.textContent = 'Database'
      heading.append(el('span', 'spacer'), el('span', 'watch-hit'))
      select.append(heading, el('strong', '', node.label), el('span', 'node-citation', node.detail))
    } else if (node.composition) {
      select.append(el('span', 'folder-title', el('span', 'node-icon', icon('folder')), el('strong', '', label.title)),
        el('span', 'node-citation', node.detail), compositionBar(node.composition))
    } else if (file) {
      const fn = label.representative
      const summary = fn ? (fn.fn?.exported ? 'Exports ' : 'Defines ') + fn.label :
        title === 'File' ? title : title + ' file'
      select.append(heading, el('strong', '', label.title), el('span', 'node-citation', summary))
      select.dataset.tooltip = node.detail + '\n' + summary
    } else {
      const caption = node.source ? citation(node.source) : node.detail
      select.append(heading, el('strong', '', label.title), el('span', 'node-citation', caption || 'No source supplied'))
    }
    select.setAttribute('aria-label', node.label)
    select.dataset.tooltip ??= node.composition ? node.label + '\n' + Object.entries(node.composition)
      .filter(([, count]) => count).map(([name, count]) => name + ' ' + count).join(' · ') : node.detail || node.label
    if (file || node.fn || node.composition) {
      select.setAttribute('aria-description', label.title + '. ' + select.dataset.tooltip)
    }
    const collection = node.kind === 'folder' ? node.range ? ' group' : ' folder' : ' subsystem'
    const open = node.kind === 'module' ? 'Open functions in ' + node.label : 'Open ' + node.label + collection
    const drill = children ? button(open, () => actions.scope(node.id),
      { className: 'node-drill' }) : null
    if (drill) {
      drill.setAttribute('aria-label', open)
      drill.dataset.tooltip = open
      drill.replaceChildren(...(node.kind === 'folder' ? [icon('right')] :
        [icon(node.kind === 'module' ? 'function' : 'layers'), children.toLocaleString(), icon('right')]))
    }
    const card = el('div', 'map-node ' + node.kind, select, drill)
    card.dataset.id = node.id
    card.classList.toggle('other-file', external)
    if (node.kind === 'module') card.classList.add(title === 'TypeScript' ? 'ts' : 'js')
    card.onpointermove = () => {
      if (!drag && hovered !== node.id) { hovered = node.id; highlight() }
    }
    card.onpointerleave = () => { hovered = null; highlight() }
    card.addEventListener('focusin', event => {
      setTabStop(node.id)
      if (event.target instanceof Element && event.target.matches(':focus-visible')) reveal(node.id)
    })
    return card
  }

  // Keep a 300-step trace navigable without hundreds of Tab presses. The
  // current card, its drill-in button and its connections remain tabbable.
  function setTabStop(id: string) {
    if (tabStop === id || !cards.has(id)) return
    tabStop = id
    for (const [key, card] of cards) {
      for (const control of card.querySelectorAll('button')) control.tabIndex = key === id ? 0 : -1
    }
    for (const [edge, group] of lines) {
      group.lastElementChild!.setAttribute('tabindex', edge.from === id || edge.to === id ? '0' : '-1')
    }
  }

  function positionCard(point: Position) {
    const card = cards.get(point.id)!
    card.style.transform = 'translate(' + point.x + 'px,' + point.y + 'px)'
  }

  function drawRoutes() {
    const links = model.edges.filter(edge => edge.from !== edge.to)
    const routes = routeEdges(camera.positions, links.map(e => [e.from, e.to]), width, height)
    for (const [edge, group] of lines) {
      const path = edge.from === edge.to ? recursiveRoute(camera.points.get(edge.from)!) : routes.get(edge.from + ':' + edge.to)
      if (!path) continue
      for (const child of group.querySelectorAll('path')) child.setAttribute('d', path)
      const count = group.querySelector<SVGGElement>('.link-count')
      if (count) {
        const line = group.querySelector('path')!
        const middle = line.getPointAtLength(line.getTotalLength() / 2)
        count.setAttribute('transform', 'translate(' + middle.x + ' ' + middle.y + ')')
        count.style.visibility = ''
      }
    }
  }

  function buildGraph() {
    cards.clear()
    lines.clear()
    hovered = tabStop = null
    connections.replaceChildren(markers())
    const labels = new Map(model.visible.map(n => [n.id, n.label]))
    for (const edge of model.edges) {
      const group = svg('g', { class: edge.database ? 'connection database-link' : edge.network ? 'connection network-link' : 'connection' })
      const label = labels.get(edge.from) + ' → ' + labels.get(edge.to)
      const hit = svg('path', { class: 'link-hit', tabindex: '0', role: 'button', 'aria-label': label + '. ' + edge.reason })
      hit.dataset.tooltip = edge.reason
      hit.onclick = () => actions.edge(edge)
      hit.onkeydown = event => {
        if (['Enter', ' '].includes(event.key)) { event.preventDefault(); actions.edge(edge) }
      }
      hit.onfocus = () => { if (hit.matches(':focus-visible')) reveal(edge.from) }
      group.append(svg('path', { class: 'link' }), svg('path', { class: 'link-motion' }))
      if (edge.members || (edge.sites && edge.sites.length > 1)) {
        const count = svg('g', { class: 'link-count' })
        count.onclick = () => actions.edge(edge)
        count.dataset.tooltip = edge.reason
        const text = svg('text', { 'text-anchor': 'middle', y: 4 })
        text.textContent = (edge.members ?? edge.sites)!.length.toLocaleString()
        const w = 14 + text.textContent.length * 7
        count.append(svg('rect', { x: -w / 2, y: -10, rx: 8, width: w, height: 20 }), text)
        group.append(count)
      }
      group.append(hit)
      lines.set(edge, group)
      connections.append(group)
    }
    const captions = cardLabels(model.visible, model.nodes)
    for (const node of model.visible) cards.set(node.id, makeCard(node, captions.get(node.id)!))
    graph.replaceChildren(...cards.values(), connections)
    setTabStop(model.visible[0]?.id)
    graph.style.setProperty('--card-width', width + 'px')
    graph.style.setProperty('--card-height', height + 'px')
  }

  function drawOverview() {
    content = bounds(camera.positions)
    if (model.edges.some(edge => edge.from === edge.to && camera.points.get(edge.from)?.y === content.y)) {
      content.y -= 30
      content.height += 30
    }
    miniNodes.clear()
    overview.setAttribute('viewBox', [content.x - 26, content.y - 26, content.width + 52, content.height + 52].join(' '))
    const elements: SVGElement[] = model.edges.map(edge => {
      const a = center(camera.points.get(edge.from)!), b = center(camera.points.get(edge.to)!)
      return svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y })
    })
    for (const { id, x, y } of camera.positions) {
      const card = cards.get(id)!
      const classes = 'mini-node ' + card.className.split(' ')[1] + (card.classList.contains('other-file') ? ' other-file' : '')
      const node = svg('rect', { x, y, width, height, rx: 15, class: classes })
      miniNodes.set(id, node)
      elements.push(node)
    }
    overview.replaceChildren(...elements, windowRect)
    highlight()
  }

  function layout(reset = false) {
    const { w, h } = room()
    if (!model || !w || h <= 0) return
    // Opening the inspector should not turn a horizontal graph on its side.
    const stage = frame.parentElement!
    const width = Math.max(120, stage.clientWidth - 60)
    const height = Math.max(100, stage.clientHeight - 112)
    const points = camera.manual ? camera.positions : model.live && model.orientation === 'auto'
      ? arrangeLive(model.visible, model.edges, width, height)
      : arrange(model.visible, model.edges.filter(e => e.from !== e.to), model.orientation, width, height)
    const key = JSON.stringify(points)
    const resized = lastSize && (w !== lastSize.w || h !== lastSize.h)
    if (reset || camera.key !== key) {
      camera.positions = points
      camera.points = new Map(points.map(p => [p.id, p]))
      camera.key = key
      for (const point of points) positionCard(point)
      drawRoutes()
      drawOverview()
    }
    if (camera.fit === 'connection' && model.relation) frameConnection()
    else if (camera.fit) fit(camera.fit === 'all')
    else {
      if (resized && lastSize && !reset) {
        camera.x += (w - lastSize.w) / 2
        camera.y += (h - lastSize.h) / 2
      }
      clampPan()
      paint()
    }
    lastSize = { w, h }
    if (!reset && !model.relation) reveal(model.selected ?? model.active)
  }

  function update(next: Model) {
    const previous = model
    const changed = next.key !== model?.key || next.file !== model?.file ||
      next.visible.some((node, i) => node.id !== model.visible[i]?.id || node.functionCount !== model.visible[i]?.functionCount)
    model = next
    if (changed) {
      drag = null
      camera = views.get(next.key) ?? { fit: 'auto', points: new Map(), positions: [], zoom: 1, x: 0, y: 0 }
      views.set(next.key, camera)
      if (views.size > 60) views.delete(views.keys().next().value!)
      buildGraph()
      if (camera.manual && (camera.positions.length !== cards.size || camera.positions.some(p => !cards.has(p.id)))) {
        camera.manual = false
        camera.fit = 'auto'
      }
      layout(true)
    }
    highlight()
    if (next.relation) {
      if (changed || next.relation.from !== previous.relation?.from || next.relation.to !== previous.relation?.to) {
        frameConnection()
      }
      return
    }
    if (camera.fit === 'connection') fit()
    const target = next.selected ?? next.active
    if (target && !canvas.contains(document.activeElement)) setTabStop(target)
    if (target && (changed || target !== (previous.selected ?? previous.active) || next.locate)) reveal(target, next.locate)
  }

  function reset() {
    camera.manual = false
    camera.fit = 'auto'
    layout(true)
  }

  canvas.onpointerleave = () => {
    if (hovered) { hovered = null; highlight() }
  }

  canvas.onwheel = event => {
    event.preventDefault()
    const rect = canvas.getBoundingClientRect()
    if (event.ctrlKey || event.metaKey || event.deltaMode !== 0) {
      const dy = event.deltaY * (event.deltaMode ? 15 : 1)
      zoomAt(camera.zoom * Math.exp(-dy * .008), event.clientX - rect.left, event.clientY - rect.top, false)
    } else {
      camera.fit = null
      camera.x -= event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX
      camera.y -= event.shiftKey ? 0 : event.deltaY
      clampPan()
      paint()
    }
  }

  canvas.onpointerdown = event => {
    if (!(event.target instanceof Element) || event.button > 1 || event.target.closest('.node-drill,.link-hit,.link-count')) return
    const select = event.target.closest<HTMLButtonElement>('.node-select')
    const point = !event.button && select ? camera.points.get(select.parentElement!.dataset.id!) : undefined
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, point, ox: point ? point.x : camera.x,
      oy: point ? point.y : camera.y, moved: false, target: select ?? canvas }
    if (!point) canvas.focus({ preventScroll: true })
    drag.target.setPointerCapture(event.pointerId)
  }
  canvas.onpointermove = event => {
    if (drag?.id !== event.pointerId || !event.buttons) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 4) return
    drag.moved = true
    camera.fit = null
    const point = drag.point
    if (point) {
      const candidate = { x: Math.round((drag.ox + dx / camera.zoom) / 4) * 4, y: Math.round((drag.oy + dy / camera.zoom) / 4) * 4 }
      if (!canPlace(candidate, camera.positions.filter(item => item !== point), width, height)) return
      camera.manual = true
      Object.assign(point, candidate)
      positionCard(point)
      // Keep incident lines attached under the pointer. Re-route around
      // obstacles once on release rather than running grid search per frame.
      for (const [edge, group] of lines) {
        if (edge.from !== point.id && edge.to !== point.id) continue
        const a = center(camera.points.get(edge.from)!), b = center(camera.points.get(edge.to)!)
        const segment = edge.from === edge.to ? recursiveRoute(point) : 'M ' + a.x + ' ' + a.y + ' L ' + b.x + ' ' + b.y
        for (const path of group.querySelectorAll('path')) path.setAttribute('d', segment)
        const count = group.querySelector<SVGGElement>('.link-count')
        if (count) count.style.visibility = 'hidden'
      }
    } else {
      camera.x = drag.ox + dx
      camera.y = drag.oy + dy
      clampPan()
      paint()
    }
  }
  canvas.onpointercancel = canvas.onpointerup = event => {
    if (drag?.id !== event.pointerId) return
    if (drag.moved && drag.point) {
      camera.key = JSON.stringify(camera.positions)
      drawRoutes()
      drawOverview()
      paint()
    }
    if (!drag.moved && !drag.point && event.button === 0 && event.type === 'pointerup') actions.clear()
    const ending = drag
    setTimeout(() => { if (ending === drag) drag = null }, 0)
  }

  function panOverview(event: PointerEvent) {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(overview.getScreenCTM()!.inverse())
    camera.fit = null
    camera.x = room().w / 2 - p.x * camera.zoom
    camera.y = room().h / 2 - p.y * camera.zoom
    clampPan()
    paint()
  }
  overview.onpointerdown = event => { overview.setPointerCapture(event.pointerId); panOverview(event) }
  overview.onpointermove = event => { if (overview.hasPointerCapture(event.pointerId)) panOverview(event) }

  canvas.onkeydown = event => {
    if (!(event.target instanceof Element)) return
    const card = event.target.closest<HTMLElement>('.map-node')
    const directions: Record<string, number[]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }
    const vector = directions[event.key]
    if (!vector && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    if (!vector) {
      const node = event.key === 'Home' ? model.visible[0] : model.visible.at(-1)!
      cards.get(node.id)!.querySelector('button')!.focus({ preventScroll: true })
      return
    }
    const [dx, dy] = vector
    const origin = camera.points.get(card?.dataset.id ?? model.selected ?? '')
    const candidates = origin ? camera.positions.flatMap(p => {
      const along = (p.x - origin.x) * dx + (p.y - origin.y) * dy
      const across = Math.abs((p.y - origin.y) * dx - (p.x - origin.x) * dy)
      return along > 0 ? [{ point: p, score: along + across * 2 }] : []
    }).sort((a, b) => a.score - b.score) : []
    const target = candidates[0]?.point ?? origin ?? camera.positions[0]
    cards.get(target.id)!.querySelector('button')!.focus({ preventScroll: true })
    reveal(target.id)
  }

  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(pendingFrame)
    pendingFrame = requestAnimationFrame(() => layout())
  })
  observer.observe(canvas)
  return { frame, update, reset, fit: () => fit(true), zoom: (delta: number) => zoomAt(delta ? camera.zoom * delta : 1),
    reveal: (id: string) => reveal(id, true), dispose: () => { pendingSelection?.abort(); observer.disconnect(); cancelAnimationFrame(pendingFrame) } }
}
