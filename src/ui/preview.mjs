import { button, el, empty } from './dom.mjs'

export function previewDock(body, api, act) {
  const address = el('input', 'address mono')
  address.type = 'url'
  address.placeholder = 'http://localhost:3000'
  address.setAttribute('aria-label', 'Local application URL')
  address.required = true
  const connect = button('Connect', null, { type: 'submit', className: 'button' })
  const reload = button('Reload app', () => act('reload'), { icon: 'reload', only: true })
  const disconnect = button('Disconnect app', () => act('disconnect'), { icon: 'cross', only: true })
  const form = el('form', 'toolbar address-bar', reload, address, connect, disconnect)
  form.onsubmit = async event => {
    event.preventDefault()
    connect.disabled = true
    connect.textContent = 'Connecting…'
    try { await act('attach', { url: address.value }) }
    finally { connect.disabled = false; connect.textContent = 'Connect' }
  }
  const area = el('div', 'preview-area')
  const guest = el('div', 'guest')
  const replay = el('div', 'replay-preview')
  replay.hidden = true
  const stream = el('div', 'stream')
  const capture = el('div', 'toolbar capture-bar')
  const stateEmpty = empty('preview', 'Connect a running application', 'Start its development server, then enter its local URL.')
  area.append(stateEmpty, guest, replay)
  body.append(form, area, capture, stream)
  let current, bounds, active = true
  function updateBounds() {
    if (!active || !current?.preview || current.replay || !guest.isConnected) return
    const { x, y, width, height } = guest.getBoundingClientRect()
    const rect = { x, y, width, height }
    const key = JSON.stringify(rect)
    if (bounds === key) return
    bounds = key
    void api.previewBounds(rect).catch(() => {})
  }
  const observer = new ResizeObserver(updateBounds)
  observer.observe(body)
  observer.observe(guest)
  function render(state) {
    if (current?.preview !== state.preview) {
      bounds = undefined
      if (state.preview) address.value = state.preview
    }
    if (current?.replay !== state.replay) {
      bounds = undefined
      if (state.replay) void api.previewBounds(null).catch(() => {})
    }
    current = state
    const trace = state.traces.find(item => item.id === state.traceId)
    const step = trace?.steps[state.step]
    stateEmpty.hidden = Boolean(state.preview || state.replay)
    guest.hidden = !state.preview || state.replay
    replay.hidden = !state.replay
    if (state.replay) {
      const frame = step?.checkpoint
      replay.replaceChildren(el('div', 'toolbar replay-banner',
        el('span', 'badge ' + (trace?.provenance ?? 'inferred'), 'Replay · Step ' + (state.step + 1)),
        el('span', 'spacer'), button('Return to live app', () => act('replay', { active: false }), { icon: 'preview' })),
        frame ? el('article', 'checkpoint', el('h3', '', frame.title),
          el('dl', '', frame.fields.flatMap(field => [el('dt', '', field.label), el('dd', '', field.value)])),
          frame.message ? el('p', 'muted', frame.message) : null) :
          empty('history', 'No screen checkpoint for this step', step?.label))
    }
    reload.disabled = disconnect.disabled = !state.preview
    const completed = state.traces.filter(item => item.status === 'complete')
    capture.replaceChildren(button(state.capture ? 'Recording' : 'Record events', () => act('capture'),
      { icon: 'record', className: state.capture ? 'recording' : 'button', disabled: !state.preview }),
    el('span', 'muted', state.traces.length ? state.traces.length + ' runs' :
      state.events.length ? String(state.events.length) + ' events' : 'Browser events'),
    el('span', 'spacer'),
    completed.length >= 2 && !state.replay ? button('Compare runs', () => act('evidence', { tab: 'compare' }), { icon: 'compare' }) : '',
    step && !state.replay ? button('Replay preview', () => act('replay', { active: true }), { icon: 'history' }) : '',
    state.events.length ? button('Clear', () => act('clear-events')) : '')
    stream.hidden = !state.events.length
    stream.replaceChildren(...state.events.map(event => {
      const row = button('', () => act('event', { id: event.id }),
        { className: 'event-row' + (event.id === state.eventId ? ' active' : '') })
      const linked = event.actionId && state.traces.some(trace => trace.browserAction?.id === event.actionId)
      row.append(el('span', 'event-kind mono', linked ? 'trace' : event.kind), el('span', 'event-label', event.label),
        event.status ? el('span', 'mono', String(event.status)) : '')
      return row
    }))
    requestAnimationFrame(updateBounds)
  }
  return {
    render,
    dispose() {
      active = false
      observer.disconnect()
      void api.previewBounds(null).catch(() => {})
    },
  }
}
