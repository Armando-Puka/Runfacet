import type { Stage, MapState } from '../shared/map-types.js'
import type { Step } from '../shared/workspace.js'
import type { Act } from '../shared/bridge.js'
import { button, el } from './dom.js'

export const stages = {
  interface: 'UI', entry: 'API', logic: 'Rules', integration: 'Context', data: 'Data', result: 'Result',
}

export function stepStage(step: Step): Stage {
  return step.stage ?? (step.after !== undefined ? 'data' : step.branch ? 'logic' : 'entry')
}

export function playbackControls(state: MapState, act: Act) {
  const trace = state.traces.find(item => item.id === state.traceId)
  if (state.eventId) {
    const index = state.events.findIndex(event => event.id === state.eventId)
    const seek = (offset: number) => act('event-step', { id: state.events[index + offset]?.id })
    return [
      button('Previous event', () => seek(1), { icon: 'back', only: true, disabled: index < 0 || index >= state.events.length - 1 }),
      button(state.playing ? 'Pause events' : 'Play events', () => act('play'),
        { icon: state.playing ? 'pause' : 'play', only: true, disabled: state.events.length < 2 }),
      button('Next event', () => seek(-1), { icon: 'arrow', only: true, disabled: index <= 0 }),
    ]
  }
  if (!trace?.steps.length) return []
  return [
    button('Previous step', () => act('step', { index: state.step - 1 }),
      { icon: 'back', only: true, disabled: state.step === 0 }),
    button(state.playing ? 'Pause trace' : 'Play trace', () => act('play'),
      { icon: state.playing ? 'pause' : 'play', only: true, disabled: trace.status === 'recording' }),
    button('Next step', () => act('step', { index: state.step + 1 }),
      { icon: 'arrow', only: true, disabled: state.step === trace.steps.length - 1 }),
  ]
}

export function liveButton(state: MapState, act: Act) {
  const control = button(state.following ? 'Live' : 'Resume live', () => act('follow', { active: !state.following }),
    { icon: state.following ? 'activity' : 'play', className: 'button follow-toggle' })
  control.dataset.tooltip = state.following ? 'Pause live following' : 'Follow new app interactions'
  control.setAttribute('aria-pressed', String(state.following))
  return control
}

export function timeline(state: MapState, act: Act, expanded: boolean, toggle: () => void) {
  const trace = state.traces.find(item => item.id === state.traceId)
  const event = state.events.find(item => item.id === state.eventId)
  const current = event?.label ?? trace?.steps[state.step]?.label
  const count = !event && trace?.steps.length ? (state.step + 1) + ' / ' + trace.steps.length : null
  const events = button('Events & steps', toggle, { icon: 'history', className: 'button' })
  events.setAttribute('aria-expanded', String(expanded))
  const bar = el('div', 'toolbar timeline-bar', el('strong', 'timeline-current', current ?? 'Execution timeline'),
    count && el('span', 'muted mono', count), el('span', 'spacer'), playbackControls(state, act), events)
  if (!expanded) return bar
  const linked = new Set(state.traces.map(item => item.browserAction?.id).filter(Boolean))
  const history = state.events.slice(0, 30)
  const rows = history.map(item => {
    const control = button(item.label, () => act('event', { id: item.id }),
      { className: 'timeline-event' + (item.id === state.eventId || item.actionId && trace?.browserAction?.id === item.actionId ? ' active' : ''),
        icon: item.actionId && linked.has(item.actionId) ? 'activity' : item.kind === 'http' ? 'entry' : 'preview' })
    control.title = item.label
    return control
  })
  const covered = new Set(history.map(item => item.actionId).filter(Boolean))
  const actionCounts = new Map<string, number>()
  for (const run of state.traces) {
    const id = run.browserAction?.id
    if (id) actionCounts.set(id, (actionCounts.get(id) ?? 0) + 1)
  }
  for (const run of state.traces.slice().reverse().filter(item =>
    !item.browserAction || !covered.has(item.browserAction.id) || (actionCounts.get(item.browserAction.id) ?? 0) > 1)) {
    rows.push(button(run.title, () => act('trace', { id: run.id }),
      { className: 'timeline-event' + (run.id === state.traceId && !event ? ' active' : ''), icon: 'activity' }))
  }
  const steps = !event && trace?.steps.length ? el('ol', 'timeline-steps', trace.steps.map((step, index) => {
    const stage = stepStage(step)
    const active = index === state.step
    const control = button('', () => act('step', { index }), { className: 'timeline-step' + (active ? ' active' : '') })
    control.append(el('span', 'stage-tag ' + stage, stages[stage]), el('span', '', step.label))
    if (active) control.setAttribute('aria-current', 'step')
    return el('li', '', control)
  })) : null
  return el('section', 'trace-timeline', bar, rows.length ? el('div', 'timeline-events', rows) :
    el('p', 'muted pad', 'Record a browser interaction or import a run to see its steps here.'), steps)
}
