import type { Diagram, FunctionWatchState, WatchedRequest } from '../../shared/map-types.js'
import { button, el, icon } from '../dom.js'
import { indexFor } from './function-view.js'
import { readableName } from './map-labels.js'

export const databaseId = '@database'

export const ms = (n: number) => n < .01 ? '<0.01 ms' : Number(n.toFixed(n < 1 ? 2 : 1)) + ' ms'
const route = (r: WatchedRequest) => r.method + ' ' + r.path
export const status = (r: WatchedRequest) => r.failed ? 'Failed' : r.status ? String(r.status) : 'Pending'
export const error = (r: WatchedRequest) => r.failed || r.aborted || (r.status ?? 0) >= 400

// Group by browser request ID. Entry times and driver durations use the
// child's clock. Network elapsed time is independently measured in Electron.
export function requestFlow(select: (id: string) => void, redraw: () => void, inspect: (index: number) => void) {
  let current: FunctionWatchState
  let map: Diagram
  let modal: HTMLDialogElement | undefined
  let selected = 0
  let last = ''
  const bar = button('', () => open(), { className: 'request-strip' })
  bar.setAttribute('aria-haspopup', 'dialog')
  bar.setAttribute('aria-label', 'Inspect request flow')
  const replay = button('Replay request', () => play(current.requests.at(-1)!), { icon: 'play', only: true })
  replay.dataset.tooltip = 'Replay observed activity at reading speed. No requests will be sent.'
  const stepName = el('strong')
  const progress = el('small')
  const previous = button('Previous event', () => move(-1), { icon: 'left', only: true })
  const next = button('Next event', () => move(1), { icon: 'right', only: true })
  const toggle = button('Pause request replay', () => {
    if (timer) pause()
    else {
      if (cursor === frames.length - 1) cursor = 0
      schedule()
    }
    showStep()
  }, { icon: 'pause', only: true })
  const exit = button('Exit request replay', () => { end(); redraw() }, { icon: 'cross', only: true })
  const player = el('div', 'request-player', el('b', '', 'Replay'), progress, stepName, el('span', 'spacer'),
    previous, toggle, next, exit)
  const element = el('div', 'request-tools', bar, replay, player)
  player.hidden = element.hidden = true
  type Frame = { label: string; id?: string }
  let frames: Frame[] = []
  let cursor = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function showStep() {
    progress.textContent = (cursor + 1) + ' / ' + frames.length
    stepName.textContent = frames[cursor].label
    previous.disabled = cursor === 0
    next.disabled = cursor === frames.length - 1
    toggle.replaceChildren(icon(timer ? 'pause' : 'play'))
    toggle.dataset.tooltip = timer ? 'Pause request replay' : next.disabled ? 'Replay again' : 'Resume request replay'
    toggle.setAttribute('aria-label', toggle.dataset.tooltip)
    redraw()
  }
  function pause() {
    clearTimeout(timer)
    timer = undefined
  }
  function schedule() {
    pause()
    if (cursor < frames.length - 1) timer = setTimeout(() => { cursor++; schedule(); showStep() }, 780)
  }
  function move(delta: number) {
    pause()
    cursor += delta
    showStep()
  }
  function end() {
    pause()
    frames = []
    player.hidden = true
    bar.hidden = false
    replay.hidden = false
  }
  function play(request: WatchedRequest) {
    modal?.close()
    const index = indexFor(map)
    const name = (id: string) => readableName(index.byId.get(id)!)
    frames = [{ label: current.label || 'App preview' }]
    for (const id of request.initiators ?? []) frames.push({ id, label: 'Browser · ' + name(id) })
    frames.push({ label: route(request) })
    for (const step of request.steps) {
      if (step.kind === 'enter') frames.push({ id: step.id, label: 'Server · ' + name(step.id) })
      else frames.push({ id: databaseId, label: step.engine + ' · ' + step.operation +
        (step.failed ? ' · Failed' : '') })
    }
    if (request.truncated) frames.push({ label: 'Activity limit reached' })
    if (request.serverMs !== undefined) frames.push({ label: request.aborted ? 'Server disconnected' : 'Server sent response' })
    frames.push({ label: request.failed ? 'Request failed' : 'Browser received ' + status(request) + ' · ' + ms(request.elapsed!) })
    cursor = 0
    player.hidden = false
    bar.hidden = replay.hidden = true
    schedule()
    showStep()
  }
  const picker = el('select', 'request-picker')
  picker.setAttribute('aria-label', 'Request')
  picker.onchange = () => { selected = picker.selectedIndex; draw() }
  const outcome = el('small', 'flow-outcome')
  const playSelected = button('Replay request', () => play(current.requests[selected]), { icon: 'play' })
  const trail = el('ol', 'request-trail')

  function draw() {
    if (!modal) return
    const requests = current.requests
    selected = Math.min(selected, requests.length - 1)
    const request = requests[selected]
    const index = indexFor(map)
    outcome.textContent = status(request) + (request.elapsed === undefined ? '' : ' · ' + ms(request.elapsed))
    outcome.classList.toggle('failed', !!error(request))
    playSelected.disabled = request.elapsed === undefined
    picker.hidden = requests.length < 2
    if (picker.options.length !== requests.length) {
      picker.replaceChildren(...requests.map((r, i) => el('option', '', (i + 1) + ' · ' + route(r))))
    }
    picker.selectedIndex = selected
    const rows = []
    function row(type: string, glyph: string, title: string, note: string, time: string, id?: string) {
      const line = el('li', 'request-row ' + type)
      const control = id ? button('', () => {
        modal?.close()
        select(id)
      }, { className: 'request-event' }) : el('div', 'request-event')
      if (id) control.dataset.tooltip = 'Inspect ' + index.byId.get(id)!.label + ' on the map'
      control.append(el('span', 'request-icon', icon(glyph)), el('span', 'request-caption',
        el('strong', '', title), el('small', '', note)), el('span', 'request-time', time))
      if (id) control.append(icon('right'))
      line.append(control)
      return line
    }
    rows.push(row('client', 'preview', current.label || 'App preview', route(request), 'Browser'))
    for (const id of request.initiators ?? []) {
      const node = index.byId.get(id)!
      rows.push(row('client', 'function', readableName(node), node.detail, 'Caller', id))
    }
    if (request.received) rows.push(row('server', 'server', 'Server received request', 'Node.js HTTP', '0 ms'))
    for (const step of request.steps) {
      if (step.kind === 'enter') {
        const node = index.byId.get(step.id)!
        rows.push(row('server', 'function', readableName(node), node.detail, '+' + ms(step.at), node.id))
      } else {
        const fn = step.owner && index.byId.get(step.owner)
        const note = (fn ? readableName(fn) + ' · ' : '') + (step.failed ? 'Failed · ' : '') + 'Started at +' + ms(step.at)
        rows.push(row(step.failed ? 'error' : 'query', 'database', step.engine + ' · ' + step.operation,
          note, step.duration !== undefined ? ms(step.duration) : '—', step.owner))
      }
    }
    if (request.truncated) rows.push(row('error', 'info', 'Partial trace', 'Activity limit reached. Clear the map to start again.', ''))
    if (request.serverMs !== undefined) rows.push(row(request.aborted ? 'error' : 'server', 'server',
      request.aborted ? 'Server connection closed' : 'Server sent response', 'Time on server', ms(request.serverMs)))
    if (!request.received && request.elapsed !== undefined) {
      rows.push(row('error', 'info', 'No server activity received', 'The response may have come from a cache or another server.', ''))
    }
    rows.push(row(error(request) ? 'error' : 'client', 'preview',
      request.failed ? 'Request failed' : request.status ? 'Browser received ' + status(request) : 'Waiting for response',
      'Round trip', request.elapsed === undefined ? '—' : ms(request.elapsed)))
    trail.replaceChildren(...rows)
  }

  function open() {
    if (!current?.requests.length || modal?.open) return
    if (frames.length) { end(); redraw() }
    selected = current.requests.length - 1
    const panel = modal = el('dialog', 'chat-dialog request-dialog')
    panel.setAttribute('aria-label', 'Request flow')
    panel.setAttribute('closedby', 'any')
    panel.append(el('header', '', icon('network'), el('strong', '', 'Request flow'), outcome, el('span', 'spacer'), playSelected,
      button('Close', () => panel.close(), { icon: 'cross', only: true })), picker, trail,
      el('div', 'request-foot', button('Open in Evidence', () => { panel.close(); inspect(selected) },
        { icon: 'evidence', className: 'button' }), 'Server entries are relative to arrival. Database times measure driver calls.'))
    panel.onclose = () => { panel.remove(); if (panel === modal) modal = undefined }
    document.body.append(panel)
    draw()
    trail.scrollTop = 0
    panel.showModal()
  }

  function update(graph: Diagram, state: FunctionWatchState) {
    if (frames.length && state.paused !== current.paused) end()
    current = state
    map = graph
    const requests = state.requests
    const request = requests.at(-1)
    if (!request) { reset(); return }
    const key = JSON.stringify([state.label, requests])
    if (last === key) return
    if (frames.length) end()
    last = key
    element.hidden = false
    replay.disabled = request.elapsed === undefined
    const queries = request.steps.filter(step => step.kind === 'query')
    const server = request.steps.length - queries.length
    const result = status(request) + (request.elapsed === undefined ? '' : ' · ' + ms(request.elapsed))
    bar.dataset.tooltip = 'Inspect request flow · ' + route(request)
    bar.replaceChildren(el('span', 'request-route', icon('network'), el('bdi', '', route(request))),
      icon('right'), el('span', 'server', icon('server'), request.received ? server + ' calls' : 'Node'),
      icon('right'), el('span', 'query', icon('database'), queries.length + ' SQL'),
      icon('right'), el('span', error(request) ? 'error' : 'client', result),
      el('span', 'spacer'), requests.length > 1 ? el('b', '', '+' + (requests.length - 1)) : '', icon('list'))
    draw()
  }

  function reset() {
    if (frames.length) end()
    element.hidden = true
    last = ''
    modal?.close()
  }
  return { element, update, reset, open, active: () => frames[cursor]?.id ?? null }
}
