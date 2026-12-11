import { button, el, empty, icon, picker, svg } from './dom.mjs'
import { routeEdges, canPlace } from './routing.mjs'

const width = 178
const height = 64
const gapX = 82
const gapY = 46

function layout(nodes, edges) {
  const incoming = new Map(nodes.map(node => [node.id, 0]))
  const depth = new Map(incoming)
  for (const edge of edges) incoming.set(edge.to, incoming.get(edge.to) + 1)
  const queue = nodes.filter(node => !incoming.get(node.id)).map(node => node.id)
  for (const id of queue) {
    for (const edge of edges.filter(edge => edge.from === id)) {
      depth.set(edge.to, Math.max(depth.get(edge.to), depth.get(id) + 1))
      incoming.set(edge.to, incoming.get(edge.to) - 1)
      if (!incoming.get(edge.to)) queue.push(edge.to)
    }
  }
  const slots = [[], [], []]
  nodes.forEach((node, index) => {
    const column = queue.includes(node.id) ? depth.get(node.id) % 3 : index % 3
    slots[column].push(node)
  })
  const rows = Math.max(...slots.map(column => column.length))
  return slots.flatMap((column, index) => column.map((node, row) => ({
    id: node.id, x: 44 + index * (width + gapX),
    y: 42 + (row + (rows - column.length) / 2) * (height + gapY),
  })))
}

export function mapDock(body, act) {
  const saved = new Map()
  let zoom = 1
  let activeView = ''
  function render(state) {
    const map = state.maps.find(item => item.id === state.mapId)
    const observed = state.events.find(event => event.id === state.eventId)
    const browserStep = observed ? button(observed.label, () => act('event', { id: observed.id }),
      { className: 'browser-step', icon: 'record' }) : null
    if (!map) {
      body.replaceChildren(...(browserStep ? [el('div', 'toolbar', el('span', 'badge observed', 'Browser'), browserStep)] : []),
        empty('map', 'Explore an execution path',
        'Ask Codex how something works. Its map will link each step to source.',
        button('Ask Codex', () => document.dispatchEvent(new Event('focus-chat')), { className: 'button', icon: 'chat' })))
      return
    }
    const visible = map.nodes.filter(node => node.parent === state.scope)
    const edges = map.edges.filter(edge => visible.some(node => node.id === edge.from) && visible.some(node => node.id === edge.to))
    const view = map.id + '/' + (state.scope || 'root')
    if (!saved.has(view)) saved.set(view, layout(visible, edges))
    const positions = saved.get(view)
    const sameView = activeView === view
    const previous = body.querySelector('.canvas')
    const scroll = sameView && previous ? [previous.scrollLeft, previous.scrollTop] : [0, 0]
    activeView = view
    const scope = map.nodes.find(node => node.id === state.scope)
    const graphWidth = Math.max(width + 90, ...positions.map(node => node.x + width + 44))
    const graphHeight = Math.max(230, ...positions.map(node => node.y + height + 42))
    const graph = el('div', 'graph')
    const frame = el('div', 'graph-frame', graph)
    const canvas = el('div', 'canvas', frame)
    const fit = () => {
      const effective = Math.min(1, (canvas.clientWidth - 24) / graphWidth, (canvas.clientHeight - 18) / graphHeight)
      zoom = Math.max(.45, Number.isFinite(effective) ? effective : 1)
      scale()
    }
    const scale = () => {
      graph.style.width = graphWidth + 'px'
      graph.style.height = graphHeight + 'px'
      graph.style.transform = 'scale(' + zoom + ')'
      frame.style.width = graphWidth * zoom + 'px'
      frame.style.height = graphHeight * zoom + 'px'
      scaleLabel.textContent = Math.round(zoom * 100) + '%'
    }
    const scaleLabel = el('span', 'percent mono')
    const changeZoom = amount => { zoom = Math.max(.35, Math.min(1.65, zoom + amount)); scale() }
    const history = picker('Investigation history', [...state.maps].reverse().map(item => [item.id, item.title]),
      map.id, id => act('map', { id }))
    const toolbar = el('div', 'toolbar map-toolbar', history, scope ?
      button(scope.label, () => act('scope', { id: scope.parent }), { icon: 'back' }) : null,
      el('span', 'spacer'),
      map.focus.length ? button(state.focus.length ? 'Show all' : 'Focus path', () => act('focus', { clear: !!state.focus.length })) : null,
      button('−', () => changeZoom(-.12)), scaleLabel, button('+', () => changeZoom(.12)), button('Fit', fit))
    const connections = svg('svg', { width: graphWidth, height: graphHeight, class: 'connections' })
    const defs = svg('defs')
    for (const id of ['arrowhead', 'brighthead']) {
      const marker = svg('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' })
      marker.append(svg('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: id }))
      defs.append(marker)
    }
    connections.append(defs)
    const renderRoutes = () => {
      const paths = routeEdges(positions, edges.map(edge => [edge.from, edge.to]), width, height)
      connections.replaceChildren(defs)
      for (const edge of edges) {
        const d = paths.get(edge.from + ':' + edge.to)
        if (!d) continue
        const focused = !state.focus.length || (state.focus.includes(edge.from) && state.focus.includes(edge.to))
        const selected = state.relation?.from === edge.from && state.relation?.to === edge.to
        const line = svg('path', { d, class: 'link' + (focused ? '' : ' dim') + (selected ? ' highlighted' : ''),
          'marker-end': 'url(#' + (selected ? 'brighthead' : 'arrowhead') + ')' })
        const hit = svg('path', { d, class: 'link-hit', tabindex: '0', role: 'button', 'aria-label': edge.reason })
        hit.append(svg('title'))
        hit.firstChild.textContent = edge.reason
        hit.onclick = () => act('edge', { from: edge.from, to: edge.to })
        hit.onkeydown = event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); hit.onclick() } }
        connections.append(line, hit)
      }
    }
    graph.append(connections)
    const positionCard = (card, point) => { card.style.left = point.x + 'px'; card.style.top = point.y + 'px' }
    for (const node of visible) {
      const position = positions.find(item => item.id === node.id)
      const children = map.nodes.some(item => item.parent === node.id)
      const dim = state.focus.length && !state.focus.includes(node.id)
      const card = el('button', ['map-node', node.kind, dim ? 'dim' : '', state.nodeId === node.id ? 'selected' : ''].join(' '),
        el('span', 'node-icon', icon(node.kind)), el('span', 'node-label', el('small', '', node.kind), el('strong', '', node.label)),
        children ? el('span', 'drill', '↳') : null)
      card.title = node.detail + (children ? ' (double-click to drill in)' : '')
      positionCard(card, position)
      let drag, moved = false
      card.onpointerdown = event => { if (event.button === 0) { drag = [event.clientX, event.clientY, position.x, position.y]; moved = false } }
      card.onpointermove = event => {
        if (!drag || !event.buttons) return
        const dx = (event.clientX - drag[0]) / zoom, dy = (event.clientY - drag[1]) / zoom
        if (!moved && Math.hypot(dx, dy) < 6) return
        if (!moved) card.setPointerCapture(event.pointerId)
        moved = true
        const target = { x: Math.max(20, Math.min(graphWidth - width - 20, drag[2] + dx)),
          y: Math.max(20, Math.min(graphHeight - height - 20, drag[3] + dy)) }
        if (canPlace(target, positions.filter(item => item !== position), width, height)) {
          Object.assign(position, target)
          positionCard(card, position)
        }
      }
      card.onpointerup = card.onpointercancel = () => { drag = null; if (moved) renderRoutes() }
      card.onclick = () => { if (!moved) act('node', { id: node.id }); moved = false }
      card.ondblclick = () => { if (children) act('scope', { id: node.id }) }
      graph.append(card)
    }
    let pan
    canvas.onpointerdown = event => {
      if (event.button || event.target.closest('button,.link-hit')) return
      pan = [event.clientX, event.clientY, canvas.scrollLeft, canvas.scrollTop]
      canvas.setPointerCapture(event.pointerId)
    }
    canvas.onpointermove = event => {
      if (pan) canvas.scrollTo(pan[2] + pan[0] - event.clientX, pan[3] + pan[1] - event.clientY)
    }
    canvas.onpointerup = canvas.onpointercancel = () => { pan = null }
    const selected = map.nodes.find(item => item.id === state.nodeId)
    const meaning = state.relation ? state.relation.reason : selected?.detail
    const caption = el('div', 'canvas-caption', el('span', 'badge ' + (map.provenance ?? 'inferred'), map.provenance === 'observed' ? 'Reported run' : map.provenance === 'hypothetical' ? 'Hypothetical' : 'Source inferred'),
      meaning ? el('span', '', meaning) : null, browserStep,
      selected && map.nodes.some(item => item.parent === selected.id) ?
        button('Open subsystem', () => act('scope', { id: selected.id }), { icon: 'arrow' }) : null)
    body.replaceChildren(toolbar, canvas, caption)
    renderRoutes()
    if (sameView) { scale(); canvas.scrollTo(...scroll) } else fit()
  }
  return { render }
}
