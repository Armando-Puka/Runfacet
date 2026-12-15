import type { Act } from '../../shared/bridge.js'
import type { Diagram, MapEdge, MapNode, MapState, NodeKind, Orientation, TraceStep } from '../../shared/map-types.js'
import { button, el, icon, paged } from '../dom.js'
import { stateChanges } from '../../shared/state-changes.js'
import { popup } from '../menu.js'
import { timeline, stages } from '../timeline.js'
import { ancestors, connectionPage, pathsFrom, shortestPath } from './map-layout.js'
import { mapCanvas, stageName, citation, legend } from './map-canvas.js'
import { databaseId, requestFlow } from './request-flow.js'
import { activityText, liveControls, liveGraph } from './live-functions.js'
import { readableName } from './map-labels.js'
import { indexFor, functionPage, type FunctionPage } from './function-view.js'
import { browseFunctions, browseMaps, findNode, mapHelp, mapOrigin, mapText, newMap, projectInfo, startMap } from './map-browser.js'

type Option = { label: string; glyph: string; selected?: boolean; disabled?: boolean; run: () => void }
type Path = { start: string; ids?: undefined; error?: string } | { start: string; ids: string[]; index: number }

const tool = (label: string, glyph: string, run: () => void, shortcut?: string) =>
  button(label, run, { icon: glyph, only: true, shortcut })

function byId(graph: Diagram, id: string) {
  return indexFor(graph).byId.get(id)!
}

function stepSummary(step: TraceStep) {
  const summary = el('div', 'map-step-summary')
  if (step.branch) summary.append(el('div', 'map-branch', icon('logic'), 'Branch', el('code', '', step.branch)))
  if (step.before === undefined || step.after === undefined) return summary
  const groups = stateChanges(step.before, step.after)
  if (!groups.length) summary.append(el('div', 'muted', 'State unchanged'))
  const format = (value: unknown) => {
    if (value === undefined) return '—'
    if (Array.isArray(value)) return '[' + value.length + ' items]'
    if (value && typeof value === 'object') return '{…}'
    const text = JSON.stringify(value)
    return text.length > 45 ? text.slice(0, 44) + '…' : text
  }
  let shown = 0
  for (const group of groups) {
    for (const [field, before, after] of group.rows) {
      if (shown++ === 3) {
        summary.append(el('small', 'muted', 'More changes in Evidence'))
        return summary
      }
      const name = (group.key ? group.label + ' · ' : '') + (field === '$' ? 'State' : field.replace(/^\$\./, ''))
      summary.append(el('div', 'map-change', el('span', '', name),
        el('code', '', format(before)), icon('arrow'), el('code', '', format(after))))
    }
  }
  return summary
}

export function mapDock(body: HTMLElement, act: Act) {
  let state: MapState, map: Diagram
  let orientation: Orientation = 'auto', flat = false, expanded: boolean | undefined
  let path: Path | null = null, filter: NodeKind | null = null, isolated: string | null = null
  let connectionIndex = 0
  let functions: FunctionPage | null = null
  let localPage = 0, peerPage = 0, external = true, callbacks = true
  const history: { scope: string; node: string | null; page: number; peers: number }[] = []
  const overview = () => state.maps.find(item => item.project)
  function moduleFor(node: MapNode) {
    const project = overview()
    return project && node.kind === 'module' ? indexFor(project).files.get(node.detail) : undefined
  }
  let activeId: string | undefined, inspecting: string | null = null, locate: string | null = null
  let detailsKey: string | null = null, headerKey: string, timelineKey: string
  const panel = body.parentElement!
  const title = panel.querySelector<HTMLElement>('.panel-title')!
  const toolbar = el('div', 'map-toolbar')
  title.insertBefore(toolbar, title.querySelector('.spacer'))
  const details = el('aside', 'map-details')
  details.setAttribute('aria-label', 'Selection details')
  const context = el('div', 'map-context')
  const transport = el('div', 'map-transport')
  const flow = requestFlow(id => select(id, true), () => render(state),
    index => void act('evidence', { tab: 'requests', index }))
  const viewport = mapCanvas({
    select, scope, clear,
    edge: edge => {
      if (edge.database || edge.network) return flow.open()
      if (path) return
      void act('edge', { from: edge.from, to: edge.to })
    },
  })
  const stage = el('div', 'map-stage', viewport.frame, details)
  const feedback = el('output', 'map-feedback map-glass')
  viewport.frame.append(feedback)
  const live = liveControls(act, find)
  live.empty.hidden = true
  body.append(context, flow.element, live.empty, stage, transport)
  const watching = () => state.watch && state.watch.mapId === state.mapId && state.watch.status !== 'error' ? state.watch : null
  let welcome: HTMLElement | null = null, welcomeKey: string
  let displayed: Pick<Diagram, 'nodes' | 'edges'>, feedbackTimer: ReturnType<typeof setTimeout>

  async function copyMap() {
    try {
      await window.runfacet.copyText(mapText(map, displayed.nodes, displayed.edges))
      feedback.textContent = 'Copied visible map'
    } catch { feedback.textContent = 'Could not copy the map. Try a smaller selection.' }
    clearTimeout(feedbackTimer)
    feedbackTimer = setTimeout(() => { feedback.textContent = '' }, 2400)
  }

  function scope(id: string | null) {
    flat = false
    history.length = localPage = peerPage = 0
    callbacks = true
    path = filter = isolated = null
    if (state.scope === id) render(state)
    else void act('scope', { id })
  }

  function back() {
    const previous = history.pop()
    if (previous) {
      localPage = previous.page
      peerPage = previous.peers
      if (previous.node) select(previous.node, true, undefined, true)
      else void act('scope', { id: previous.scope })
    } else if (functions) scope(functions.file.parent)
    else scope(null)
  }

  function select(id: string, center = false, target?: string, returning = false) {
    if (id === databaseId) return flow.open()
    if (isolated && !map.edges.some(edge => edge.from === isolated && edge.to === id ||
      edge.from === id && edge.to === isolated) && id !== isolated) isolated = null
    if (path && !path.ids) {
      if (path.start === id) return
      const ids = shortestPath(map.edges, path.start, id)
      if (!ids.length) {
        path.error = 'No directed path to ' + byId(map, id).label + '. Choose another node.'
        render(state)
        return
      }
      path = { ...path, ids, index: 0 }
      id = path.start
      center = true
    } else if (path) {
      const i = path.ids.indexOf(id)
      if (i < 0) path = null
      else path.index = i
    }
    const next = byId(map, id)
    if (next.fn?.kind === 'callback') callbacks = true
    if (functions && next.fn && next.parent !== functions.file.id && !returning && !path && !isolated) {
      history.push({ scope: functions.file.id, node: inspecting, page: localPage, peers: peerPage })
      if (history.length > 40) history.shift()
      localPage = peerPage = 0
    }
    filter = null
    inspecting = id
    locate = center ? id : null
    if (state.nodeId === id && !state.relation && !state.playing && !state.following) render(state)
    else void act('node', { id, target })
  }

  function clear() {
    if (path || filter || isolated) {
      path = filter = isolated = null
      render(state)
    } else if (state.nodeId || state.relation) void act('clear-map-selection')
    else if (!watching() && (state.scope || flat)) back()
  }

  function startPath(node: MapNode) {
    path = { start: node.id }
    filter = isolated = null
    render(state)
    if (map.project && map.nodes.some(item => item.parent !== state.scope)) find()
  }

  function find() {
    const watch = watching()
    if (watch) {
      if (watch.hits.length) browseFunctions('Observed functions', watch.hits.map(hit => byId(map, hit.id)), id => {
        if (watching()?.hits.some(hit => hit.id === id)) select(id, true)
      })
      return
    }
    const destinations = path && !path.ids ? new Set(pathsFrom(map.edges, path.start).keys()) : null
    if (destinations && path) destinations.delete(path.start)
    const id = map.id
    findNode(map, node => { if (activeId === id) select(node, true) }, destinations)
  }

  function layoutMenu(anchor: HTMLElement) {
    const directions: [Orientation, string, string][] = [['auto', 'Automatic', 'align'], ['horizontal', 'Left to right', 'columns'], ['vertical', 'Top to bottom', 'rows']]
    const options: Option[] = directions.map(([id, label, glyph]) => ({
      label, glyph, selected: id === orientation, run: () => { orientation = id; render(state) },
    }))
    options.push({ label: 'Reset layout', glyph: 'reset', disabled: stage.hidden, run: () => viewport.reset() })
    if (!map.project && map.nodes.some(n => n.parent)) {
      options.push({ label: flat ? 'Group subsystems' : 'Show all levels', glyph: 'layers', run: () => {
        flat = !flat
        path = filter = isolated = null
        render(state)
      } })
    }
    const entry = map.entry
    if (entry) options.push({ label: 'Refresh imports', glyph: 'reload', run: () => act('map-imports', { entry }) })
    if (map.project) options.push({ label: state.backend?.status === 'running' ? 'Stop backend and refresh project' : 'Refresh project', glyph: 'reload',
      disabled: state.projectScan.phase === 'scanning', run: () => act('refresh-project') })
    else options.push({ label: 'Project overview', glyph: 'layers', run: () => act('project-map') })
    options.push({ label: 'Copy visible map', glyph: 'copy', disabled: stage.hidden, run: copyMap })
    options.push({ label: 'Import trace', glyph: 'import', run: () => act('import') })
    options.push({ label: 'Map controls', glyph: 'keyboard', run: mapHelp })
    popup(anchor, options, 'Map options')
  }

  function drawHeader(map?: Diagram) {
    const file = map?.project && state.scope ? byId(map, state.scope) : null
    const calls = file?.kind === 'module'
    const key = JSON.stringify([map?.id, map?.nodes.length, map?.edges.length, state.maps.length, state.projectScan.phase, !!watching(), !!state.preview, overview()?.project?.functionScan, calls && file.id])
    if (key === headerKey) return
    headerKey = key
    title.classList.toggle('has-map', !!map)
    toolbar.replaceChildren()
    if (!map) return
    const choose = button('', () => browseMaps(state.maps, id => act('map', { id })), { className: 'map-choose' })
    choose.setAttribute('aria-label', 'Investigation history')
    choose.setAttribute('aria-haspopup', 'dialog')
    choose.dataset.tooltip = 'Map history · ' + (map.entry ?? map.title)
    if (watching()) {
      choose.append(icon('activity'), el('span', '', el('strong', '', 'Live functions'), el('small', '', map.title)), icon('down'))
      const options: HTMLButtonElement = tool('Map options', 'align', () => layoutMenu(options))
      toolbar.append(choose, el('span', 'spacer'), tool('Find observed function', 'search', find, '/'), options)
      return
    }
    const count = map.project ? map.project.files.toLocaleString() + (map.project.files === 1 ? ' file' : ' files') :
      map.nodes.length + (map.entry ? map.nodes.length === 1 ? ' file' : ' files' : map.nodes.length === 1 ? ' node' : ' nodes')
    const metadata = el('small', '', el('span', map.provenance ?? 'inferred', calls ? 'Static calls' : mapOrigin(map)),
      ' · ' + (calls ? file.detail : count))
    choose.append(icon(calls ? 'function' : 'map'), el('span', '', el('strong', '', calls ? file.label : map.title), metadata), icon('down'))
    const layout: HTMLButtonElement = tool('Map options', 'align', () => layoutMenu(layout))
    layout.setAttribute('aria-haspopup', 'menu')
    layout.setAttribute('aria-expanded', 'false')
    const shortcut = map.project ? tool('Refresh project', 'reload', () => act('refresh-project')) :
      tool('Open project overview', 'layers', () => act('project-map'))
    if (state.projectScan.phase === 'scanning') {
      shortcut.disabled = true
      shortcut.classList.add('scanning')
    }
    const watchButton = state.preview && state.projectScan.phase === 'ready' && overview()?.project?.functionScan === 'ready'
      ? tool('Start live function map', 'activity', () => act('watch-functions')) : null
    toolbar.append(choose, el('span', 'spacer'), watchButton ?? shortcut, tool('Find in map', 'search', find, '/'),
      layout, tool('New map', 'plus', () => newMap(act)))
  }

  function functionControls(view: FunctionPage) {
    const controls = []
    const previous = history.at(-1)
    const parent = previous?.scope ?? view.file.parent
    const label = parent ? byId(map, parent).label : 'Overview'
    const backButton = button(label, back, { icon: 'left', className: 'fn-back' })
    backButton.dataset.tooltip = 'Back to ' + label
    const total = view.all.filter(node => node.fn?.kind !== 'module').length
    const count = total === 0 ? 'Module scope' : total.toLocaleString() + (total === 1 ? ' function' : ' functions')
    const list = button(count, () => {
      const id = map.id
      browseFunctions(view.file.label + ' · Functions', view.all, key => { if (id === activeId) select(key, true) })
    }, { icon: 'function', className: 'function-finder' })
    list.append(icon('down'))
    list.setAttribute('aria-label', 'Functions in ' + view.file.label)
    list.dataset.tooltip = 'Browse all functions in this file'
    controls.push(backButton, el('span', 'tool-divider'), list)
    function refresh() {
      if (state.nodeId || state.relation) void act('clear-map-selection')
      else render(state)
    }
    function pager(name: string, index: number, pages: number, setPage: (value: number) => void) {
      if (pages < 2) return
      const previous = tool('Previous ' + name, 'left', () => { setPage(index - 1); refresh() })
      previous.disabled = index === 0
      const next = tool('Next ' + name, 'right', () => { setPage(index + 1); refresh() })
      next.disabled = index === pages - 1
      controls.push(previous, el('small', '', index + 1 + ' / ' + pages), next)
    }
    pager('functions', view.page, view.pages, value => { localPage = value; peerPage = 0 })
    controls.push(el('span', 'spacer'))
    function toggle(label: string, glyph: string, on: boolean, change: () => void) {
      const item = button(label, () => { change(); refresh() }, { icon: glyph, className: 'fn-toggle' })
      item.setAttribute('aria-pressed', String(on))
      item.dataset.tooltip = (on ? 'Hide ' : 'Show ') + label.toLowerCase()
      controls.push(item)
      return item
    }
    if (view.hasCallbacks) {
      toggle('Callbacks', 'braces', callbacks, () => { callbacks = !callbacks; localPage = peerPage = 0 })
    }
    if (view.external.length) {
      const cross = toggle('Across files', 'diagonal', external, () => { external = !external; peerPage = 0 })
      cross.dataset.tooltip = (external ? 'Hide' : 'Show') + ' callers and callees from other files'
      cross.classList.add('cross-file')
      if (external) pager('external functions', view.externalPage, view.externalPages, value => { peerPage = value })
    }
    return controls
  }

  function contextBar(visible: MapNode[], edges: MapEdge[], pages: number) {
    const entries = []
    if (path?.ids) {
      const { ids, index } = path
      const current = byId(map, ids[index])
      const previous = tool('Previous node on path', 'left', () => select(ids[index - 1], true))
      const next = tool('Next node on path', 'right', () => select(ids[index + 1], true))
      previous.disabled = index === 0
      next.disabled = index === ids.length - 1
      entries.push(icon('path'), el('strong', '', current.label), el('span', 'spacer'), previous,
        el('small', '', index + 1 + ' / ' + ids.length), next, tool('Exit path', 'cross', clear))
    } else if (path) {
      entries.push(icon('path'), el('strong', '', path.error ?? 'Choose a destination from ' + byId(map, path.start).label),
        el('span', 'spacer'), tool('Find destination', 'search', find), tool('Cancel path', 'cross', clear))
    } else if (isolated) {
      const id = isolated
      const change = (delta: number) => {
        connectionIndex += delta
        select(id, true)
      }
      const anchor = byId(map, id)
      entries.push(icon('target'), el('strong', '', (anchor.fn ? 'Calls · ' : 'Connections to ') + anchor.label), el('span', 'spacer'))
      if (pages > 1) {
        const previous = tool('Previous connections', 'left', () => change(-1))
        const next = tool('Next connections', 'right', () => change(1))
        previous.disabled = connectionIndex === 0
        next.disabled = connectionIndex === pages - 1
        entries.push(previous, el('small', '', connectionIndex + 1 + ' / ' + pages), next)
      }
      entries.push(button(anchor.fn ? 'File view' : 'Full map', clear, { icon: 'parent' }))
    } else if (functions) {
      entries.push(...functionControls(functions))
    } else if (flat || state.scope) {
      entries.push(button('Overview', () => scope(null), { icon: 'parent' }))
      if (flat) entries.push(icon('right'), el('strong', '', 'All levels'))
      else for (const node of ancestors(map.nodes, state.scope)) {
        entries.push(icon('right'), node.id === state.scope ? el('strong', '', node.label) :
          button(node.label, () => scope(node.id)))
      }
    }
    const event = state.events.find(e => e.id === state.eventId)
    const trace = state.traces.find(t => t.id === state.traceId)
    if (!entries.length && event) {
      entries.push(icon('activity'), el('strong', '', event.label), el('span', 'spacer'),
        button('Inspect event', () => act('evidence', { tab: 'payload' }), { icon: 'braces' }))
    } else if (!entries.length && !map?.traceId && trace?.steps[state.step] && (state.replay || state.playing) && !state.activeNodeId) {
      entries.push(icon('activity'), el('strong', '', 'Step outside this map'), el('span', 'spacer'),
        button('Open run map', () => act('map', { id: 'run-' + trace.id }), { icon: 'map' }))
    } else if (!entries.length && map?.entry && (map.limited || map.skipped)) {
      const notes = [map.limited && 'Showing up to 40 files and 80 links', map.skipped && map.skipped + ' unreadable or unresolved']
      entries.push(icon('info'), el('span', '', notes.filter(Boolean).join(' · ')))
    }
    if (map.project && !functions && !path && !isolated && !event) {
      const stats = map.project
      const scan = state.projectScan
      if (!entries.length) entries.push(icon('folder'), el('strong', 'project-root', 'All files'), legend(stats.composition))
      const status = scan.phase === 'error' ? 'Refresh failed' : scan.phase === 'scanning' ?
        (scan.total ? 'Scanning ' + scan.processed + ' / ' + scan.total : 'Scanning…') :
        stats.imports.toLocaleString() + (stats.imports === 1 ? ' import' : ' imports')
      const coverage = button(status, () => projectInfo(stats), { icon: 'info', className: 'project-coverage' })
      coverage.setAttribute('aria-label', 'Project coverage')
      coverage.dataset.tooltip = scan.phase === 'error' ? scan.message : 'Project coverage · JS and TS imports'
      if (stats.skipped || stats.unresolved || stats.unparsed || scan.phase === 'error') coverage.classList.add('has-notes')
      entries.push(el('span', 'spacer'))
      if (stats.functionScan === 'scanning') entries.push(el('small', 'scanning', 'Indexing functions…'))
      if (stats.functionScan === 'error') entries.push(button('Retry functions', () => act('refresh-project'), { icon: 'reload' }))
      if (stats.functionScan === 'ready' && stats.functions) {
        const all = button(stats.functions.toLocaleString() + ' functions', () => {
          const id = map.id
          findNode(map, key => { if (id === activeId) select(key, true) }, null, true)
        }, { icon: 'function', className: 'function-finder' })
        all.dataset.tooltip = 'Find a function in the project'
        entries.push(all)
      }
      entries.push(coverage)
    }
    if (!path && !entries.length && !map.entry && !map.traceId && !map.project) {
      const kinds = [...new Set(visible.map(n => n.kind))]
      for (const kind of kinds) {
        if (kind === 'folder' || kind === 'module' || kind === 'file' || kind === 'function') continue
        const choice = button(stages[kind], () => {
          filter = filter === kind ? null : kind
          render(state)
        }, { className: 'map-kind ' + kind })
        choice.prepend(el('i', 'legend-dot'))
        choice.dataset.tooltip = 'Highlight ' + stages[kind] + ' nodes'
        choice.setAttribute('aria-pressed', String(filter === kind))
        entries.push(choice)
      }
      entries.push(el('span', 'spacer'), el('small', 'map-count', edges.length + (edges.length === 1 ? ' connection' : ' connections')))
    }
    if (map?.traceId && !entries.length && trace && trace.steps.length > 1) {
      if (context.querySelector<HTMLInputElement>('.map-scrub:active')?.dataset.trace === trace.id) return
      const slider = el('input', 'map-scrub')
      slider.dataset.trace = trace.id
      slider.type = 'range'
      slider.min = '1'
      slider.max = String(trace.steps.length)
      slider.value = String(state.step + 1)
      slider.setAttribute('aria-label', 'Go to step')
      const label = el('span', 'scrub-label')
      const updateLabel = () => {
        const step = trace.steps[slider.valueAsNumber - 1]
        label.textContent = slider.value + ' · ' + step.label
        slider.setAttribute('aria-valuetext', label.textContent)
      }
      slider.oninput = updateLabel
      updateLabel()
      slider.onchange = () => act('step', { index: slider.valueAsNumber - 1 })
      entries.push(icon('activity'), label, slider)
    }
    if (map && !path && !isolated && (state.focus.length || map.focus.length || state.activeNodeId)) {
      entries.push(button(state.focus.length ? 'Show all' : 'Focus path', () => act('focus', { clear: !!state.focus.length }),
        { icon: 'target', className: 'map-focus' }))
    }
    const restoreSlider = document.activeElement?.matches('.map-scrub')
    context.hidden = !entries.length
    context.replaceChildren(...entries)
    if (restoreSlider) context.querySelector<HTMLInputElement>('.map-scrub')?.focus({ preventScroll: true })
  }

  function drawDetails() {
    const node = inspecting ? byId(map, inspecting) : undefined
    const relation = state.relation
    const module = node && moduleFor(node)
    const scan = overview()?.project?.functionScan
    const key = JSON.stringify([map.id, map.nodes.length, node?.id, relation, state.source, path, isolated, scan, module?.functionCount, !!watching()])
    if (detailsKey === key) return
    detailsKey = key
    details.hidden = !node && !relation || !!path && !path.ids
    details.replaceChildren()
    if (details.hidden) return
    const source = node ? state.source ?? node.source : relation?.sites ? state.source : relation?.source ?? (relation && byId(map, relation.from).source)
    const heading = el('header', node?.kind ?? 'relation', icon(node?.kind ?? 'arrow'),
      node ? stageName(node) : relation?.sites ? 'Function call' : 'Connection', el('span', 'spacer'),
      tool('Close details', 'cross', () => { path = null; void act('clear-map-selection') }))
    const content = el('div', 'map-description')
    const step = node?.stepIndex !== undefined && node.stepIndex >= 0 ? state.traces.find(t => t.id === map.traceId)?.steps[node.stepIndex] : null
    if (node) {
      content.append(el('h3', '', watching() ? readableName(node) : node.label))
      if (step ? step.detail : node.detail) content.append(el('p', '', node.detail))
      if (node.fn) {
        if (node.fn.kind !== 'module') content.append(el('code', 'fn-signature', node.fn.signature))
        if (node.fn.inbound + node.fn.outbound === 0) content.append(el('p', 'fn-empty', 'No direct calls resolved. This function may be invoked at runtime.'))
      }
      if (node.kind === 'module' && !node.warning) {
        if (scan === 'scanning') content.append(el('p', 'fn-empty', 'Indexing functions…'))
        else if (scan === 'error') content.append(el('p', 'map-warning', 'Function analysis failed. Refresh the project to retry.'))
        else if (module?.functionCount === 0) content.append(el('p', 'fn-empty', 'No function bodies or resolved top-level calls in this file.'))
      }
      if (node.composition) content.append(legend(node.composition))
      if (node.warning) content.append(el('p', 'map-warning', node.warning))
      if (step) content.append(stepSummary(step))
    }
    else if (relation) content.append(el('h3', '', byId(map, relation.from).label + ' → ' + byId(map, relation.to).label), el('p', '', relation.reason))
    const controls = el('div', 'map-actions')
    if (source) {
      const code = button(citation(source), () => act('evidence', { tab: 'source' }), { icon: 'evidence', className: 'open-citation' })
      code.dataset.tooltip = 'Open source · ' + source.path
      controls.append(code)
    }
    if (step && (step.input !== undefined || step.output !== undefined)) {
      controls.append(button('Inspect payload', () => act('evidence', { tab: 'payload' }), { icon: 'braces' }))
    }
    if (step && (step.before !== undefined || step.after !== undefined)) {
      controls.append(button('View changes', () => act('evidence', { tab: 'state-changes' }), { icon: 'compare' }))
    }
    if (step && !controls.childElementCount) {
      controls.append(button('Inspect run', () => act('evidence', { tab: 'run' }), { icon: 'activity' }))
    }
    const watch = watching()
    if (watch && node) {
      const hit = watch.hits.find(hit => hit.id === node.id)
      if (hit) content.append(el('p', 'watch-summary', activityText(hit)))
      controls.append(button('Explore function', () => act('stop-watch'), { icon: 'function', className: 'button' }))
      details.append(heading, content, controls)
      details.scrollTop = 0
      return
    }
    const selected = relation ? [relation] : []
    const index = indexFor(map)
    const inbound = node ? index.incoming.get(node.id) ?? [] : selected
    const outbound = node ? index.outgoing.get(node.id) ?? [] : selected
    if (node && module?.functionCount) {
      const open = button('View functions', () => scope(node.id), { icon: 'function', className: 'button view-functions' })
      open.setAttribute('aria-label', 'View functions')
      open.append(el('span', '', String(module.functionCount)), icon('right'))
      controls.append(open)
    } else if (node && index.children.has(node.id)) controls.append(
      button(node.kind === 'folder' ? node.range ? 'Open group' : 'Open folder' : 'Open subsystem', () => scope(node.id), { icon: 'layers', className: 'button' }))
    if (node?.kind === 'module' && map.project) controls.append(
      button('Map from file', () => act('map-imports', { entry: node.detail }), { icon: 'map', className: 'button' }))
    if (node && node.kind !== 'folder' && outbound.some(e => e.to !== node.id) && !path) controls.append(
      button('Trace path', () => startPath(node), { icon: 'path', className: 'button' }))
    if (node && node.kind !== 'folder' && !path && !map.traceId && isolated !== node.id &&
        inbound.length + outbound.length && map.nodes.length > 3) {
      controls.append(button(node.fn ? 'Focus calls' : 'Isolate connections', () => {
        isolated = node.id
        connectionIndex = 0
        filter = null
        render(state)
      }, { icon: 'target', className: 'button' }))
    }
    const related = el('div', 'map-related')
    const openSite = async (edge: MapEdge, line: number) => {
      await act('edge', { from: edge.from, to: edge.to, line })
      await act('evidence', { tab: 'source' })
    }
    if (relation?.sites && relation.sites.length > 1) {
      related.append(el('h4', '', 'Call sites · ' + relation.sites.length))
      const counts = new Map<number, number>()
      for (const line of relation.sites) counts.set(line, (counts.get(line) ?? 0) + 1)
      paged(related, [...counts], ([line, count]) => {
        const site = button('Line ' + line + (count > 1 ? ' · ' + count + ' calls' : ''), () => openSite(relation, line),
          { icon: 'evidence', className: 'call-line' })
        site.setAttribute('aria-current', String(source?.start === line))
        return site
      })
    }
    if (relation?.members) {
      related.append(el('h4', '', 'Imports · ' + relation.members.length))
      paged(related, relation.members, index => {
        const link = map.edges[index]
        const origin = byId(map, link.from), target = byId(map, link.to)
        const jump = button('', () => select(origin.id, true, target.id), { icon: 'module' })
        jump.dataset.tooltip = origin.detail + ' → ' + target.detail
        jump.append(el('span', '', el('strong', '', origin.label + ' → ' + target.label),
          el('small', '', link.reason)), icon('right'))
        return jump
      })
    }
    for (const [label, links, key] of [['Incoming', inbound, 'from'], ['Outgoing', outbound, 'to']] as const) {
      if (!links.length) continue
      const group = node?.fn ? key === 'from' ? 'Called by' : 'Calls' : label
      related.append(el('h4', '', node ? group + ' · ' + links.length : key === 'from' ? 'From' : 'To'))
      paged(related, links, edge => {
        const other = byId(map, edge[key])
        const jump = button('', () => select(other.id, true), { className: other.kind })
        if (other.fn) {
          jump.append(icon('function'), el('span', '', el('strong', '', other.label), el('small', '', other.detail)), icon('right'))
          jump.dataset.tooltip = 'Go to ' + other.label + ' in ' + other.detail
          if (!node || !edge.sites || !edge.source) return jump
          const label = edge.sites.length === 1 ? 'L' + edge.sites[0] : edge.sites.length + ' calls'
          const show = button(label, () => {
            path = null
            return edge.sites!.length === 1 ? openSite(edge, edge.sites![0]) :
              act('edge', { from: edge.from, to: edge.to })
          }, { className: 'call-line' })
          show.dataset.tooltip = edge.sites.length === 1 ? 'Inspect call at ' + edge.source.path + ':' + edge.sites[0] : 'Show call sites'
          return el('div', 'call-row', jump, show)
        }
        const name = map.project && other.source ? other.source.path : other.label
        jump.append(icon(other.kind), el('span', '', el('strong', '', name), node ? el('small', '', edge.reason) : null), icon('right'))
        return jump
      })
    }
    details.append(heading, content, controls, related)
    details.scrollTop = 0
  }

  function drawTimeline() {
    if (watching()) return
    const opened = expanded ?? Boolean(state.traceId && body.clientHeight > 600 && map?.provenance !== 'static')
    const key = JSON.stringify([state.traceId, state.step, state.playing, state.eventId, state.events[0]?.id,
      state.traces.map(t => [t.id, t.status, t.steps.length]), opened])
    if (timelineKey === key) return
    timelineKey = key
    transport.hidden = !(state.traces.length || state.events.length)
    if (transport.hidden) return
    const toggle = () => { expanded = !opened; drawTimeline() }
    const bar = timeline(state, act, opened, toggle)
    transport.replaceChildren(bar)
    const scroll = { block: 'nearest', inline: 'nearest', container: 'nearest' } as const
    bar.querySelector('.timeline-step.active')?.scrollIntoView(scroll)
  }

  function render(next: MapState) {
    state = next
    const current = state.maps.find(m => m.id === state.mapId)
    if (activeId !== current?.id) {
      activeId = current?.id
      filter = path = locate = isolated = inspecting = null
      flat = false
      functions = null
      history.length = localPage = peerPage = 0
      callbacks = true
      detailsKey = null
    }
    const watch = watching()
    if (!watch && live.bar.isConnected) {
      live.reset()
      flow.reset()
      live.empty.hidden = true
      body.classList.remove('watching')
      timelineKey = ''
    }
    drawHeader(current)
    stage.hidden = !current
    if (!current) {
      const key = JSON.stringify(state.projectScan)
      if (!welcome || key !== welcomeKey) {
        welcomeKey = key
        welcome?.remove()
        welcome = startMap(act, state.projectScan)
        stage.after(welcome)
      }
      context.hidden = true
      drawTimeline()
      return
    }
    map = current
    welcome?.remove()
    welcome = null
    if (watch) {
      filter = path = isolated = functions = null
      flat = false
      history.length = localPage = peerPage = 0
      inspecting = state.nodeId
      if (!live.bar.isConnected) {
        body.classList.add('watching')
        context.hidden = transport.hidden = false
        context.replaceChildren(live.bar)
        transport.replaceChildren(live.legend)
      }
      flow.update(map, watch)
      const graph = liveGraph(map, watch, flow.active() ?? inspecting, state.relation)
      live.update(watch, !!graph.queries.length)
      stage.hidden = !graph.nodes.length
      displayed = graph
      if (!stage.hidden) {
        drawDetails()
        viewport.update({
          key: JSON.stringify(['watch', map.id, orientation, graph.nodes.map(node => node.id),
            graph.queries.length && graph.nodes.at(-1)?.detail,
            graph.edges.filter(edge => edge.database || edge.network).map(edge => [edge.from, edge.to])]),
          live: true, nodes: graph.nodes, visible: graph.nodes, edges: graph.edges, orientation, focus: [], filter: null,
          reachable: null, active: flow.active(), selected: inspecting, relation: state.relation, locate: false,
        })
      }
      live.illuminate(viewport.frame, graph, watch)
      locate = null
      return
    }
    if (state.playing || inspecting !== state.nodeId) {
      inspecting = state.nodeId && byId(map, state.nodeId)?.fn ? state.nodeId : null
      path = null
    }
    if (state.playing) filter = isolated = null
    const file = map.project && state.scope ? byId(map, state.scope) : null
    functions = null
    if (file?.kind !== 'module') {
      history.length = localPage = peerPage = 0
      callbacks = true
      if (isolated && byId(map, isolated)?.fn) isolated = null
    } else if (!path?.ids && !isolated) {
      functions = functionPage(map, file, localPage, inspecting, external, peerPage, callbacks)
      localPage = functions.page
      peerPage = functions.externalPage
    }
    const reachable = path && !path.ids ? new Set(pathsFrom(map.edges, path.start).keys()) : null
    const allLevels = flat || (!map.project && reachable && map.nodes.some(node => node.parent !== state.scope && reachable.has(node.id)))
    let visible = allLevels ? map.nodes : state.scope ? indexFor(map).children.get(state.scope) ?? [] :
      map.nodes.filter(node => !node.parent)
    let edges = map.edges
    let pages = 1
    let view: string | null | string[] = allLevels ? '*' : state.scope
    if (functions) {
      visible = functions.nodes
      edges = functions.edges
      view = [functions.file.id, ...visible.map(node => node.id)]
    } else if (path?.ids) {
      const trail = path.ids
      view = trail
      visible = trail.map(id => byId(map, id))
      const links = new Map(map.edges.map(edge => [edge.from + ':' + edge.to, edge]))
      edges = trail.slice(1).map((id, i) => links.get(trail[i] + ':' + id)!)
    } else if (isolated) {
      const adjacent = connectionPage(map.nodes, map.edges, isolated, connectionIndex, inspecting)
      connectionIndex = adjacent.page
      pages = adjacent.count
      view = '@' + isolated + ':' + connectionIndex
      visible = adjacent.nodes
      edges = adjacent.edges
    }
    if (map.entry) {
      visible = visible.map(node => ({ ...node, functionCount: moduleFor(node)?.functionCount }))
    }
    // A call chosen in Evidence or a side list may be on another page.
    // Show both endpoints, including when a file filter hides one.
    if (map.project && state.relation?.sites && !path?.ids) {
      const call = state.relation
      if (!edges.some(e => e.from === call.from && e.to === call.to)) {
        visible = [...new Set([call.from, call.to])].map(id => byId(map, id))
        edges = [call]
        view = ['call', call.from, call.to]
      }
    }
    const ids = new Set(visible.map(n => n.id))
    edges = edges.filter(edge => ids.has(edge.from) && ids.has(edge.to))
    displayed = { nodes: visible, edges }
    const focus = filter ? visible.filter(n => n.kind === filter).map(n => n.id) : state.focus.filter(id => ids.has(id))
    contextBar(visible, edges, pages)
    drawTimeline()
    drawDetails()
    viewport.update({
      key: JSON.stringify([map.id, orientation, view, visible.length, edges.length]),
      nodes: map.nodes, visible, edges, file: file?.kind === 'module' ? file.detail : undefined, orientation, focus, filter, path: path?.ids, reachable,
      active: state.activeNodeId, selected: inspecting, relation: state.relation, locate: locate === state.nodeId && !!locate,
    })
    locate = null
  }

  const onKey = (event: KeyboardEvent) => {
    if (!activeId || !(event.target instanceof Element) || panel.hidden || event.defaultPrevented || event.isComposing || event.altKey ||
        event.target.closest('input, textarea, [contenteditable]') || document.querySelector('dialog[open], .glass-menu:popover-open')) return
    if (!panel.contains(document.activeElement) && !panel.matches(':hover') && !panel.closest('.single, .detached')) return
    const key = event.key.toLowerCase()
    if ((event.metaKey || event.ctrlKey) && key !== 'f') return
    if (key === '/' || key === 'f' && (event.metaKey || event.ctrlKey)) find()
    else if (watching() && stage.hidden) return
    else if (key === 'f') viewport.fit()
    else if (key === '0') viewport.zoom(0)
    else if (key === '+' || key === '=') viewport.zoom(1.2)
    else if (key === '-') viewport.zoom(1 / 1.2)
    else if (key === '?') mapHelp()
    else if (key === 'escape') clear()
    else return
    event.preventDefault()
  }
  document.addEventListener('keydown', onKey, true)
  const size = new ResizeObserver(() => { if (state && body.clientHeight) drawTimeline() })
  size.observe(body)
  return { render, dispose() {
    clearTimeout(feedbackTimer)
    document.removeEventListener('keydown', onKey, true)
    size.disconnect()
    flow.reset()
    viewport.dispose()
  } }
}
