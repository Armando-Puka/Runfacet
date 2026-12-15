import type { Act, Report, Bridge } from '../../shared/bridge.js'
import type { Investigation } from '../../shared/workspace.js'
import { button, el, icon } from '../dom.js'
import { backendLaunch } from './backend-launch.js'
import { liveButton } from '../timeline.js'
import { localAddress, recentOrigins } from '../../shared/preview-tools.js'
import { previewViewport } from './preview-viewport.js'
import { previewActivity, replayView } from './preview-activity.js'

function launchArt() {
  const art = el('div', 'pv-art', el('div', 'pv-glass-back'),
    el('div', 'pv-window', el('div', '', el('i'), el('i'), el('i')),
      el('section', '', el('span'), el('span'), el('span'), el('span'))),
    el('div', 'pv-floating', icon('terminal')), el('div', 'pv-pointer', icon('pointer')))
  art.setAttribute('aria-hidden', 'true')
  return art
}

function captureControls(state: Investigation, act: Act, toggle: HTMLElement) {
  const watching = state.watch && state.watch.status !== 'error'
  const scan = state.maps.find(map => map.project)?.project?.functionScan
  const ready = state.projectScan.phase === 'ready' && scan === 'ready'
  const indexing = state.projectScan.phase === 'scanning' || scan === 'scanning'
  const watch = button('', () => act(watching ? 'stop-watch' : 'watch-functions'), {
    icon: watching ? 'stop' : 'activity', className: 'watch-toggle', disabled: !ready && !watching })
  const name = watching ? 'Stop watching' : 'Watch functions'
  watch.setAttribute('aria-pressed', String(!!watching))
  watch.setAttribute('aria-label', name)
  watch.append(el('span', 'pv-caption', name))
  watch.dataset.tooltip = watching ? 'Stop watching functions' : ready ? 'Light up executed functions on the System map' :
    'Requires a completed project function index'
  const record = button('', () => act('capture'), { icon: 'record', className: state.capture ? 'recording' : 'pv-record' })
  record.setAttribute('aria-label', state.capture ? 'Recording' : 'Record events')
  record.setAttribute('aria-pressed', String(state.capture))
  record.dataset.tooltip = state.capture ? 'Stop recording events' : 'Record clicks, changes and network activity'
  record.append(el('span', 'pv-caption', state.capture ? 'Recording' : 'Record events'))
  const requests = state.watch?.requests.length
  const run = state.traces.find(item => item.id === state.traceId)
  const canReplay = run?.steps.length && run.status !== 'recording'
  const replay = canReplay ? button('Replay preview', () => state.eventId ?
    act('preview-replay', { id: run.id }) : act('replay', { active: true }), { icon: 'history', only: true }) : null
  const compare = state.traces.filter(item => item.status === 'complete').length > 1 ?
    button('Compare runs', () => act('evidence', { tab: 'compare' }), { icon: 'compare', only: true }) : null
  let note
  if (state.watch?.status === 'error') note = 'Profiler disconnected. Close DevTools and retry.'
  else if (!ready) note = indexing ? 'Indexing functions…' : scan === 'error' ? 'Refresh the project map to retry.' : 'Requires indexed JS or TS functions.'
  const controls = [el('span', 'spacer'), compare, replay, toggle]
  if (state.preview) controls.unshift(watch, record, watching && state.watch?.paused ?
    button('Resume watching', () => act('pause-watch'), { icon: 'play', only: true }) :
    !watching && state.capture ? liveButton(state, act) : null,
    requests ? button('Inspect requests', () => act('evidence', { tab: 'requests' }), { icon: 'network', only: true }) : null)
  else controls.unshift(el('strong', 'pv-clip', 'Recorded activity'))
  return el('div', 'pv-controls', note && state.preview ? el('small', 'pv-note', note) : null,
    el('div', 'capture-bar', controls))
}

export function previewDock(body: HTMLElement, api: Bridge, act: Act, report: Report) {
  const viewport = previewViewport(body, api, act)
  const panel = body.parentElement!
  const title = panel.querySelector('.panel-title')!
  title.insertBefore(viewport.tools, title.querySelector('.spacer')!.nextSibling)
  const backend = backendLaunch(act)
  const activity = previewActivity(panel, act)
  const capture = el('div', 'pv-capture')
  const replay = el('div', 'pv-replay')
  let current: Investigation, recentKey: string, origins: string[] = [], pending = false
  let lastURL: Investigation['preview'], noticeTimer: ReturnType<typeof setTimeout>
  const address = el('input', 'address')
  Object.assign(address, { placeholder: 'localhost:3000 or a port', spellcheck: false, autocomplete: 'off', required: true, maxLength: 1800 })
  address.setAttribute('aria-label', 'Local application URL')
  const connect = button('Connect', null, { type: 'submit', className: 'primary' })
  const cancel = button('Cancel connection', () => act('cancel-connection'), { icon: 'cross', only: true })
  cancel.hidden = true
  const go = button('Go to address', null, { type: 'submit', icon: 'arrow', only: true })
  const back = button('Go back', () => act('preview-back'), { icon: 'back', only: true })
  const forward = button('Go forward', () => act('preview-forward'), { icon: 'arrow', only: true })
  const reload = button('Reload app', () => act('reload'), { icon: 'reload', only: true })
  const disconnect = button('Disconnect app', () => act('disconnect'), { icon: 'cross', only: true })
  const camera = button('Save screenshot', async () => {
    camera.disabled = true
    try { if (await act('preview-screenshot')) feedback(camera, 'Screenshot saved', 'camera') }
    finally { camera.disabled = false }
  }, { icon: 'camera', only: true, tooltip: 'Save visible preview as PNG' })
  const copy = button('Copy preview URL', async () => {
    if (!current.preview) return
    try { await api.copyText(current.preview); feedback(copy, 'Copied', 'copy') }
    catch (error) { report(error) }
  }, { icon: 'copy', only: true })
  function feedback(control: HTMLButtonElement & { resetTimer?: ReturnType<typeof setTimeout> }, message: string, glyph: string) {
    const initial = control.getAttribute('aria-label') ?? ''
    control.replaceChildren(icon('check'))
    control.dataset.tooltip = message
    control.dispatchEvent(new CustomEvent('hint-change', { bubbles: true, detail: true }))
    clearTimeout(control.resetTimer)
    control.resetTimer = setTimeout(() => {
      control.replaceChildren(icon(glyph))
      control.dataset.tooltip = initial
      control.dispatchEvent(new CustomEvent('hint-change', { bubbles: true, detail: false }))
    }, 1500)
  }
  const field = el('div', 'pv-field', icon('globe'), address, go, copy)
  const form = el('form', 'address-bar', back, forward, reload, field, connect, cancel, camera, disconnect)
  const recent = el('div', 'pv-recent')
  const notice = el('p', 'pv-notice')
  notice.setAttribute('role', 'alert')
  notice.hidden = true
  const headline = el('h3', '', 'Preview your app')
  const description = el('p', 'muted', 'Connect a running local app to follow each interaction through your code.')
  const launcher = el('div', 'pv-launch', launchArt(), headline, description, recent)
  const home = el('div', 'pv-home', launcher)
  const chrome = el('div', 'pv-chrome')
  const errorPage = el('div', 'pv-offline', icon('globe'), el('strong', '', 'Page unavailable'),
    el('p', 'muted', 'Check the local server or go back to the previous page.'),
    button('Try again', () => act('reload'), { icon: 'retry', className: 'button' }))
  body.append(chrome, home, viewport.stage, errorPage, replay, capture, activity.drawer)
  function remember(values: string[]) {
    origins = recentOrigins(values)
    try { localStorage.setItem(recentKey, JSON.stringify(origins)) } catch { /* history is optional */ }
    showRecent()
  }
  function showRecent() {
    recent.hidden = !origins.length
    recent.replaceChildren(el('div', 'pv-recent-title', icon('clock'), 'Recent connections',
      el('span', 'spacer'), button('Clear history', () => remember([]))),
    ...origins.map(origin => {
      const reopen = button(new URL(origin).host, () => { address.value = origin; form.requestSubmit() }, { icon: 'globe' })
      reopen.dataset.tooltip = 'Reconnect to ' + origin
      reopen.append(el('span', 'spacer'), el('small', '', new URL(origin).protocol.slice(0, -1).toUpperCase()), icon('right'))
      return reopen
    }))
  }
  function showError(message = '') {
    clearTimeout(noticeTimer)
    notice.hidden = !message
    notice.textContent = message
    address.setAttribute('aria-invalid', String(!!message))
    if (current.preview && message) noticeTimer = setTimeout(() => showError(), 8000)
  }
  function editing(clear = true) {
    if (clear) showError()
    go.hidden = !current.preview || address.value === current.preview
    copy.hidden = !current.preview || !go.hidden
  }
  address.oninput = () => editing()
  address.onfocus = () => address.select()
  address.onkeydown = event => {
    if (event.key === 'Escape') {
      address.value = current.preview || ''
      editing()
      address.blur()
    }
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (pending) return
    showError()
    try {
      const url = localAddress(address.value)
      if (url.href === current.preview) { await act('reload'); return }
      pending = true
      connect.disabled = go.disabled = address.readOnly = true
      cancel.hidden = false
      connect.textContent = 'Connecting…'
      form.classList.add('pending')
      const connected = await api.action({ name: 'attach', url: url.href })
      if (typeof connected !== 'string' || !connected) return
      if (!current.backend?.origin) remember([url.origin, ...origins])
      address.value = connected
      address.blur()
      editing()
    } catch (error) {
      showError((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      pending = false
      connect.disabled = go.disabled = address.readOnly = false
      cancel.hidden = true
      connect.textContent = 'Connect'
      form.classList.remove('pending')
    }
  }

  function render(state: Investigation) {
    const previous = current
    current = state
    if (!recentKey) {
      recentKey = 'runfacet.preview.origins.' + state.repo.id
      try { origins = recentOrigins(JSON.parse(localStorage.getItem(recentKey) ?? '[]')) } catch { origins = [] }
      showRecent()
    }
    const live = !!state.preview
    const starting = state.backend?.status === 'starting'
    const failed = state.previewNav?.failed
    if (state.preview !== lastURL) {
      if (!live && lastURL && !pending && notice.hidden) address.value = ''
      if (live && (!lastURL || address !== document.activeElement || pending || address.value === lastURL)) address.value = state.preview ?? ''
      lastURL = state.preview
      editing(live)
    }
    if (!previous || live !== !!previous.preview) {
      if (live) chrome.append(form, notice, backend.element)
      else {
        launcher.insertBefore(form, recent)
        launcher.insertBefore(notice, recent)
        launcher.insertBefore(backend.element, recent)
      }
    }
    backend.update(state)
    chrome.hidden = !live || state.replay
    chrome.classList.toggle('with-server', !!state.backend)
    home.hidden = live || state.replay
    errorPage.hidden = !live || !failed || state.replay
    back.disabled = !state.previewNav?.back
    forward.disabled = !state.previewNav?.forward
    form.classList.toggle('loading', !!state.previewNav?.loading)
    for (const control of [back, forward, reload, camera, disconnect]) control.hidden = !live
    disconnect.dataset.tooltip = state.backend?.status === 'running' ? 'Disconnect app and stop backend' : 'Disconnect app'
    connect.hidden = live
    form.hidden = !live && starting
    recent.hidden = starting || !origins.length
    headline.textContent = starting ? 'Starting your server…' : 'Preview your app'
    description.textContent = starting ? 'Waiting for the Node.js HTTP listener.' :
      'Connect a running local app to follow each interaction through your code.'
    if (live && previous?.preview && new URL(previous.preview).origin !== new URL(state.preview!).origin) viewport.update(false)
    viewport.update(live && !failed && !state.replay, state.previewSize ?? undefined)
    replay.hidden = !state.replay
    if (state.replay) replay.replaceChildren(replayView(state, act))
    capture.hidden = state.replay || !live && !state.traces.length && !state.events.length
    if (!capture.hidden) capture.replaceChildren(captureControls(state, act, activity.toggle))
    activity.update(state)
  }
  return {
    render, layout: viewport.layout,
    dispose() { clearTimeout(noticeTimer); viewport.dispose(); backend.dispose(); activity.dispose() },
  }
}
