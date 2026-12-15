import { failedEvent, filterEvents } from '../../shared/preview-tools.js'
import { button, el, icon } from '../dom.js'
import { picker } from '../menu.js'
import { playbackControls, stages, stepStage } from '../timeline.js'
import type { Investigation as State } from '../../shared/workspace.js'
import type { Act } from '../../shared/bridge.js'

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

export function previewActivity(panel: HTMLElement, act: Act) {
  let state: State
  let open = false
  let compact = panel.clientHeight <= 320
  let mode = 'events'
  let group = 'all'
  const toggle = button('', () => {
    open = !open
    if (open) select(state.events.length || state.capture || !state.traces.length ? 'events' : 'runs')
    else draw()
  }, { className: 'pv-toggle' })
  toggle.setAttribute('aria-label', 'Preview activity')
  toggle.dataset.tooltip = 'Browse captured events and recorded runs'
  const events = button('Events', () => select('events'), { className: 'pv-mode' })
  const runs = button('Runs', () => select('runs'), { className: 'pv-mode' })
  const field = el('input')
  field.type = 'search'
  field.spellcheck = false
  field.oninput = () => list(false)
  const search = el('label', 'pv-search', icon('search'), field)
  const filter = picker('Filter events', [['all', 'All events'], ['actions', 'Actions'], ['network', 'Network'], ['errors', 'Errors']],
    group, (value: string) => { group = value; list(false) })
  const clear = button('Clear events', () => act('clear-events'), { icon: 'trash', only: true })
  const rows = el('div', 'pv-events')
  const drawer = el('section', 'pv-activity', el('header', '', events, runs, search, filter, clear), rows)
  drawer.setAttribute('aria-label', 'Preview activity')
  drawer.onkeydown = event => {
    if (event.key === 'Escape' && !field.value) { open = false; draw(); toggle.focus() }
  }
  function select(next: string) {
    if (next !== mode) field.value = ''
    mode = next
    rows.scrollTop = 0
    draw()
  }
  function list(preserve: boolean) {
    const scroll = preserve ? rows.scrollTop : 0
    const linked = new Map(state.traces.filter(item => item.browserAction).map(item => [item.browserAction!.id, item]))
    const query = field.value.trim().toLowerCase()
    if (mode === 'runs') {
      const traces = state.traces.filter(item => [item.title, item.outcome, item.status].some(v => v?.toLowerCase().includes(query)))
      rows.replaceChildren(...traces.reverse().map(trace => {
        const inspect = button('', () => act('trace', { id: trace.id }), { className: 'pv-run' })
        inspect.append(icon('activity'), el('span', 'pv-clip', trace.title),
          el('small', '', trace.steps.length + (trace.steps.length === 1 ? ' step' : ' steps')),
          el('span', 'pv-clip muted', trace.outcome ?? trace.status))
        inspect.dataset.tooltip = 'Inspect ' + trace.title + ' in Evidence'
        return el('div', 'pv-run-row', inspect, button('Replay ' + trace.title, () => act('preview-replay', { id: trace.id }),
          { icon: 'play', only: true, disabled: trace.status === 'recording' || !trace.steps.length }))
      }))
    } else {
      rows.replaceChildren(...filterEvents(state.events, group, query).map(item => {
        const trace = item.actionId && linked.get(item.actionId)
        const row = button('', () => act('event', { id: item.id }), { className: 'event-row' })
        const kind = trace ? 'trace' : item.kind
        row.classList.toggle('failed', failedEvent(item))
        if (state.eventId === item.id || trace && !state.eventId && trace.id === state.traceId) row.setAttribute('aria-current', 'true')
        row.dataset.tooltip = (trace ? 'Open linked run' : 'Inspect event') + ' · ' + item.label
        row.append(el('time', '', clock.format(item.at)), el('span', 'pv-kind ' + kind, icon(trace ? 'activity' :
          item.kind === 'http' ? 'network' : item.kind === 'click' ? 'cursor' : 'edit'), kind),
        el('span', 'pv-clip', item.label), item.duration !== undefined ? el('small', '', item.duration + ' ms') : '',
        item.status || item.error ? el('b', '', item.error ? 'Failed' : String(item.status)) : '', icon('right'))
        return row
      }))
    }
    if (!rows.childElementCount) {
      const message = mode === 'runs' && !state.traces.length ? 'Runs appear when the app reports a trace or you import one.' :
        mode === 'events' && !state.events.length ? (state.capture ?
          'Interact with the app to record clicks, changes and network activity.' : 'Start recording to capture browser events.') :
          'No matches. Try a different search or filter.'
      rows.append(el('p', 'muted', message))
    }
    rows.scrollTop = scroll
  }

  function draw() {
    toggle.setAttribute('aria-expanded', String(open))
    const count = open && mode === 'runs' ? state.traces.length : state.events.length || state.traces.length
    toggle.replaceChildren(icon('list'), el('span', 'pv-caption', 'Activity'), count ? el('b', '', String(count)) : '', icon(open ? 'down' : 'up'))
    drawer.hidden = !open || state.replay
    if (drawer.hidden) return
    events.setAttribute('aria-pressed', String(mode === 'events'))
    runs.setAttribute('aria-pressed', String(mode === 'runs'))
    filter.hidden = clear.hidden = mode !== 'events'
    clear.disabled = !state.events.length
    field.placeholder = mode === 'runs' ? 'Search runs' : 'Search events'
    field.setAttribute('aria-label', field.placeholder)
    list(true)
  }

  const resize = new ResizeObserver(() => {
    if (!panel.clientHeight) return
    const small = panel.clientHeight <= 320
    if (small && !compact && open) {
      open = false
      draw()
    }
    compact = small
  })
  resize.observe(panel)

  function update(next: State) {
    if (!next.preview && (state?.preview || (!next.events.length && !next.traces.length))) open = false
    if (next.capture && !state?.capture) {
      open = panel.clientHeight > 320
      mode = 'events'
      field.value = ''
    }
    state = next
    draw()
  }
  return { drawer, toggle, update, dispose: () => resize.disconnect() }
}

export function replayView(state: State, act: Act) {
  const trace = state.traces.find(item => item.id === state.traceId)
  const event = state.events.find(item => item.id === state.eventId)
  const step = event ? undefined : trace?.steps[state.step]
  const frame = step?.checkpoint
  const index = event ? state.events.length - 1 - state.events.indexOf(event) : state.step
  const total = event ? state.events.length : trace?.steps.length ?? 0
  const seek = (i: number) => event ? act('event-step', { id: state.events[total - 1 - i]?.id }) : act('step', { index: i })
  const range = el('input')
  Object.assign(range, { type: 'range', min: 0, max: Math.max(0, total - 1), value: index, disabled: total <= 1 })
  range.setAttribute('aria-label', 'Replay position')
  range.onchange = () => seek(range.valueAsNumber)
  const transport = el('div', 'pv-transport', playbackControls(state, act), range,
    el('span', '', total ? (index + 1) + ' / ' + total : '—'))
  const origin = event ? 'Browser event' : trace?.provenance === 'hypothetical' ? 'Hypothetical' :
    trace?.provenance === 'inferred' ? 'Source inferred' : 'Reported run'
  const content = el('article', 'pv-play-card',
    el('div', 'pv-play-label', icon('history'), origin, el('span', 'spacer'), event ? clock.format(event.at) : trace?.title),
    el('h3', '', step?.label ?? event?.label ?? 'Replay unavailable'),
    step?.detail ? el('p', 'muted', step.detail) : null,
    frame ? el('section', 'checkpoint', el('strong', '', frame.title),
      el('dl', '', frame.fields.flatMap(field => [el('dt', '', field.label), el('dd', '', field.value)])),
      frame.message ? el('p', '', frame.message) : null) :
      el('p', 'pv-play-note', event ? [event.kind, event.path, event.status, event.error].filter(Boolean).join(' · ') :
        'This step has no screen checkpoint. Inspect the recorded values in Evidence.'),
    el('footer', '', step?.branch ? el('span', '', icon('branch'), step.branch) : null,
      button('Open in Evidence', () => act('evidence', { tab: event ? 'payload' : 'run' }), { icon: 'evidence', className: 'button' })))
  const sequence = el('div', 'pv-sequence')
  if (step && trace) {
    trace.steps.forEach((item, i) => {
      const stage = stepStage(item) as keyof typeof stages
      const control = button('', () => seek(i), { className: 'pv-step' })
      control.append(el('small', '', String(i + 1).padStart(2, '0')), el('span', 'pv-clip', item.label),
        el('span', 'stage-tag ' + stage, stages[stage]))
      if (index === i) control.setAttribute('aria-current', 'step')
      sequence.append(control)
    })
    requestAnimationFrame(() => sequence.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  } else sequence.hidden = true
  return el('section', 'replay-preview', el('header', '', icon('history'), el('strong', '', 'Replay'),
    el('span', 'spacer'), button(state.preview ? 'Return to live app' : 'Exit replay', () => act('replay', { active: false }),
      { icon: 'preview', className: 'button' })),
    el('div', 'pv-play-layout', sequence, el('div', 'pv-play-main', content)), transport)
}
