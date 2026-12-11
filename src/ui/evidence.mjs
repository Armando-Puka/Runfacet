import { button, el, empty, picker } from './dom.mjs'
import { sourceChip } from './markdown.mjs'
import { comparisonDock, diffTable, payload, provenanceLabels } from './compare.mjs'
import { diffValues } from '../run-comparison.mjs'

function codeTokens(line) {
  const pattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\/\/.*$|# .*$)|\b(const|let|async|await|new|return|function|import|from|export|if|else|class|true|false|null|undefined|type|interface|throws|throw|def|for|in)\b|\b(\d+(?:\.\d+)?)\b/g
  const tokens = []
  let last = 0
  for (const match of line.matchAll(pattern)) {
    tokens.push(line.slice(last, match.index), el('span', match[1] ? 'syntax-string' :
      match[2] ? 'syntax-comment' : match[3] ? 'syntax-keyword' : 'syntax-number', match[0]))
    last = match.index + match[0].length
  }
  tokens.push(line.slice(last) || ' ')
  return tokens
}

function codeblock(source) {
  return el('div', 'code-wrap', el('div', 'code-title mono', source.path,
    el('span', 'spacer'), 'L' + source.first + '–' + source.last),
    el('pre', 'code', source.lines.map((line, index) => {
      const number = index + source.offset + 1
      return el('div', 'code-line' + (number >= source.first && number <= source.last ? ' cited' : ''),
        el('span', 'line-number', String(number)), el('code', '', codeTokens(line)))
    })))
}

export function evidenceDock(body, api, act) {
  let selectedPath
  let sequence = 0
  let model
  function render(state) {
    const scroll = model?.evidence === state.evidence ? body.querySelector('.evidence-scroll')?.scrollTop ?? 0 : 0
    model = state
    const currentRender = ++sequence
    const viewport = el('div', 'evidence-scroll')
    const tabs = el('div', 'toolbar tabs',
      ...[['source', 'Source'], ['changes', state.repo.kind === 'pull' ? 'PR changes' : state.repo.kind === 'experiment' ? 'Experiment changes' : 'Git changes'], ['run', 'Run evidence'], ['compare', 'Compare']]
        .map(([id, label]) => button(label, () => act('evidence', { tab: id }),
          { className: state.evidence === id ? 'tab active' : 'tab' })),
      el('span', 'spacer'), button('Import trace', () => act('import'), { icon: 'open' }))
    body.replaceChildren(tabs, viewport)
    const restoreScroll = () => { if (sequence === currentRender) viewport.scrollTop = scroll }
    requestAnimationFrame(restoreScroll)
    const replace = children => {
      if (sequence !== currentRender) return
      viewport.replaceChildren(children)
      restoreScroll()
    }
    const showError = error => replace(el('p', 'error-block', error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')))
    if (state.evidence === 'source') {
      if (state.directory) {
        const folder = state.directory
        viewport.append(el('div', 'code-title mono', folder.path), el('div', 'source-directory', folder.entries.map(entry =>
          sourceChip(entry, () => api.openLink(entry.path.split('/').map(encodeURIComponent).join('/')).catch(showError)))))
        if (!folder.entries.length) viewport.append(el('p', 'muted pad', 'This folder has no viewable entries.'))
      } else if (!state.source) viewport.append(empty('evidence', 'Source linked to the map',
        'Select a node to see the exact lines.'))
      else {
        viewport.append(el('p', 'muted pad', 'Reading cited lines…'))
        api.source(state.source).then(source => replace(codeblock(source)), showError)
      }
      return
    }
    if (state.evidence === 'changes') {
      viewport.append(el('p', 'muted pad', 'Reading Git changes…'))
      api.changes().then(async ({ paths }) => {
        if (!paths.length) return empty('evidence', 'No changed files', state.repo.kind === 'remote' ?
          'This workspace is a snapshot of the remote default branch.' : 'There are no changes to display for this checkout.')
        if (!paths.includes(selectedPath)) selectedPath = paths[0]
        const path = selectedPath
        const choice = picker('Changed file', paths.map(value => [value, value]), path, next => {
          selectedPath = next
          render(model)
        })
        const header = el('div', 'changes-heading', choice, el('span', 'muted mono',
          state.repo.base ? state.repo.base.slice(0, 7) + ' → ' + state.repo.revision.slice(0, 7) : 'Working tree'))
        const change = await api.changes(path)
        if (change.note) return el('div', '', header, el('p', 'muted pad', change.note),
          button('Open source', () => act('open-source', { reference: change.reference }), { className: 'button' }))
        return el('div', '', header, el('pre', 'code patch', change.patch.split('\n').map(line =>
          el('div', line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') ? 'patch-header' :
            line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '', line || ' '))))
      }).then(replace, showError)
      return
    }
    if (state.evidence === 'compare') {
      viewport.append(comparisonDock(state, act))
      return
    }
    const event = state.events.find(item => item.id === state.eventId)
    const trace = state.traces.find(item => item.id === state.traceId)
    if (!event && !trace) {
      viewport.append(empty('record', 'Inspect a run', 'Select a captured browser event or import a trace with inputs, outputs, and state changes.'))
      return
    }
    const controls = el('div', 'run-controls',
      state.traces.length ? picker('Recorded run', [['', 'Select run'], ...state.traces.map(item => [item.id, item.title])],
        event ? '' : trace?.id, id => act('trace', { id })) : null)
    if (event) {
      const { kind, path, method, status, control, error } = event
      viewport.append(el('article', 'run-body', controls, el('span', 'badge observed', 'Observed browser event'),
        el('h3', '', event.label), payload('Metadata', Object.fromEntries(Object.entries({ kind, path, method, status, control, error })
          .filter(([, value]) => value !== undefined && value !== null))),
        button('Trace this event in code', () => document.dispatchEvent(new CustomEvent('ask-event', { detail: event })),
          { icon: 'chat', className: 'button' })))
      return
    }
    const step = trace.steps[state.step]
    const status = trace.status === 'recording' ? 'Recording' : trace.status === 'incomplete' ? 'Incomplete' : trace.outcome
    const anchor = trace.browserAction ? el('span', 'muted trace-action', trace.browserAction.label + ' · ' + trace.browserAction.path) : null
    if (!step) {
      viewport.append(el('article', 'run-body', controls, anchor, el('p', 'muted', status ?? 'Waiting for steps…')))
      return
    }
    const slider = el('input', 'trace-scrub')
    Object.assign(slider, { type: 'range', min: 0, max: trace.steps.length - 1, value: state.step })
    slider.setAttribute('aria-label', 'Scrub trace')
    slider.onchange = () => act('step', { index: Number(slider.value) })
    const navigation = el('div', 'toolbar trace-nav',
      button('Previous step', () => act('step', { index: state.step - 1 }), { icon: 'back', only: true, disabled: state.step === 0 }),
      button(state.playing ? 'Pause trace' : 'Play trace', () => act('play'),
        { icon: state.playing ? 'pause' : 'play', only: true, disabled: trace.status === 'recording' }),
      picker('Trace step', trace.steps.map((item, index) => [String(index), (index + 1) + '. ' + item.label]),
        String(state.step), index => act('step', { index: Number(index) })),
      button('Next step', () => act('step', { index: state.step + 1 }), { icon: 'arrow', only: true, disabled: state.step === trace.steps.length - 1 }))
    const changed = diffValues(step.before, step.after)
    viewport.append(el('article', 'run-body', controls,
      el('div', 'run-provenance', el('span', 'badge ' + trace.provenance, provenanceLabels[trace.provenance]), status ?? '', anchor),
      navigation, slider, el('h3', '', step.label), step.detail ? el('p', 'muted', step.detail) : null,
      step.source ? sourceChip(step.source, () => act('evidence', { tab: 'source' })) : null,
      el('div', 'payload-grid', payload('Input', step.input), payload('Output', step.output)),
      changed.length ? diffTable(changed) : step.before !== undefined ? el('p', 'muted', 'State unchanged.') : null))
  }
  return { render }
}
