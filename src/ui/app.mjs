import { button, el, empty, icon, picker, titleBar } from './dom.mjs'
import { mapDock } from './map.mjs'
import { chatDock } from './chat.mjs'
import { evidenceDock } from './evidence.mjs'
import { previewDock } from './preview.mjs'

const api = window.runfacet
const root = document.querySelector('#app')
const notice = document.querySelector('#notice')
let noticeTimer
let appearance

function report(error) {
  notice.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  notice.classList.add('visible')
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => notice.classList.remove('visible'), 7000)
}

async function act(name, data = {}) {
  try { return await api.action({ name, ...data }) }
  catch (error) { report(error) }
}

function wordmark() {
  return el('div', 'brand', el('span', 'brand-icon', icon('logo')), el('b', '', 'Runfacet'))
}

function renderAppearance(value) {
  appearance = value
  document.documentElement.dataset.appearance = value.resolved
}

function appearanceControl() {
  const options = [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]
  const select = picker('Appearance', options, appearance.preference, async value => {
    try { await api.setAppearance(value) }
    catch (error) { select.value = appearance.preference; report(error) }
  })
  select.title = 'Runfacet appearance'
  select.classList.add('appearance-select')
  api.onAppearance(value => { renderAppearance(value); select.value = value.preference })
  return select
}

function launcher(experiments) {
  document.body.classList.add('launcher-window')
  let kind = 'local'
  let busy = false
  const url = el('input', 'workspace-url mono')
  url.setAttribute('aria-label', 'Repository or pull request URL')
  url.maxLength = 1800
  const status = el('output', 'launcher-status')
  const submit = button('Choose folder', null, { className: 'primary', icon: 'arrow', type: 'submit' })
  const tabs = [['local', 'Local folder', 'open'], ['remote', 'Remote Git', 'remote'], ['pull', 'Pull request', 'pull']]
    .map(([value, label, symbol]) => [value, button(label, () => setMode(value), { icon: symbol, className: 'source-tab' })])
  const details = el('div', 'connection-detail')
  const form = el('form', 'source-form', details, el('div', 'launcher-action', status, submit))
  function setMode(value) {
    kind = value
    tabs.forEach(([id, element]) => {
      element.classList.toggle('active', id === kind)
      element.setAttribute('aria-pressed', String(id === kind))
    })
    const remote = kind === 'remote'
    url.placeholder = remote ? 'https://github.com/owner/repository.git' : 'https://github.com/owner/repository/pull/123'
    url.value = ''
    url.required = kind !== 'local'
    if (kind === 'local') {
      details.replaceChildren(el('p', '', 'Choose a Git checkout or one of its subfolders. Runfacet opens your working tree.'))
    } else {
      details.replaceChildren(el('label', '', remote ? 'Git repository URL' : 'GitHub pull request URL', url),
        el('small', 'muted', remote ? 'Opens the remote default branch in a separate checkout.' :
          'Opens the PR head in a separate checkout with changes against its merge base.'))
    }
    submit.replaceChildren(kind === 'local' ? 'Choose folder' : kind === 'remote' ? 'Open repository' : 'Open pull request', icon('arrow'))
    status.textContent = ''
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (busy) return
    busy = true
    submit.disabled = true
    tabs.forEach(([, tab]) => { tab.disabled = true })
    status.textContent = kind === 'local' ? 'Opening folder…' : 'Fetching checkout…'
    try { await api.open({ kind, url: url.value }); status.textContent = '' }
    catch (error) { status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') }
    finally { busy = false; submit.disabled = false; tabs.forEach(([, tab]) => { tab.disabled = false }) }
  }
  const visual = el('div', 'launcher-visual', ...['interface', 'logic', 'data'].map(symbol => el('span', symbol, icon(symbol))))
  visual.setAttribute('aria-hidden', 'true')
  root.append(el('div', 'launcher', el('div', 'launcher-top', wordmark(), appearanceControl()), visual, el('h1', '', 'Open a workspace'),
    el('p', 'launcher-intro', 'Explore a codebase with Codex, a system map, and evidence.'),
    el('div', 'source-tabs', tabs.map(([, tab]) => tab)), form,
    experiments.length ? el('details', 'saved-experiments', el('summary', '', 'Saved experiments'),
      experiments.map(experiment => button(experiment.title + ' · ' + experiment.revision.slice(0, 8),
        () => api.open({ kind: 'experiment', id: experiment.id }).catch(report), { icon: 'flask', className: 'button' }))) : null))
  setMode(kind)
}

const config = {
  map: { label: 'System map', description: 'Source-backed paths', create: mapDock,
    key: state => [state.mapId, state.maps.length, state.maps.find(map => map.id === state.mapId)?.nodes.length, state.focus, state.scope, state.nodeId, state.relation, state.eventId, state.capture, state.events[0]?.id] },
  chat: { label: 'Codex', description: 'Repository chat', create: (body, act) => chatDock(body, act, {
      open: href => api.openLink(href).catch(report),
      copy: value => api.copyText(value).catch(report),
      choose: () => api.chooseSource().catch(report),
    }),
    key: state => [state.messages, state.status, state.codex] },
  evidence: { label: 'Evidence', description: 'Source, diffs, and runs', create: (body, act) => evidenceDock(body, api, act),
    key: state => [state.evidence, state.source, state.directory, state.traceId, state.step, state.eventId,
      state.traces.map(trace => [trace.id, trace.status, trace.steps.length]), state.comparison, state.playing, state.replay] },
  preview: { label: 'App preview', description: 'Local application', create: (body, act) => previewDock(body, api, act),
    key: state => [state.preview, state.capture, state.eventId, state.events[0]?.id, state.events.length,
      state.traces.map(trace => [trace.id, trace.status, trace.steps.length]), state.traceId, state.step, state.replay] },
}

function workspace(initial, solo) {
  const { repo } = initial
  const docks = new Map()
  const footer = el('footer', 'status-bar')
  const grid = el('div', solo ? 'workbench solo' : 'workbench')
  let state = initial
  const visible = solo ? [solo] : Object.keys(config)
  const focusDock = id => {
    if (state.detached.includes(id) && solo !== id) void act('focus-dock', { panel: id })
    else docks.get(id)?.element.focus({ preventScroll: true })
  }

  const rail = el('nav', 'rail',
    visible.map(id => button(config[id].label, () => focusDock(id), { icon: id, only: true, className: 'rail-button ' + id })))
  rail.setAttribute('aria-label', 'Workspace docks')
  const top = el('header', 'topbar', wordmark(), el('span', 'slash', '/'), el('strong', 'repo-name', repo.title),
    el('span', 'branch mono', icon('pull'), repo.branch),
    repo.revision ? el('span', 'revision mono', repo.revision.slice(0, 8)) : null, el('span', 'spacer'), appearanceControl(),
    button('Open workspace', () => api.showLauncher().catch(report), { icon: 'open', className: 'button open-workspace' }))
  if (solo) document.body.classList.add('detached-window')
  root.append(top, el('div', 'shell', solo ? null : rail, grid), footer)
  const placeholders = new Map()

  function shell(id) {
    if (docks.has(id)) return docks.get(id)
    const meta = config[id]
    const body = el('div', 'panel-body ' + id + '-body')
    const element = el('section', 'panel ' + id,
      titleBar(meta.label, meta.description, id, button(solo ? 'Dock panel' : 'Detach ' + meta.label,
        () => act('dock', { panel: id }), { icon: solo ? 'dock' : 'detach', only: true })),
      body)
    element.tabIndex = -1
    element.style.gridArea = id
    element.setAttribute('aria-label', meta.label)
    const dock = { element, renderer: meta.create(body, act) }
    docks.set(id, dock)
    return dock
  }

  function detached(id) {
    if (placeholders.has(id)) return placeholders.get(id)
    const meta = config[id]
    const returnDock = button('Dock panel', () => act('dock', { panel: id }), { icon: 'dock', only: true })
    const element = el('section', 'panel ' + id, titleBar(meta.label, null, id, returnDock),
      empty(id, 'Open in another window', null,
        button('Show window', () => focusDock(id), { className: 'button', icon: 'detach' })))
    element.style.gridArea = id
    placeholders.set(id, element)
    return element
  }

  function splitter(axis) {
    const horizontal = axis === 'x'
    const element = el('div', 'splitter split-' + axis)
    element.setAttribute('role', 'separator')
    element.setAttribute('aria-label', horizontal ? 'Resize dock columns' : 'Resize dock rows')
    element.setAttribute('aria-orientation', horizontal ? 'vertical' : 'horizontal')
    element.tabIndex = 0
    const property = horizontal ? '--columns' : '--rows'
    let dragging = false
    const resize = ratio => grid.style.setProperty(property, Math.min(.72, Math.max(.29, ratio)) * 100 + '%')
    element.onpointerdown = event => { dragging = true; element.setPointerCapture(event.pointerId) }
    element.onpointerup = element.onpointercancel = () => { dragging = false }
    element.onpointermove = event => {
      if (!dragging) return
      const box = grid.getBoundingClientRect()
      resize(horizontal ? (event.clientX - box.left) / box.width : (event.clientY - box.top) / box.height)
    }
    element.onkeydown = event => {
      const change = { ArrowLeft: -.035, ArrowUp: -.035, ArrowRight: .035, ArrowDown: .035 }[event.key]
      if (!change) return
      event.preventDefault()
      resize(parseFloat(getComputedStyle(grid).getPropertyValue(property)) / 100 + change)
    }
    return element
  }

  const separators = solo ? [] : [splitter('x'), splitter('y')]
  function update(next) {
    state = next
    const elements = []
    for (const id of visible) {
      if (!solo && state.detached.includes(id)) {
        docks.get(id)?.renderer.dispose?.()
        docks.delete(id)
        elements.push(detached(id))
      } else elements.push(shell(id).element)
    }
    const children = [...elements, ...separators]
    if (children.some((element, index) => grid.children[index] !== element) || grid.children.length !== children.length) {
      grid.replaceChildren(...children)
    }
    for (const [id, panel] of docks) {
      const key = JSON.stringify(config[id].key(state))
      if (key !== panel.key) {
        panel.key = key
        panel.renderer.render(state)
      }
    }
    footer.replaceChildren(el('span', 'status-dot ready'), repo.kind === 'pull' ? 'GitHub pull request' :
      repo.kind === 'experiment' ? 'Isolated experiment' : repo.kind === 'remote' ? 'Remote snapshot' : 'Local working tree',
    el('span', 'spacer'), state.preview ? (state.capture ? 'Recording browser events' : 'Local preview connected') : 'Runfacet', ' · v0.1')
  }

  document.addEventListener('focus-chat', () => {
    if (state.detached.includes('chat') && solo !== 'chat') focusDock('chat')
    else docks.get('chat')?.renderer.focus()
  })
  document.addEventListener('ask-event', event => {
    focusDock('chat')
    void act('ask', { aboutEvent: true, text: 'Which code might handle this browser ' +
      event.detail.kind + ' event? Map the source-backed path and explain what remains unobserved.' })
  })
  api.onState(update)
  update(initial)
}

if (api) {
  api.view().then(({ panel, state, experiments, appearance: saved }) => {
    renderAppearance(saved)
    if (state) workspace(state, panel)
    else launcher(experiments)
  }).catch(report)
} else {
  root.append(empty('logo', 'Open Runfacet in Electron'))
}
