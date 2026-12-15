import type { Investigation, Panel, View } from '../shared/workspace.js'
import type { Act, Action, ActionArgs, Appearance, Reveal } from '../shared/bridge.js'
import { picker } from './menu.js'
import { button, el, empty, icon, titleBar } from './dom.js'
import { installTooltips } from './tooltips.js'
import { launcher } from './launcher.js'
import { linkDestination } from '../shared/references.js'
import { dockLayout, workspacePanels } from '../shared/dock-layout.js'
import { mapDock } from './map/map.js'
import { chatNavigation } from './chat/chat-controls.js'
import { chatDock } from './chat/chat.js'
import { evidenceDock } from './evidence/evidence.js'
import { previewDock } from './preview/preview.js'

installTooltips()
const api = window.runfacet
const root = document.querySelector<HTMLElement>('#app')!
const notice = document.querySelector<HTMLElement>('#notice')!
let noticeTimer: ReturnType<typeof setTimeout>
let appearance: Appearance

function report(error: unknown) {
  notice.textContent = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '')
  notice.classList.add('visible')
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => notice.classList.remove('visible'), 7000)
}

async function act(...[name, data]: ActionArgs) {
  // The tuple pairs each action name with its payload before IPC serialization.
  try { return await api.action({ name, ...data } as Action) }
  catch (error) { report(error) }
}

function wordmark() {
  return el('div', 'brand', el('span', 'brand-icon', icon('logo')), el('b', '', 'Runfacet'))
}

function renderAppearance(value: Appearance) {
  appearance = value
  document.documentElement.dataset.appearance = value.resolved
}

function appearanceControl() {
  const options: [Appearance['preference'], string, string][] = [['dark', 'Dark', 'dark'], ['light', 'Light', 'light'], ['system', 'System', 'system']]
  const control = picker('Appearance', options, appearance.preference, async value => {
    try { await api.setAppearance(value) }
    catch (error) { control.setChoice(appearance.preference); report(error) }
  }, 'appearance')
  control.dataset.tooltip = 'Runfacet appearance'
  api.onAppearance(value => {
    renderAppearance(value)
    control.setChoice(value.preference)
  })
  return control
}

interface Renderer {
  render(state: Investigation): void
  layout?(): void
  focus?(): void
  syncDraft?(state: Investigation): void
}
interface Dock {
  key?: string
  element: HTMLElement
  maximize: HTMLButtonElement
  renderer: Renderer
}
interface PanelConfig {
  label: string
  create(body: HTMLElement, act: Act, reveal: Reveal): Renderer
  key(state: Investigation): unknown[]
}
const config: Record<Panel, PanelConfig> = {
  map: { label: 'System map', create: mapDock,
    key: state => [state.preview, state.backend?.status, state.watch?.status, state.watch?.revision, state.watch?.paused, state.watch?.mapId, state.mapId, state.projectScan, state.source, state.maps[0]?.project?.functionScan, state.maps[0]?.id, state.maps.length, state.maps.find(map => map.id === state.mapId)?.nodes.length, state.focus, state.scope, state.nodeId, state.relation, state.eventId, state.capture, state.following, state.activeNodeId, state.events[0]?.id, state.traceId, state.step, state.playing, state.replay, state.traces.map(trace => [trace.id, trace.status, trace.steps.length])] },
  chat: { label: 'Investigation', create: (body, act, reveal) => chatDock(body, act, {
      open: href => api.openLink(href).then(() => {
        if (linkDestination(href)?.type === 'source') reveal('evidence')
      }).catch(report),
      copy: value => api.copyText(value),
      files: query => api.findSources(query),
      report,
      choose: folder => api.chooseSource(folder).catch(report),
      drop: files => api.droppedSources(files).catch(report),
    }),
    key: state => [state.chatId, state.chatVersions, state.settings, state.models, state.queue, state.archived, state.runningChat, state.chatWarning, state.catalogError, state.source, state.messages, state.status, state.codex, state.mapId, state.nodeId, state.traceId, state.step, state.eventId, state.comparison, state.evidence] },
  evidence: { label: 'Evidence', create: (body, act, reveal) => evidenceDock(body, api, act, reveal, report),
    key: state => [state.evidence, state.watch?.status, state.watch?.requests.length, state.watch?.paused,
      state.evidence === 'requests' && [state.watch?.label, state.watch?.requests, state.watch?.selectedRequest, state.watch?.overflow],
      ['run', 'payload', 'state-changes'].includes(state.evidence) && [state.events[0]?.id, state.events.length], state.maps[0]?.id, state.maps[0]?.project?.functionScan, state.source, state.directory, state.mapId, state.nodeId, state.relation, state.traceId, state.step, state.eventId,
      state.traces.map(trace => [trace.id, trace.status, trace.steps.length]), state.comparison, state.playing, state.replay] },
  preview: { label: 'App preview', create: (body, act) => previewDock(body, api, act, report),
    key: state => [state.preview, state.previewNav, state.previewSize, state.backend, state.watch?.status, state.watch?.paused, state.watch?.requests.length, state.projectScan.phase, state.maps[0]?.project?.functionScan, state.capture, state.following, state.playing, state.eventId, state.events[0]?.id, state.events.length,
      state.traces.map(trace => [trace.id, trace.status, trace.steps.length]), state.traceId, state.step, state.replay] },
}

const views: View[] = ['chat', 'map', 'evidence', 'preview', 'all']
const shortcuts = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'
document.documentElement.classList.toggle('mac', shortcuts === '⌘')

function splitter(grid: HTMLElement, axis: 'x' | 'y') {
  const horizontal = axis === 'x'
  const element = el('div', 'splitter split-' + axis)
  element.setAttribute('role', 'separator')
  element.setAttribute('aria-label', horizontal ? 'Resize dock columns' : 'Resize dock rows')
  element.setAttribute('aria-orientation', horizontal ? 'vertical' : 'horizontal')
  element.tabIndex = 0
  const property = horizontal ? '--columns' : '--rows'
  function resize(ratio: number) {
    const extent = horizontal ? grid.clientWidth : grid.clientHeight
    const minimum = Math.min(.5, (horizontal ? 318 : 245) / extent)
    const value = Math.min(1 - minimum, Math.max(minimum, ratio)) * 100
    grid.style.setProperty(property, value + '%')
    element.setAttribute('aria-valuenow', String(Math.round(value)))
  }
  element.onpointerdown = event => element.setPointerCapture(event.pointerId)
  element.onpointermove = event => {
    if (!element.hasPointerCapture(event.pointerId)) return
    const box = grid.getBoundingClientRect()
    resize(horizontal ? (event.clientX - box.left) / box.width : (event.clientY - box.top) / box.height)
  }
  element.ondblclick = () => grid.style.removeProperty(property)
  element.onkeydown = event => {
    const change = { ArrowLeft: -.035, ArrowUp: -.035, ArrowRight: .035, ArrowDown: .035 }[event.key]
    if (!change) return
    event.preventDefault()
    resize(parseFloat(getComputedStyle(grid).getPropertyValue(property)) / 100 + change)
  }
  return element
}

function workspace(initial: Investigation, solo: Panel | null) {
  const { repo } = initial
  const docks = new Map<Panel, Dock>()
  let state = initial
  let view: View = solo || 'chat'
  let side: Panel | null = null
  let visible: Panel[] = []
  let expandedFrom: { view: View; side: Panel | null } | null
  const compact = matchMedia('(max-width: 980px)')
  const narrow = matchMedia('(max-width: 719px)')
  let collapsed = compact.matches
  const grid = el('div', 'workbench')
  const separators = [splitter(grid, 'x'), splitter(grid, 'x'), splitter(grid, 'y')]
  const allDetached = empty('dock', 'Panels are open in separate windows', 'Choose a panel in the sidebar to bring it forward.')
  const showLauncher = () => api.showLauncher().catch(report)
  const history = el('div', 'map-history')
  const provider = el('div', 'provider-status')
  provider.setAttribute('role', 'status')
  const nav = views.map((id, index) => {
    const label = id === 'all' ? 'All panels' : config[id].label
    const control = button(label, () => navigate(id), { icon: id, className: 'nav-item' })
    control.dataset.tooltip = label
    control.dataset.shortcut = shortcuts + (index + 1)
    return control
  })
  function toggle() {
    collapsed = !collapsed
    layout()
    const target = collapsed ? showSide : sidebar.querySelector('button')
    target?.focus({ preventScroll: true })
  }
  const chats = chatNavigation(api, act, navigate, report)
  const sidebar = el('aside', 'sidebar',
    el('div', 'sidebar-top', button('Hide sidebar', toggle, { icon: 'sidebar', only: true })),
    el('div', 'sidebar-scroll', wordmark(), chats.start, chats.find,
      el('h2', '', 'Workspace'), el('nav', '', nav), chats.list, el('h2', '', 'Recent maps'), history),
    el('div', 'sidebar-bottom', provider, solo ? null : appearanceControl()))
  const showSide = button('Show sidebar', toggle, { icon: 'sidebar', only: true })
  showSide.dataset.shortcut = shortcuts + 'B'
  const sideTarget = () => {
    if (state.watch && state.watch.status !== 'error') {
      if (visible[0] === 'map') return 'preview'
      if (visible[0] === 'preview') return 'map'
    }
    return ['chat', 'evidence'].includes(visible[0]) ? 'map' : 'evidence'
  }
  const inspector = button('Show side panel', () => {
    if (visible.length > 1) side = null
    else {
      const target = sideTarget()
      if (state.detached.includes(target)) return reveal(target)
      view = visible[0]
      side = target
    }
    expandedFrom = null
    layout()
  }, { icon: 'inspector', only: true })
  const repoButton = button('', showLauncher, { icon: 'folder', className: 'repo' })
  repoButton.append(el('strong', '', repo.title), icon('down'))
  repoButton.dataset.tooltip = 'Open workspace'
  repoButton.dataset.shortcut = shortcuts + 'O'
  repoButton.setAttribute('aria-label', 'Open workspace')
  const kind = { pull: 'GitHub pull request', remote: 'Remote snapshot', experiment: 'Isolated experiment', local: 'Local working tree' }[repo.kind]
  const branch = button('', () => {
    reveal('evidence')
    void act('evidence', { tab: 'changes' })
  }, { icon: 'branch', className: 'branch' })
  branch.append(el('span', '', repo.branch || repo.revision?.slice(0, 8) || kind), icon('down'))
  branch.dataset.tooltip = 'View Git changes'
  const detachChat = button('Detach investigation', () => act('dock', { panel: 'chat' }), { icon: 'detach', only: true })
  const watchIndicator = button('Live functions', () => navigate('map'), { icon: 'activity', className: 'watch-indicator' })
  watchIndicator.setAttribute('aria-label', 'Return to live functions')
  const recording = button('Recording', () => navigate('preview'), { icon: 'record', className: 'recording' })
  const top = el('header', 'topbar', solo ? null : showSide, repoButton, chats.bar, branch,
    repo.kind !== 'local' ? el('span', 'kind', kind) : null, el('span', 'spacer'),
    chats.tools, solo ? appearanceControl() : [watchIndicator, recording, detachChat, inspector])
  root.className = solo ? 'workspace detached' : 'workspace'
  const stage = el('div', 'stage', top, grid)
  const scrim = el('div', 'scrim')
  scrim.onclick = toggle
  root.append(...(solo ? [] : [scrim, sidebar]), stage)

  function navigate(id: View) {
    if (id !== 'all' && ((solo && solo !== id) || state.detached.includes(id))) {
      if (compact.matches && !collapsed && !solo) toggle()
      return void act('focus-dock', { panel: id })
    }
    view = id
    expandedFrom = null
    side = !solo && state.watch && state.watch.status !== 'error' && !narrow.matches &&
      !state.detached.includes('map') && !state.detached.includes('preview') &&
      (id === 'preview' || id === 'map') ? (id === 'map' ? 'preview' : 'map') : null
    if (compact.matches) collapsed = true
    layout()
    if (id === 'chat') docks.get('chat')?.renderer.focus?.()
    else if (id !== 'all') docks.get(id)?.element.focus({ preventScroll: true })
  }

  function reveal(id: Panel) {
    if (visible.includes(id)) return
    if (solo || state.detached.includes(id) || narrow.matches || id === 'chat' || id === 'map') return navigate(id)
    view = visible[0]
    side = id
    expandedFrom = null
    layout()
  }

  function expand(id: Panel) {
    if (expandedFrom) {
      view = expandedFrom.view
      side = expandedFrom.side
      expandedFrom = null
    } else {
      expandedFrom = { view, side }
      view = id
      side = null
    }
    layout()
  }

  function createPanel(id: Panel) {
    const meta = config[id]
    const body = el('div', 'panel-body ' + id + '-body')
    const maximize = button('Expand ' + meta.label, () => expand(id), { icon: 'expand', only: true })
    const detach = button(solo ? 'Dock panel' : 'Detach ' + meta.label, () => act('dock', { panel: id }),
      { icon: solo ? 'dock' : 'detach', only: true })
    const element = el('section', 'panel ' + id, titleBar(meta.label, id, [maximize, detach]), body)
    element.tabIndex = -1
    element.style.gridArea = id
    element.setAttribute('aria-label', meta.label)
    const fromPanel: Act = (...args) => {
      const [name] = args
      if (name === 'functions' || name === 'map' && id === 'chat') navigate('map')
      const inspect = ['event', 'trace', 'evidence'].includes(name) || (name === 'step' && id !== 'map' && !(id === 'preview' && state.replay))
      if (inspect && id !== 'evidence') {
        if ((id === 'map' || id === 'preview') && side === id && !visible.includes('evidence')) navigate(id)
        reveal('evidence')
      }
      return act(...args)
    }
    const panel = { element, maximize, renderer: meta.create(body, fromPanel, reveal) }
    docks.set(id, panel)
    grid.append(element)
    return panel
  }

  function renderPanels() {
    grid.classList.toggle('backend-pair', visible[0] === 'map' && visible[1] === 'preview' && state.backend?.status === 'running')
    watchIndicator.hidden = visible.includes('map') || !state.watch || state.watch.status === 'error'
    for (const id of visible) {
      const panel = docks.get(id)!
      const key = JSON.stringify(config[id].key(state))
      if (key !== panel.key) {
        panel.key = key
        panel.renderer.render(state)
      }
    }
  }

  function layout() {
    visible = solo ? [solo] : workspacePanels(view, side, state.detached, narrow.matches)
    const all = view === 'all' && !narrow.matches
    const split = !all && visible.length === 2
    const showSidebar = !solo && !collapsed
    sidebar.hidden = !showSidebar
    showSide.hidden = showSidebar
    root.classList.toggle('collapsed', !showSidebar)
    stage.inert = compact.matches && showSidebar
    root.classList.toggle('drawer', stage.inert)
    chats.bar.hidden = chats.tools.hidden = !visible.includes('chat')
    inspector.hidden = all || narrow.matches || !visible.length
    inspector.setAttribute('aria-pressed', String(split))
    inspector.dataset.tooltip = split ? 'Hide side panel' : 'Show ' + config[sideTarget()].label.toLowerCase()
    inspector.setAttribute('aria-label', inspector.dataset.tooltip)
    detachChat.hidden = !!expandedFrom || visible.length !== 1 || visible[0] !== 'chat'
    nav.forEach((item, index) => {
      const id = views[index]
      item.hidden = id === 'all' && narrow.matches
      item.setAttribute('aria-pressed', String(id === (all ? 'all' : visible[0])))
      item.classList.toggle('outside', id !== 'all' && state.detached.includes(id))
    })
    const plan = split ? { areas: '"' + visible.join(' . ') + '"', columns: [1], splitRows: false } : dockLayout(visible)
    grid.classList.toggle('single-row', !plan.splitRows)
    grid.classList.toggle('single', visible.length === 1 && !solo && !expandedFrom)
    grid.classList.toggle('paired', split)
    grid.style.gridTemplateAreas = plan.areas || '". . ."'
    for (const separator of separators) separator.remove()
    plan.columns.forEach((row, index) => {
      separators[index].style.gridRow = String(row)
      grid.append(separators[index])
    })
    if (plan.splitRows) grid.append(separators[2])
    if (visible.length) allDetached.remove()
    else grid.append(allDetached)
    for (const id of visible) if (!docks.has(id)) createPanel(id)
    for (const [id, panel] of docks) {
      panel.element.hidden = !visible.includes(id)
      panel.maximize.hidden = !!solo || (visible.length === 1 && !expandedFrom)
      panel.maximize.dataset.tooltip = expandedFrom ? 'Restore layout' : 'Expand ' + config[id].label
      panel.maximize.setAttribute('aria-label', panel.maximize.dataset.tooltip)
      panel.maximize.replaceChildren(icon(expandedFrom ? 'restore' : 'expand'))
      panel.renderer.layout?.()
    }
    renderPanels()
  }

  let historyKey: string
  function update(next: Investigation) {
    const previous = state
    if (next.cachedProject) {
      const overview = previous.maps.find(map => map.id === next.cachedProject)
      if (!overview) {
        void api.view().then(({ state }) => state && update(state)).catch(report)
        return
      }
      next = { ...next, maps: [overview, ...next.maps] }
    }
    state = next
    let changed = previous.detached.join() !== state.detached.join()
    const startingWatch = !previous.watch || previous.watch.status === 'error'
    const resumingWatch = previous.watch?.paused && !state.watch?.paused && !visible.includes('preview') &&
      !(visible.includes('evidence') && state.evidence === 'requests')
    if (!solo && (startingWatch || resumingWatch) && state.watch && state.watch.status !== 'error') {
      if (state.detached.includes('map')) void act('focus-dock', { panel: 'map' })
      else {
        view = 'map'
        side = state.detached.includes('preview') ? null : 'preview'
        expandedFrom = null
        changed = true
      }
    }
    if (previous.detached.includes('chat') && !state.detached.includes('chat')) {
      docks.get('chat')?.renderer.syncDraft?.(state)
    }
    if (previous.codex !== next.codex || !provider.childNodes.length) {
      const statuses = { checking: 'Checking Codex…', ready: 'Codex ready', 'sign-in': 'Run codex login', unavailable: 'Codex unavailable' }
      provider.replaceChildren(el('span', 'status-dot ' + state.codex), statuses[state.codex])
      if (['sign-in', 'unavailable'].includes(state.codex)) provider.append(button('Check again', () => act('codex-status'), { icon: 'reload', only: true }))
    }
    chats.render(state)
    watchIndicator.dataset.tooltip = state.watch?.paused ? 'Return to paused function map' : 'Return to live function map'
    watchIndicator.classList.toggle('paused', !!state.watch?.paused)
    recording.hidden = !state.capture
    const key = JSON.stringify([state.mapId, state.projectScan.phase, state.maps.map(map => map.id)])
    if (key !== historyKey) {
      historyKey = key
      const ordered = [...state.maps.filter(map => map.project), ...state.maps.filter(map => !map.project).reverse()]
      history.replaceChildren(...ordered.map(map => {
        const item = button('', () => {
          navigate('map')
          if (map.project) void act('project-map')
          else if (map.id !== state.mapId) void act('map', { id: map.id })
        })
        item.append(icon(map.project ? 'layers' : 'map'), el('span', '', map.title))
        item.dataset.tooltip = map.entry ?? map.title
        item.setAttribute('aria-current', String(map.id === state.mapId))
        return item
      }))
      if (!state.maps.some(map => map.project)) {
        const scanning = state.projectScan.phase === 'scanning'
        const status = button(scanning ? 'Mapping project…' : 'Project overview', () => {
          navigate('map')
          if (state.mapId) void act('project-map')
        }, { icon: scanning ? 'reload' : 'layers', className: scanning ? 'scanning' : '' })
        status.dataset.tooltip = scanning ? 'View indexing progress' : 'Open project overview'
        history.prepend(status)
      }
    }
    if (!solo && view === 'chat' && !narrow.matches && !side && !expandedFrom) {
      const last = state.messages.at(-1)
      const published = last?.role === 'assistant' && state.mapId && last.mapIds?.includes(state.mapId)
      if (published && previous.mapId !== state.mapId) side = 'map'
      else if (previous.status !== 'idle' && state.source && !previous.source) side = 'evidence'
      if (side) changed = true
    }
    if (changed || !visible.length) layout()
    else renderPanels()
  }

  document.addEventListener('focus-chat', () => navigate('chat'))
  document.addEventListener('ask-event', event => {
    navigate('chat')
    void act('ask', { aboutEvent: true, text: 'Which code might handle this browser ' +
      event.detail.kind + ' event? Map the source-backed path and explain what remains unobserved.' })
  })
  if (!solo) {
    api.onReveal(navigate)
    compact.onchange = () => { collapsed = compact.matches; layout() }
    narrow.onchange = layout
    document.addEventListener('keydown', event => {
      if (document.querySelector('dialog[open], .glass-menu:popover-open')) return
      if (event.key === 'Escape' && compact.matches && !collapsed) toggle()
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() === 'b') toggle()
      else if (views[Number(event.key) - 1]) navigate(views[Number(event.key) - 1])
      else return
      event.preventDefault()
    })
  }
  api.onState(update)
  update(initial)
}

if (api) {
  api.view().then(({ panel, state, experiments, recent, warning, appearance: saved }) => {
    renderAppearance(saved)
    if (state) workspace(state, panel)
    else launcher(root, api, { experiments, recent, warning }, wordmark(), appearanceControl(), report)
  }).catch(report)
} else {
  root.append(empty('logo', 'Open Runfacet in Electron'))
}
