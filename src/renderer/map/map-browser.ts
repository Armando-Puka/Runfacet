import type { Act } from '../../shared/bridge.js'
import type { Diagram, MapEdge, MapNode, ProjectStats, ScanStatus, Source } from '../../shared/map-types.js'
import { el, button, icon, svg } from '../dom.js'
import { readableName } from './map-labels.js'
import { stageName, citation } from './map-canvas.js'

const provenance = {
  inferred: 'Source inferred', observed: 'Reported run', hypothetical: 'Hypothetical', static: 'Static imports',
}

export function mapOrigin(map: Diagram) {
  return provenance[map.provenance ?? 'inferred']
}

// Export the current scope only. Do not include source code or runtime values.
export function mapText(map: Diagram, nodes: MapNode[], edges: MapEdge[]) {
  const line = (value: string) => value.replace(/[\r\n]+/g, ' ')
  const cite = (source: Source) => source.path + ':' + source.start + (source.end > source.start ? '–' + source.end : '')
  const numbers = new Map(nodes.map((node, i) => [node.id, i + 1]))
  const text = [line(map.title) + ' · ' + (nodes[0]?.fn ? 'Static calls' : mapOrigin(map)), '']
  for (const node of nodes) {
    const parent = node.parent && numbers.get(node.parent)
    text.push(numbers.get(node.id) + '. ' + line(node.label) + (parent ? ' (inside ' + parent + ')' : '') +
      (node.source ? ' — ' + cite(node.source) : ''))
  }
  if (edges.length && !map.traceId) {
    text.push('', 'Connections')
    for (const edge of edges) {
      text.push(numbers.get(edge.from) + ' → ' + numbers.get(edge.to) + '  ' + line(edge.reason) +
        (edge.sites && edge.source ? ' (' + edge.source.path + ':' + edge.sites.join(', ') + ')' :
          edge.source ? ' (' + cite(edge.source) + ')' : ''))
    }
  }
  return text.join('\n')
}

interface Result { label: string; note?: string; glyph: string; key: string }
type PickResult = (key: string) => void

function searchList(placeholder: string, load: (query: string) => Result[] | Promise<Result[]>, pick: PickResult, emptyText = 'No matches') {
  const input = el('input')
  input.type = 'search'
  input.placeholder = placeholder
  input.setAttribute('aria-label', placeholder)
  const results = el('div', 'search-results')
  const frame = el('div', 'map-browser', el('label', '', icon('search'), input), results)
  let sequence = 0, timer: ReturnType<typeof setTimeout>, submit = false
  async function update() {
    const ticket = ++sequence
    try {
      const items = await load(input.value.trim().toLowerCase())
      if (ticket !== sequence || !frame.isConnected) return
      results.inert = false
      results.replaceChildren(...items.map(({ label, note, glyph, key }) => {
        const row = button('', () => pick(key), { icon: glyph })
        row.append(el('span', '', label, note ? el('small', '', note) : null), icon('right'))
        return row
      }))
      results.scrollTop = 0
      if (!items.length) results.append(el('p', 'muted', input.value ? 'No matches' : emptyText))
      if (submit) results.querySelector('button')?.click()
      submit = false
    } catch (error) {
      if (sequence === ticket) {
        results.inert = false
        results.replaceChildren(el('p', 'message-error', error instanceof Error ? error.message : 'Could not load results.'))
      }
    }
  }
  input.oninput = () => {
    sequence++
    submit = false
    clearTimeout(timer)
    results.inert = true
    timer = setTimeout(update, 80)
  }
  frame.onkeydown = event => {
    if (event.isComposing) return
    const rows = results.inert ? [] : [...results.querySelectorAll('button')]
    if (event.key === 'Enter' && event.target === input) {
      event.preventDefault()
      if (rows.length) rows[0].click()
      else submit = true
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const i = rows.findIndex(row => row === document.activeElement)
      if (event.key === 'ArrowDown') rows[i + 1]?.focus()
      else (rows[i - 1] ?? input).focus()
    }
  }
  void update()
  return frame
}

function dialog(title: string, content: HTMLElement) {
  const panel = el('dialog', 'chat-dialog map-dialog')
  panel.setAttribute('aria-label', title)
  panel.setAttribute('closedby', 'any')
  panel.append(el('header', '', el('strong', '', title), el('span', 'spacer'),
    button('Close', () => panel.close(), { icon: 'cross', only: true })), content)
  panel.onclose = () => panel.remove()
  document.body.append(panel)
  panel.showModal()
  panel.querySelector('input')?.focus()
  return panel
}

export function mapHelp() {
  const controls = [
    ['Find any node', '/'], ['Fit the map', 'F'], ['Actual size', '0'], ['Zoom in or out', '+ / −'],
    ['Move between nodes', 'Arrow keys'], ['First or last node', 'Home / End'],
    ['Inspect the focused node', 'Enter'], ['Step back or close details', 'Esc'],
  ]
  dialog('Map controls', el('div', 'map-help',
    el('p', '', 'Drag the canvas or scroll to pan. Pinch or hold Cmd or Ctrl while scrolling to zoom. Drag a card to move it.'),
    el('p', '', 'Double-click a JS or TS file to open its functions. Teal cards belong to other files. Choose Focus calls on a function to see its callers and callees across the project.'),
    el('p', '', 'Select a node to see its connections. Choose Trace path, then select or search for a destination to follow the shortest directed path.'),
    ...controls.map(([action, key]) => el('div', '', action, el('kbd', '', key)))))
}

export function browseMaps(maps: Diagram[], pick: PickResult) {
  const title = 'Map history'
  const modal = dialog(title, searchList('Find a map', query => [...maps].reverse()
    .sort((a, b) => Number(!!b.project) - Number(!!a.project))
    .filter(map => [map.title, map.entry, mapOrigin(map)].join(' ').toLowerCase().includes(query))
    .map(map => ({ label: map.title, glyph: map.project ? 'layers' : map.traceId ? 'activity' : 'map', key: map.id,
      note: map.project ? map.project.files + ' files · ' + map.project.imports + ' imports' :
        map.entry ?? mapOrigin(map) + ' · ' + map.nodes.length + ' nodes' })),
  id => { modal.close(); pick(id) }))
}

export function findNode(map: Diagram, pick: PickResult, destinations?: Set<string> | null, functionsOnly = false) {
  function rank(node: MapNode, query: string) {
    const name = node.label.toLowerCase()
    if (name === query || !node.fn && node.source?.path.toLowerCase() === query) return 0
    if (name.startsWith(query)) return 1
    if (name.includes(query)) return 2
    return 3
  }
  const labels = map.project ? null : new Map(map.nodes.map(node => [node.id, node.label]))
  const candidates = functionsOnly ? map.nodes.filter(node => node.fn) : destinations ? map.nodes.filter(node => destinations.has(node.id)) : map.nodes
  const modal = dialog(functionsOnly ? 'Find a function' : destinations ? 'Choose a destination' : 'Find in map',
    searchList(functionsOnly ? 'Search functions by name or file' : map.project ? 'Search files, functions and folders' : 'Search nodes, files and details', query => candidates
      .filter(node => [node.label, readableName(node), node.detail, node.source?.path, stageName(node)].join(' ').toLowerCase().includes(query))
      .sort((a, b) => rank(a, query) - rank(b, query)).slice(0, 100)
      .map(node => ({ key: node.id, label: node.label, glyph: node.kind,
        note: node.fn ? stageName(node) + ' · ' + node.detail : map.project ? node.detail : [stageName(node), node.parent && labels!.get(node.parent),
          node.source && citation(node.source)].filter(Boolean).join(' · ') })),
    id => { modal.close(); pick(id) }, 'No reachable destinations'))
}

export function browseFunctions(title: string, functions: MapNode[], pick: PickResult) {
  const modal = dialog(title, searchList('Filter functions', query => functions
    .filter(node => [node.label, readableName(node), node.detail, node.fn?.kind].join(' ').toLowerCase().includes(query))
    .map(node => ({ key: node.id, label: node.label, glyph: 'function',
      note: node.detail + ' · ' + stageName(node) + (node.fn?.exported ? ' · Exported' : '') })),
    id => { modal.close(); pick(id) }))
}

export function projectInfo(stats: ProjectStats) {
  const rows: [string, number][] = [
    ['Readable files', stats.files], ['JavaScript and TypeScript files parsed', stats.modules],
    ['Resolved file connections', stats.imports], ['Unresolved relative imports', stats.unresolved],
    ['Files with parse errors', stats.unparsed], ['Skipped files', stats.skipped],
  ]
  if (stats.functionScan === 'ready') rows.push(['Functions', stats.functions!], ['Resolved call sites', stats.calls!],
    ['Calls across files', stats.crossFileCalls!])
  dialog('Project coverage', el('div', 'map-help',
    el('p', '', 'Runfacet reads tracked and unignored files locally. Arrows show local imports in JavaScript and TypeScript, including paths declared in the nearest tsconfig.json or jsconfig.json. Other text files appear for context.'),
    ...rows.map(([label, count]) => el('div', '', label, el('strong', '', count.toLocaleString()))),
    stats.functionScan === 'ready' ? el('p', '', 'Calls follow definitions that TypeScript can resolve. Dynamic dispatch, external packages and callbacks invoked at runtime may have no visible link.') : null,
    el('p', '', 'Binary files, links, unreadable files and files over 512 KB are skipped. External packages, inherited configuration and computed imports are outside this scan.'),
    stats.issues.length ? el('details', 'project-issues', el('summary', '', 'Scan notes · ' + stats.issues.length),
      ...stats.issues.map(issue => el('code', '', issue))) : null))
}

function sources(act: Act, close: () => void) {
  const status = el('output', 'map-status')
  const list = searchList('Choose a JavaScript or TypeScript file', async query => {
    const files = await window.runfacet.entryFiles(query)
    return files.map(path => ({ key: path, glyph: 'module', label: path.split('/').at(-1)!, note: path }))
  }, async entry => {
    list.inert = true
    status.textContent = 'Reading local imports…'
    const ok = await act('map-imports', { entry })
    if (ok) close()
    else {
      list.inert = false
      status.textContent = 'Could not read this file. Try another entry point.'
    }
  }, 'No JavaScript or TypeScript files found. Import a trace or ask Codex about a code path.')
  return el('div', 'map-sources', list, status, el('div', 'map-alternatives',
    button('Import trace', () => { close(); void act('import') }, { icon: 'import' }),
    button('Ask Codex', () => { close(); document.dispatchEvent(new Event('focus-chat')) }, { icon: 'chat' })))
}

export function newMap(act: Act) {
  const modal = dialog('New map', el('div', '',
    button('Project overview', () => { modal.close(); void act('project-map') }, { icon: 'layers', className: 'button project-choice' }),
    el('p', 'muted', 'Follow local imports from an entry file without running the code.'),
    sources(act, () => modal.close())))
}

export function startMap(act: Act, scan: ScanStatus) {
  const art = el('div', 'map-illustration')
  art.setAttribute('aria-hidden', 'true')
  const links = svg('svg', { viewBox: '0 0 224 94' })
  links.append(svg('path', { d: 'M32 47 H64 Q74 47 74 37 V32 Q74 22 84 22 H142 Q152 22 152 32 V37 Q152 47 162 47 H192 M64 47 Q74 47 74 57 V62 Q74 72 84 72 H142 Q152 72 152 62 V57 Q152 47 162 47' }))
  art.append(links, ...['interface', 'logic', 'data', 'result'].map(kind => el('span', kind, icon(kind))))
  if (scan.phase === 'scanning') {
    const progress = el('progress')
    if (scan.total) { progress.max = scan.total; progress.value = scan.processed }
    const status = scan.total ? scan.processed.toLocaleString() + ' of ' + scan.total.toLocaleString() + ' files' : 'Finding files in this checkout…'
    return el('div', 'map-start mapping', art, el('h1', '', 'Mapping your project'), progress, el('output', 'muted', status))
  }
  const message = scan.phase === 'error' ? scan.message : scan.phase === 'empty' ?
    'No readable project files found. Add a source file or import a trace.' : 'Open Project overview or choose a starting file.'
  return el('div', 'map-start', art, el('h1', '', scan.phase === 'error' ? 'Project scan failed' : 'Explore this checkout'),
    el('p', 'muted', message),
    button(scan.phase === 'ready' ? 'Project overview' : 'Scan again', () => act('project-map'), { icon: 'reload', className: 'button project-choice' }),
    sources(act, () => {}))
}
