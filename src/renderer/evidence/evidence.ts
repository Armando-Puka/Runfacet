import type { Act, Bridge, Report, Reveal } from '../../shared/bridge.js'
import type { Investigation, Evidence } from '../../shared/workspace.js'
import type { Diagram, MapEdge, MapNode } from '../../shared/map-types.js'
import type { Item } from './evidence-browser.js'
import type { Preferences } from './evidence-run.js'
import { button, el, empty, icon, paged } from '../dom.js'
import { sourceChip } from '../chat/markdown.js'
import { comparisonDock } from './compare.js'
import { evidenceBrowser } from './evidence-browser.js'
import { requestView, requestSummary } from './evidence-requests.js'
import { runView } from './evidence-run.js'
import { sourceView, patchView } from './evidence-source.js'
import { readableName } from '../map/map-labels.js'

function relationships(state: Investigation, act: Act) {
  const map = state.maps.find(item => item.id === state.mapId)
  const active = state.relation
  const ids = active ? [active.from, active.to] : state.nodeId ? [state.nodeId] : []
  if (!map || !ids.length) return null
  const edges = map.edges.filter(edge => ids.includes(edge.from) || ids.includes(edge.to))
  if (!edges.length) return null
  const connected = new Set(edges.flatMap(edge => [edge.from, edge.to]))
  const labels = new Map(map.nodes.filter(node => connected.has(node.id)).map(node => [node.id, readableName(node)]))
  const section = el('details', 'evidence-relationships', el('summary', '', edges[0].sites ? 'Function calls' : 'Relationships'))
  const selected = (edge: MapEdge) => active?.from === edge.from && active?.to === edge.to
  if (active) edges.sort((a, b) => Number(selected(b)) - Number(selected(a)))
  paged(section, edges, edge => el('div', 'relationship-item',
    button(labels.get(edge.from) + ' → ' + labels.get(edge.to), () => act('edge', { from: edge.from, to: edge.to }),
      { className: selected(edge) ? 'active' : '' }),
    el('p', 'muted', edge.reason)))
  section.open = !!active
  return section
}

function fileItem(path: string, open: () => void, selected?: boolean): Item {
  return { name: path.split('/').at(-1) ?? path, detail: path.split('/').slice(0, -1).join('/') || 'Project root',
    keywords: path, selected, open }
}

function intro(state: Investigation, choose: () => void, act: Act, reveal: Reveal) {
  const project = state.maps.find(map => map.project)?.project
  const routes: [string, string, string, () => void][] = [
    ['open', 'Open file', project ? project.modules + ' indexed files · ' + (project.functions ?? 0) + ' functions' : 'Browse this checkout', choose],
    ['network', 'Inspect requests', state.watch?.requests.length ? state.watch.requests.length + ' in the latest interaction' :
      'Follow browser, server and database activity', () => act('evidence', { tab: 'requests' })],
    ['activity', 'Explore recordings', state.traces.length || state.events.length ?
      state.traces.length + ' runs · ' + state.events.length + ' events' : 'Review steps, payloads and state changes',
      () => act('evidence', { tab: 'run' })],
    ['map', 'Open System map', 'Select a function or connection to see its source', () => reveal('map')],
  ]
  return el('article', 'ev-home', el('h3', 'ev-heading', 'Explore evidence'),
    routes.map(([glyph, title, note, action]) => {
      const control = button('', action, { className: 'ev-route' })
      control.append(el('span', 'request-icon', icon(glyph)), el('span', 'ev-caption', el('strong', '', title),
        el('small', '', note)), icon('right'))
      return control
    }))
}

export function evidenceDock(body: HTMLElement, api: Bridge, act: Act, reveal: Reveal, report: Report) {
  body.classList.add('wrapped')
  const browser = evidenceBrowser()
  const requestFilter = { group: 'all' }
  const preferences: Preferences = { scope: 'step', kind: 'All', text: '' }
  let model: Investigation, selectedPath: string, selection: string, indexedProject: Diagram | undefined
  let sourceItems: (Item & { node: MapNode })[] | undefined
  let sequence = 0
  const tab = (id: Evidence) => act('evidence', { tab: id })
  const openLink = (path: string) => api.openLink(path.split('/').map(encodeURIComponent).join('/')).catch(report)
  const choose = async () => {
    try {
      const [path] = await api.chooseSource(false)
      if (path) await openLink(path)
    } catch (error) { report(error) }
  }
  body.parentElement?.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      const field = body.querySelector<HTMLInputElement>('.ev-find:not([hidden]) input')
      if (field) field.select()
      else if (body.querySelector('.ev-code-head [aria-label="Find in file"]')) body.querySelector<HTMLElement>('[aria-label="Find in file"]')?.click()
      else {
        const toggle = body.querySelector<HTMLElement>('.ev-toggle')
        if (toggle?.getClientRects().length && toggle.getAttribute('aria-expanded') === 'false') toggle.click()
        else body.querySelector<HTMLElement>('.ev-search input')?.focus()
      }
    }
  })
  function render(state: Investigation, browsing = false) {
    const current = ++sequence
    const id = state.evidence
    const key = JSON.stringify([id, state.traceId, state.step, state.nodeId, state.source, state.eventId, state.watch?.selectedRequest])
    const scroll = key === selection ? body.querySelector('.evidence-scroll')?.scrollTop ?? 0 : 0
    const focus = body.contains(document.activeElement) && document.activeElement?.getAttribute('aria-label')
    const caret = document.activeElement instanceof HTMLInputElement ? document.activeElement.selectionStart : null
    selection = key
    model = state
    preferences.browse = browsing
    if (state.traceId !== preferences.traceId) {
      Object.assign(preferences, { traceId: state.traceId, kind: 'All', text: '', scope: 'step' })
    }
    const viewport = el('div', 'evidence-scroll')
    const frame = el('div', 'ev-frame', viewport)
    const browse = (...args: Parameters<typeof browser.show>) => frame.prepend(browser.show(...args))
    const git = state.repo.kind === 'pull' ? 'PR changes' : state.repo.kind === 'experiment' ? 'Experiment changes' : 'Git diff'
    const tabs: [Evidence, string, string][] = [['source', 'Code', 'evidence'], ['requests', 'Requests', 'network'], ['run', 'Run', 'activity'],
      ['payload', 'Payload', 'braces'], ['state-changes', 'Changes', 'layers'], ['compare', 'Compare', 'compare'], ['changes', git, 'branch']]
    const nav = el('nav', 'ev-tabs', tabs.map(([value, label, glyph]) => {
      const control = button('', () => { if (value !== id) tab(value) })
      control.append(icon(glyph), el('span', 'ev-tab-label', label))
      control.setAttribute('aria-pressed', String(value === id))
      control.setAttribute('aria-label', label)
      control.dataset.tooltip = label
      if (value === 'requests' && state.watch?.requests.length) control.append(el('span', 'ev-total', String(state.watch.requests.length)))
      return control
    }), el('span', 'spacer'), button('Import trace', () => act('import'), { icon: 'import', only: true }))
    nav.setAttribute('aria-label', 'Evidence views')
    body.replaceChildren(nav, frame)
    const put = (content: HTMLElement) => {
      if (current !== sequence) return
      viewport.replaceChildren(content)
      viewport.scrollTop = scroll
      if (!focus || document.activeElement !== document.body) return
      const target = body.querySelector<HTMLElement>('[aria-label="' + CSS.escape(focus) + '"]')
      if (target && target.getClientRects().length && !target.matches(':disabled')) {
        target.focus({ preventScroll: true })
        if (caret != null && target instanceof HTMLInputElement && target.type === 'search') target.setSelectionRange(caret, caret)
      }
    }
    const fail = (error: Error) => put(el('div', 'ev-article', el('p', 'error-block', error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')),
      button('Try again', () => render(model), { icon: 'reload', className: 'button' })))
    const project = state.maps.find(item => item.project)
    const map = state.maps.find(item => item.id === state.mapId)
    if (id === 'requests') {
      const watch = state.watch
      const requests = watch?.requests ?? []
      if (!watch || !requests.length || !map) {
        put(empty('network', watch?.status === 'live' ? 'Waiting for a request' : 'Follow a request',
          watch?.paused ? 'Resume watching and interact with App preview.' :
            'Start a local backend in App preview, then interact with the app to see the latest request flow here.',
          watch?.paused ? button('Resume', () => act('pause-watch'), { icon: 'play', className: 'button' }) :
            button('Open App preview', () => reveal('preview'), { icon: 'preview', className: 'button' })))
        return
      }
      const index = watch.selectedRequest ?? requests.length - 1
      browse('Requests', requests.map((request, i) => ({ name: request.path, detail: requestSummary(request),
        keywords: request.steps.filter(step => step.kind === 'query').map(step => step.operation).join(' '),
        tag: request.method, glyph: 'network', selected: i === index, open: () => act('evidence', { tab: 'requests', index: i }) })),
      'Find a request')
      put(requestView(map, watch, requests[index], requestFilter, id => act('node', { id }), () => act('pause-watch')))
    } else if (id === 'source') {
      const node = map?.nodes.find(item => item.id === state.nodeId)
      const path = state.source?.path
      if (project !== indexedProject) {
        indexedProject = project
        sourceItems = project?.nodes.filter(n => n.source && (n.kind === 'module' || n.fn && n.fn.kind !== 'module'))
          .map(n => {
            const src = n.source!
            const open = () => act('node', { id: n.id, project: true })
            const item = n.fn ? { name: readableName(n), detail: src.path + ':' + src.start, glyph: 'function',
              keywords: n.label, open } : fileItem(src.path, open)
            return { ...item, node: n }
          })
      }
      if (sourceItems?.length) {
        for (const item of sourceItems) {
          item.selected = item.node === node || (!node?.fn && !item.node.fn && path === item.node.source?.path)
        }
        browse('Project source', sourceItems, 'Find file or function',
          button('Open file', choose, { icon: 'open', only: true }))
      }
      if (state.directory) {
        const folder = state.directory
        put(el('div', 'ev-article', el('h3', 'ev-heading', folder.path), el('div', 'source-directory',
          folder.entries.map(entry => sourceChip(entry, () => openLink(entry.path)))),
        folder.entries.length ? null : el('p', 'muted', 'This folder has no viewable entries.')))
        return
      }
      const connections = relationships(state, act)
      const title = node ? readableName(node) : path?.split('/').at(-1)
      const head = el('div', 'ev-row', el('h3', 'ev-heading', title), el('span', 'spacer'),
        state.watch?.requests.length ? button('Back to requests', () => tab('requests'), { icon: 'network', only: true }) : null,
        node || state.relation ? button('Show on map', () => reveal('map'), { icon: 'map', only: true }) : null,
        button('Open another file', choose, { icon: 'open', only: true }))
      const show = (code: HTMLElement) => put(el('article', 'ev-article', head,
        node?.detail && node.detail !== path ? el('p', 'muted', node.detail) : null, code, connections))
      if (!path) {
        if (node || connections) show(el('p', 'muted', node?.kind === 'folder' ?
          'Choose a file from Project source or open the group on the map.' : 'No source lines were supplied for this selection.'))
        else put(intro(state, choose, act, reveal))
        return
      }
      viewport.append(el('p', 'muted pad', 'Reading source…'))
      api.source(state.source!).then(source => {
        if (current === sequence) show(sourceView(source, { report, project, body, functions: path => act('functions', { path }) }))
      }).catch(fail)
    } else if (id === 'changes') {
      viewport.append(el('p', 'muted pad', 'Reading Git changes…'))
      api.changes().then(async result => {
        if (!('paths' in result)) throw new Error('No path list returned.')
        const { paths } = result
        if (sequence !== current) return
        if (!paths.length) return put(empty('branch', 'No changed files', state.repo.kind === 'remote' ?
          'This workspace is a snapshot of the remote default branch.' : 'There are no changes to display for this checkout.',
          button('Refresh changes', () => render(model), { icon: 'reload', className: 'button' })))
        if (!paths.includes(selectedPath)) selectedPath = state.source && paths.includes(state.source.path) ? state.source.path : paths[0]
        const path = selectedPath
        browse('Changed files', paths.map(value => fileItem(value, () => {
          selectedPath = value
          render(model)
        }, path === value)), 'Find changed file')
        const change = await api.changes(path)
        if (sequence !== current) return
        if (!('patch' in change)) throw new Error('No patch returned.')
        const source = change.reference ? await api.source(change.reference) : null
        if (sequence !== current) return
        const open = (line: number) => act('open-source', { reference: { path, start: line, end: line } })
        put(el('article', 'ev-article', el('div', 'ev-row',
          el('strong', '', state.repo.base && state.repo.revision ? state.repo.base.slice(0, 7) + ' → ' + state.repo.revision.slice(0, 7) : 'Working tree'),
          el('span', 'spacer'), button('Refresh changes', () => render(model), { icon: 'reload', only: true }),
          button('Open source', () => open(1), { icon: 'evidence', className: 'button', disabled: change.patch.includes('\n+++ /dev/null') })),
        source ? el('div', 'ev-stack', el('p', 'muted', 'Untracked file · No committed version to compare'),
          sourceView(source, { report, project, body, functions: path => act('functions', { path }) })) :
          patchView(path, change.patch, open, report)))
      }).catch(fail)
    } else if (id === 'compare') put(comparisonDock(state, act, report))
    else put(runView(state, { act, reveal, report, browse, preferences, redraw: show => render(model, show) }))
  }
  return { render }
}
