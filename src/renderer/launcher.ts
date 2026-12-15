import type { Bridge, LauncherData, OpenRequest, Recent, Report } from '../shared/bridge.js'
import { button, el, icon } from './dom.js'
import { popup } from './menu.js'

function openedAt(timestamp: number) {
  const age = Date.now() - timestamp
  if (age < 60_000) return 'Just now'
  if (age < 3600_000) return Math.floor(age / 60_000) + 'm ago'
  if (age < 86400_000) return Math.floor(age / 3600_000) + 'h ago'
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function launcher(root: HTMLElement, api: Bridge, { experiments, recent, warning }: LauncherData,
  brand: HTMLElement, appearance: HTMLElement, report: Report) {
  document.body.classList.add('launcher-window')
  let kind: Recent['kind'] = 'local'
  let busy = false
  const url = el('input', 'workspace-url mono')
  url.setAttribute('aria-label', 'Repository or pull request URL')
  url.maxLength = 1800
  const status = el('output', 'launcher-status')
  const submit = button('Choose folder', null, { className: 'primary', icon: 'arrow', type: 'submit' })
  const tabs = ([['local', 'Local folder', 'folder'], ['remote', 'Remote Git', 'branch'], ['pull', 'Pull request', 'pull']] as const)
    .map(([value, label, symbol]) => [value, button(label, () => setMode(value), { icon: symbol, className: 'source-tab' })] as const)
  const details = el('div', 'connection-detail')
  const form = el('form', 'source-form', details, el('div', 'launcher-action', status, submit))
  const drafts: Record<string, string> = {}
  function setMode(value: Recent['kind']) {
    drafts[kind] = url.value
    kind = value
    tabs.forEach(([id, element]) => {
      element.classList.toggle('active', id === kind)
      element.setAttribute('aria-pressed', String(id === kind))
    })
    const remote = kind === 'remote'
    url.placeholder = remote ? 'https://github.com/owner/repository.git' : 'https://github.com/owner/repository/pull/123'
    url.value = drafts[kind] ?? ''
    url.required = kind !== 'local'
    if (kind === 'local') {
      details.replaceChildren(el('p', '', 'Choose a Git checkout or a folder inside it.'))
    } else {
      details.replaceChildren(el('label', '', remote ? 'Git repository URL' : 'GitHub pull request URL', url),
        el('small', 'muted', remote ? 'Opens the remote default branch in a separate checkout.' :
          'Opens the PR head in a separate checkout with changes against its merge base.'))
    }
    submit.replaceChildren(kind === 'local' ? 'Choose folder' : kind === 'remote' ? 'Open repository' : 'Open pull request', icon('arrow'))
    status.textContent = ''
    if (kind !== 'local') url.focus()
  }
  async function open(request: OpenRequest, label: string) {
    if (busy) return
    busy = true
    container.inert = true
    status.textContent = label
    status.scrollIntoView({ block: 'nearest' })
    try { await api.open(request); status.textContent = '' }
    catch (error) {
      status.textContent = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '')
      status.scrollIntoView({ block: 'nearest' })
    } finally {
      busy = false
      container.inert = false
    }
  }

  form.onsubmit = event => {
    event.preventDefault()
    void open({ kind, url: url.value }, kind === 'local' ? 'Opening folder…' : 'Fetching checkout…')
  }

  const filter = el('input')
  filter.type = 'search'
  filter.placeholder = 'Filter workspaces'
  filter.setAttribute('aria-label', filter.placeholder)
  const rows = el('div', 'workspace-list')
  const history = el('section', 'recent-workspaces',
    el('header', '', el('h2', '', 'Recent workspaces'), el('label', '', icon('search'), filter)), rows)

  async function change(item: Recent, op: 'pin' | 'remove' | 'startup') {
    try {
      recent = await api.changeWorkspace(item.id, op)
      status.textContent = ''
      if (!recent.length) filter.value = ''
      renderHistory()
      const row = [...rows.children].find(row => row instanceof HTMLElement && row.dataset.id === item.id)
      const fallback = recent.length ? filter : submit
      const target = row?.querySelector<HTMLElement>(op === 'pin' ? '.pin-workspace' : '.workspace-options') ?? fallback
      target.focus()
    } catch (error) { report(error) }
  }

  function workspaceRow(item: Recent) {
    const symbol = { local: 'folder', remote: 'branch', pull: 'pull' }[item.kind]
    const row = el('div', 'workspace-row')
    row.dataset.id = item.id
    const reopen = button('', () => open({ kind: 'recent', id: item.id }, 'Opening ' + item.title + '…'),
      { className: 'reopen-workspace', icon: symbol })
    reopen.setAttribute('aria-label', 'Open ' + item.title + ' · ' + item.location)
    reopen.dataset.tooltip = item.location
    const name = el('span', 'workspace-name', el('strong', '', item.title),
      item.startup ? el('small', '', 'On launch') : null)
    const time = el('time', '', openedAt(item.opened))
    time.dateTime = new Date(item.opened).toISOString()
    reopen.append(el('span', 'workspace-description', name, el('span', 'workspace-location', item.location)), time)
    const pin = button((item.pinned ? 'Unpin ' : 'Pin ') + item.title, () => change(item, 'pin'), {
      className: 'pin-workspace', only: true, icon: item.pinned ? 'unpin' : 'pin', tooltip: item.pinned ? 'Unpin workspace' : 'Pin workspace',
    })
    pin.setAttribute('aria-pressed', String(item.pinned))
    const more = button('Workspace actions for ' + item.title, () => {
      const options = []
      if (item.kind === 'local') options.push({
        label: item.startup ? 'Stop opening on launch' : 'Open on launch',
        glyph: 'play', run: () => change(item, 'startup'),
        description: item.startup ? 'Show the workspace picker at startup.' : 'Start Runfacet in this checkout.',
      })
      options.push({ label: 'Remove from history', glyph: 'cross', description: 'Keep files and chats.',
        run: () => change(item, 'remove') })
      popup(more, options, 'Workspace actions')
    }, { className: 'workspace-options', icon: 'more', only: true, tooltip: 'Workspace actions' })
    more.setAttribute('aria-haspopup', 'menu')
    more.setAttribute('aria-expanded', 'false')
    row.append(reopen, pin, more)
    return row
  }

  function renderHistory() {
    history.hidden = !recent.length
    container.classList.toggle('returning', !!recent.length)
    const query = filter.value.trim().toLowerCase()
    const matches = recent.filter(item => (item.title + ' ' + item.location).toLowerCase().includes(query))
    rows.replaceChildren(...matches.map(workspaceRow))
    if (!matches.length) rows.append(el('p', 'muted', 'No matching workspaces'))
  }

  filter.oninput = renderHistory
  history.onkeydown = event => {
    if (event.isComposing) return
    const entries = [...rows.querySelectorAll<HTMLElement>('.reopen-workspace')]
    if (event.key === 'Enter' && event.target === filter) entries[0]?.click()
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    if (!(event.target instanceof Element)) return
    const current = event.target.closest('.workspace-row')?.firstElementChild
    const index = entries.findIndex(entry => entry === current) + (event.key === 'ArrowDown' ? 1 : -1)
    const target = entries[index] ?? filter
    target.focus()
  }

  const saved = el('details', 'saved-experiments', el('summary', '', icon('flask'), 'Saved experiments', el('span', 'spacer'), icon('right')),
    experiments.length ? experiments.map(experiment => button(experiment.title + ' · ' + experiment.revision.slice(0, 8),
      () => open({ kind: 'experiment', id: experiment.id }, 'Opening experiment…'), { icon: 'flask' })) :
      el('p', 'muted', 'Choose New experiment in the composer to test a change in a separate checkout.'))
  saved.ontoggle = () => { if (saved.open) saved.scrollIntoView({ block: 'nearest' }) }
  const container = el('div', 'launcher', brand, el('h1', '', 'Open a workspace'),
    el('p', 'launcher-intro', 'Trace an operation from code to runtime.'),
    history, el('div', 'source-tabs', tabs.map(([, tab]) => tab)), form, saved)
  root.append(el('div', 'launcher-top', appearance), container)
  setMode(kind)
  renderHistory()
  if (warning) status.textContent = warning
  if (recent.length) filter.focus({ preventScroll: true })
}
