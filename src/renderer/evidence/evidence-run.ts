import type { Act, Report, Reveal } from '../../shared/bridge.js'
import type { Investigation, Trace } from '../../shared/workspace.js'
import type { CapturedEvent } from '../../shared/preview-tools.js'
import type { evidenceBrowser } from './evidence-browser.js'
import { button, el, empty, icon, paged } from '../dom.js'
import { picker } from '../menu.js'
import { sourceChip } from '../chat/markdown.js'
import { provenanceLabels } from './compare.js'
import { changeType, diffTable, payload, search } from './evidence-data.js'
import { stateChanges } from '../../shared/state-changes.js'

export interface Preferences {
  scope: 'step' | 'run'
  kind: string
  text: string
  browse?: boolean
  traceId?: string | null
}
interface RunOptions {
  preferences: Preferences
  act: Act
  reveal: Reveal
  report: Report
  redraw(browse?: boolean): void
  browse(...args: Parameters<ReturnType<typeof evidenceBrowser>['show']>): void
}

function changes(trace: Trace, index: number, preferences: Preferences, act: Act, redraw: () => void) {
  const scope = picker('Changes scope', [['step', 'This step'], ['run', 'Entire run']], preferences.scope,
    value => { preferences.scope = value; redraw() })
  const all = preferences.scope === 'run'
  const steps = trace.steps.flatMap((step, i) => all || i === index ? [{ step, i }] : [])
  const groups = steps.flatMap(({ step, i }) => stateChanges(step.before, step.after, 101).map(group => ({ ...group, step, i })))
  const limited = groups.some(group => group.rows.length > 100)
  const types = ['All', 'Modified', 'Added', 'Removed']
  const filter = picker('Change type', types.map(type => [type, type]), preferences.kind,
    value => { preferences.kind = value; draw() })
  const { element } = search('Filter changes', text => { preferences.text = text; draw() }, preferences.text)
  const cards = el('div', 'ev-stack')
  const summary = el('strong')
  function draw() {
    const text = preferences.text.trim().toLowerCase()
    const matches = groups.map(group => {
      const match = !text || [group.step.label, group.label, group.key].some(v => v?.toLowerCase().includes(text))
      const rows = group.rows.slice(0, 100).filter(row => (preferences.kind === 'All' || changeType(row) === preferences.kind) &&
        (match || JSON.stringify(row).toLowerCase().includes(text)))
      return { ...group, rows }
    }).filter(group => group.rows.length)
    const total = matches.reduce((n, group) => n + group.rows.length, 0)
    summary.textContent = total + (total === 1 ? ' change' : ' changes')
    cards.replaceChildren()
    if (matches.length) paged(cards, matches, group => {
      const head = el('header', 'ev-row', icon('database'), el('strong', '', group.label),
        group.key ? el('span', 'mono muted', group.key) : null)
      if (all) head.prepend(button((group.i + 1) + ' · ' + group.step.label, () => {
        preferences.scope = 'step'
        if (group.i === index) redraw()
        else act('step', { index: group.i })
      }, { icon: 'target', className: 'ev-step-jump' }))
      return el('section', 'ev-diff', head, diffTable(group.rows))
    })
    else cards.append(el('p', 'muted', groups.length ? 'No changes match these filters.' :
      steps.some(({ step }) => step.before !== undefined || step.after !== undefined) ?
        'State unchanged.' : 'No state was recorded for this selection.'))
  }
  draw()
  return el('section', 'ev-stack', el('div', 'ev-row', summary, el('span', 'spacer'), scope),
    groups.length ? el('div', 'ev-row', element, filter) : null,
    limited ? el('p', 'ev-warning', 'Results include the first 100 changes per record. See Payload for the full snapshots.') : null, cards)
}

function metadata(item: Partial<CapturedEvent>) {
  const { kind, path, method, status, control, error, duration } = item
  return Object.fromEntries(Object.entries({ kind, path, method, status, control, error, durationMs: duration }).filter(([, value]) => value != null))
}

export function runView(state: Investigation, { browse, act, reveal, report, redraw, preferences }: RunOptions) {
  const event = state.events.find(item => item.id === state.eventId)
  const trace = state.traces.find(item => item.id === state.traceId)
  const step = trace?.steps[state.step]
  const tab = state.evidence
  const trigger = state.nodeId === 'browser-action' && tab === 'payload' ? trace?.browserAction : null
  const runItems = [...state.traces].reverse().map(run => ({
    name: run.title, detail: run.status + ' · ' + run.steps.length + ' steps', glyph: 'activity',
    keywords: run.operation, open: () => act('trace', { id: run.id }),
  }))
  const events = state.events.map(item => ({
    name: item.label, detail: item.kind + (item.path ? ' · ' + item.path : ''), glyph: 'preview',
    selected: item.id === state.eventId, open: () => act('event-step', { id: item.id }),
  }))
  const openRun = picker('Recorded run', [['', 'Browse recordings'], ...state.traces.map<[string, string]>(run => [run.id, run.title])],
    event || !trace ? '' : trace.id, id => id ? act('trace', { id }) : redraw(true))
  if (!trace || event || trigger || preferences.browse) {
    if (events.length || runItems.length) browse('Recordings', [...runItems, ...events], 'Find a run or event')
    const item = event ?? trigger
    if (!item || preferences.browse) {
      if (runItems.length || events.length) return el('article', 'ev-article', el('h3', 'ev-heading', 'Recorded activity'),
        el('p', 'muted', 'Choose a run to follow its steps or inspect an individual browser event.'),
        [...runItems, ...events].slice(0, 5).map(row => button(row.name, row.open, { icon: row.glyph, className: 'ev-launch' })))
      return empty('record', 'Capture an interaction', 'Record events in App preview or import a trace to inspect steps, inputs and state.',
        button('Open App preview', () => reveal('preview'), { icon: 'preview', className: 'button' }))
    }
    return el('article', 'ev-article', runItems.length ? openRun : null,
      el('span', 'badge observed', 'Observed browser event'), el('h3', 'ev-heading', item.label),
      payload('Metadata', metadata(item), report),
      event ? button('Trace this event in code', () => document.dispatchEvent(new CustomEvent('ask-event', { detail: event })),
        { icon: 'chat', className: 'button' }) : null)
  }
  browse('Run steps', trace.steps.map((item, i) => ({
    name: item.label, detail: item.branch ?? item.source?.path.split('/').at(-1) ?? item.stage ?? '', glyph: item.stage || 'activity',
    selected: state.step === i, tag: String(i + 1), keywords: [item.detail, item.source?.path].join(' '), open: () => act('step', { index: i }),
  })), 'Find a step')
  const status = trace.status === 'recording' ? 'Recording' : trace.status === 'incomplete' ? 'Incomplete' : trace.outcome
  const article = el('article', 'ev-article', el('div', 'ev-row', openRun, el('span', 'spacer'),
    button('Show run on map', async () => { await act('step', { index: state.step }); reveal('map') }, { icon: 'map', only: true })),
    el('div', 'ev-row ev-context', el('span', 'badge ' + trace.provenance, provenanceLabels[trace.provenance]),
      status || '', trace.browserAction ? el('span', 'muted ev-truncate', trace.browserAction.label + ' · ' + trace.browserAction.path) : null))
  if (!step) {
    article.append(el('p', 'muted', 'No steps received yet.'))
    return article
  }
  const slider = el('input', 'trace-scrub')
  Object.assign(slider, { type: 'range', min: 0, max: trace.steps.length - 1, value: state.step })
  slider.setAttribute('aria-label', 'Scrub trace')
  slider.onchange = () => act('step', { index: Number(slider.value) })
  const controls = el('div', 'ev-row ev-playback',
    button('Previous step', () => act('step', { index: state.step - 1 }), { icon: 'left', only: true, disabled: state.step === 0 }),
    button(state.playing ? 'Pause trace' : 'Play trace', () => act('play'),
      { icon: state.playing ? 'pause' : 'play', only: true, disabled: trace.status === 'recording' }),
    button('Next step', () => act('step', { index: state.step + 1 }), { icon: 'right', only: true, disabled: state.step === trace.steps.length - 1 }),
    slider, el('span', 'ev-count', (state.step + 1) + ' / ' + trace.steps.length))
  article.append(controls, el('h3', 'ev-heading', step.label))
  if (step.detail) article.append(el('p', 'muted', step.detail))
  if (step.branch || step.source) article.append(el('div', 'ev-row', step.branch ? el('span', 'ev-branch', icon('branch'), step.branch) : null,
    step.source ? sourceChip(step.source, () => act('open-source', { reference: step.source! })) : null))
  if (tab !== 'state-changes') {
    if (step.input !== undefined || step.output !== undefined) article.append(el('div', 'payload-grid',
      payload('Input', step.input, report), payload('Output', step.output, report)))
    else article.append(el('p', 'muted', 'No payload values were supplied for this step.'))
  }
  if (tab === 'state-changes') article.append(changes(trace, state.step, preferences, act, redraw))
  else if (tab === 'run') {
    const groups = stateChanges(step.before, step.after)
    if (groups.length) article.append(el('div', 'ev-row', el('strong', '', 'State changes'), el('span', 'spacer'),
      button('View changes', () => act('evidence', { tab: 'state-changes' }), { icon: 'compare' })),
      ...groups.slice(0, 3).map(group => el('section', 'ev-diff', el('header', '', group.label), diffTable(group.rows.slice(0, 5)))),
      ...(groups.length > 3 || groups.some(g => g.rows.length > 5) ? [el('p', 'muted', 'Showing a preview. Open Changes for all fields.')] : []))
    else if (step.before !== undefined) article.append(el('p', 'muted', 'State unchanged.'))
  } else {
    for (const [label, value] of [['Before', step.before], ['After', step.after]] as const) {
      const section = payload(label, value, report)
      if (section) article.append(section)
    }
  }
  return article
}
