import type { Act } from '../../shared/bridge.js'
import type { Investigation } from '../../shared/workspace.js'
import type { Diagram } from '../../shared/map-types.js'
import { button, el, icon, paged } from '../dom.js'

function entries(graph: Diagram, previous?: string) {
  const files: { path: string; rank: number }[] = []
  for (const node of graph.nodes) {
    const path = node.source?.path
    if (node.kind !== 'module' || !node.sourceHash || !path || !/\.[cm]?[jt]s$/i.test(path) ||
        /\.d\.[cm]?ts$/i.test(path) || path.split('/').includes('node_modules')) continue
    const stem = path.replace(/\.[^.]+$/, '').toLowerCase()
    const rank = path === previous ? 0 : /(^|\/)server$/.test(stem) ? 1 :
      /(^|\/)(api|backend|server)\/(app|main|index)$/.test(stem) ? 2 :
      /(^|\/)(app|main|index|api|backend)$/.test(stem) ? 3 : 4
    files.push({ path, rank })
  }
  return files.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path)).map(file => file.path)
}

export function backendLaunch(act: Act) {
  const element = el('div', 'toolbar backend-bar')
  element.hidden = true
  element.setAttribute('aria-live', 'polite')
  let dialog: HTMLDialogElement | null = null
  let key = ''
  let lastEntry: string | undefined

  function choose(files: string[], preview?: string | null, previous?: string) {
    if (dialog?.open) return
    const modal = dialog = el('dialog', 'chat-dialog backend-dialog')
    modal.setAttribute('aria-label', 'Run backend')
    modal.setAttribute('closedby', 'any')
    const search = el('input')
    search.type = 'search'
    search.placeholder = 'Search backend files'
    search.setAttribute('aria-label', search.placeholder)
    const list = el('div', 'backend-files')
    list.setAttribute('role', 'radiogroup')
    list.setAttribute('aria-label', 'Node entry file')
    const keep = el('input')
    keep.type = 'checkbox'
    keep.checked = Boolean(preview)
    const selected = el('bdi', 'backend-entry mono')
    selected.setAttribute('aria-live', 'polite')
    const selection = () => list.querySelector<HTMLInputElement>('input:checked')?.value
    const start = button('Start backend', async () => {
      const entry = selection()
      if (!entry || !modal.open) return
      lastEntry = entry
      modal.close()
      await act('start-backend', { entry, keepPreview: keep.checked })
    }, { icon: 'play', className: 'primary', disabled: true })
    function updateSelection() {
      const entry = selection()
      selected.textContent = selected.dataset.tooltip = entry ?? ''
      start.disabled = !entry
    }
    function filter() {
      list.replaceChildren()
      const query = search.value.trim().toLowerCase()
      const matches = files.filter(path => path.toLowerCase().includes(query))
      paged(list, matches, path => {
        const radio = el('input')
        radio.type = 'radio'
        radio.name = 'backend-entry'
        radio.value = path
        radio.checked = query ? matches.length === 1 : path === previous
        return el('label', '', radio, el('bdi', 'mono', path))
      })
      if (!matches.length) list.append(el('p', 'muted', 'No matching entry files'))
      updateSelection()
      list.scrollTop = 0
    }
    list.onchange = updateSelection
    search.oninput = filter
    search.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) list.querySelector<HTMLInputElement>('input:checked')?.focus()
      if (event.key === 'ArrowDown' && !event.isComposing) list.querySelector('input')?.focus()
    }
    filter()
    const warning = el('p', 'backend-warning', icon('info'), el('span', '',
      'Only run code you trust. The server runs outside a sandbox with your permissions and can write to real databases.'))
    warning.id = 'backend-warning'
    start.setAttribute('aria-describedby', warning.id)
    modal.append(
      el('header', '', icon('terminal'), el('strong', '', 'Run backend'), el('span', 'spacer'),
        button('Close', () => modal.close(), { icon: 'cross', only: true })),
      el('p', 'backend-guide', 'Choose a Node.js HTTP server entry file. Runfacet traces requests, functions and database calls without editing your code.'),
      el('label', 'backend-search', icon('search'), search), list,
      ...(preview ? [el('label', 'backend-keep', keep, 'Keep connected frontend')] : []), warning,
      el('footer', '', selected, button('Cancel', () => modal.close()), start))
    modal.onclose = () => {
      modal.remove()
      if (dialog === modal) dialog = null
    }
    document.body.append(modal)
    modal.showModal()
    search.focus()
  }

  function update(state: Investigation) {
    const { backend, preview, projectScan } = state
    const graph = state.maps.find(map => map.project)
    const scan = graph?.project?.functionScan
    const next = JSON.stringify([state.repo.kind, graph?.id, projectScan.phase, scan, backend, preview])
    if (key === next) return
    key = next
    dialog?.close()
    element.replaceChildren()
    element.hidden = state.repo.kind !== 'local'
    if (element.hidden) return
    if (backend && backend.status !== 'error') {
      const running = backend.status === 'running'
      const status = el('strong', 'backend-state ' + backend.status, el('i'), running ? 'Running' : 'Starting…')
      const entry = el('bdi', 'backend-entry mono', backend.entry)
      entry.dataset.tooltip = [backend.entry, backend.origin].filter(Boolean).join('\n')
      const stop = button(running ? 'Stop backend' : 'Cancel startup', () => act('stop-backend'),
        { icon: running ? 'stop' : 'cross', className: 'button backend-stop' })
      stop.dataset.tooltip = running ? 'Stop backend' : 'Cancel startup'
      stop.setAttribute('aria-label', stop.dataset.tooltip)
      element.append(status, entry)
      if (backend.origin) element.append(el('span', 'backend-origin mono', backend.origin))
      element.append(stop)
      return
    }
    const files = graph && projectScan.phase === 'ready' && scan === 'ready' ? entries(graph, backend?.entry ?? lastEntry) : []
    const launch = button(backend ? 'Retry' : 'Run backend', () => choose(files, preview, backend?.entry ?? lastEntry),
      { icon: backend ? 'retry' : 'terminal', className: 'button backend-open', disabled: !files.length })
    launch.setAttribute('aria-haspopup', 'dialog')
    launch.dataset.tooltip = 'Choose a local Node.js server to trace automatically'
    const hint = files.length ? 'Trace Node.js and database calls' :
      projectScan.phase === 'scanning' || scan === 'scanning' ? 'Indexing functions…' :
      scan === 'error' || projectScan.phase === 'error' ? 'Refresh the project map to retry.' : 'No indexed Node.js files'
    if (backend) {
      const error = el('span', 'backend-error', backend.error || 'The backend stopped.')
      error.setAttribute('role', 'alert')
      element.append(error, launch, button('Dismiss error', () => act('stop-backend'), { icon: 'cross', only: true }))
    } else element.append(launch, el('span', 'backend-hint', hint))
  }
  return { element, update, dispose() { dialog?.close() } }
}
