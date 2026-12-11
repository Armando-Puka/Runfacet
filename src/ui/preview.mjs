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
  const stream = el('div', 'stream')
  const capture = el('div', 'toolbar capture-bar')
  const stateEmpty = empty('preview', 'Connect a running application', 'Start its development server, then enter its local URL.')
  area.append(stateEmpty, guest)
  body.append(form, area, capture, stream)
  let current, bounds, active = true
  function updateBounds() {
    if (!active || !current?.preview || !guest.isConnected) return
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
    current = state
    stateEmpty.hidden = Boolean(state.preview)
    guest.hidden = !state.preview
    reload.disabled = disconnect.disabled = !state.preview
    capture.replaceChildren(button(state.capture ? 'Recording' : 'Record events', () => act('capture'),
      { icon: 'record', className: state.capture ? 'recording' : 'button', disabled: !state.preview }),
    el('span', 'muted', state.events.length ? String(state.events.length) + ' captured' : 'Clicks and HTTP metadata'),
    el('span', 'spacer'), state.events.length ? button('Clear', () => act('clear-events')) : '')
    stream.hidden = !state.events.length
    stream.replaceChildren(...state.events.map(event => {
      const row = button('', () => act('event', { id: event.id }),
        { className: 'event-row' + (event.id === state.eventId ? ' active' : '') })
      row.append(el('span', 'event-kind mono', event.kind), el('span', 'event-label', event.label),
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
