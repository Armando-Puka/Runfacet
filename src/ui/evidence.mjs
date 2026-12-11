import { button, el, empty, picker } from './dom.mjs'
import { sourceChip } from './markdown.mjs'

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

function json(value) {
  return JSON.stringify(value, null, 2)
}

function payload(label, value) {
  return value === undefined ? null : el('section', 'payload', el('h3', '', label), el('pre', '', json(value)))
}

function display(value) { return value === undefined ? '—' : json(value) }

function differences(before, after, path = '$', output = []) {
  if (output.length >= 140 || json(before) === json(after)) return output
  const isRecord = item => item !== null && typeof item === 'object'
  if (isRecord(before) && isRecord(after) && Array.isArray(before) === Array.isArray(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      differences(before[key], after[key], path + '[' + JSON.stringify(key) + ']', output)
    }
  } else output.push([path, before, after])
  return output
}

function diffTable(step) {
  if (step.before === undefined && step.after === undefined) return null
  const rows = differences(step.before, step.after)
  if (!rows.length) return el('p', 'muted', 'State unchanged.')
  return el('table', 'diff-table',
    el('thead', '', el('tr', '', ['Field', 'Before', 'After'].map(name => el('th', '', name)))),
    el('tbody', '', rows.map(([path, previous, next]) => el('tr', '',
      el('td', 'mono', path), el('td', 'removed mono', display(previous)), el('td', 'added mono', display(next))))))
}

export function evidenceDock(body, api, act) {
  let selectedPath
  let sequence = 0
  let model
  function render(state) {
    model = state
    const currentRender = ++sequence
    const viewport = el('div', 'evidence-scroll')
    const tabs = el('div', 'toolbar tabs',
      ...[['source', 'Source'], ['changes', state.repo.kind === 'pull' ? 'PR changes' : state.repo.kind === 'experiment' ? 'Experiment changes' : 'Git changes'], ['run', 'Run evidence']]
        .map(([id, label]) => button(label, () => act('evidence', { tab: id }),
          { className: state.evidence === id ? 'tab active' : 'tab' })),
      el('span', 'spacer'), button('Import trace', () => act('import'), { icon: 'open' }))
    body.replaceChildren(tabs, viewport)
    const replace = children => { if (sequence === currentRender) viewport.replaceChildren(children) }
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
    const event = state.events.find(item => item.id === state.eventId)
    const trace = state.traces.find(item => item.id === state.traceId)
    if (!event && !trace) {
      viewport.append(empty('record', 'Inspect a run', 'Select a captured browser event or import a trace with inputs, outputs, and state changes.'))
      return
    }
    const controls = el('div', 'run-controls',
      state.traces.length ? picker('Imported trace', [['', 'Select trace'], ...state.traces.map(item => [item.id, item.title])],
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
    const navigation = el('div', 'toolbar trace-nav',
      button('Previous step', () => act('step', { index: state.step - 1 }), { icon: 'back', only: true, disabled: state.step === 0 }),
      picker('Trace step', trace.steps.map((item, index) => [String(index), (index + 1) + '. ' + item.label]),
        String(state.step), index => act('step', { index: Number(index) })),
      button('Next step', () => act('step', { index: state.step + 1 }), { icon: 'arrow', only: true, disabled: state.step === trace.steps.length - 1 }))
    const labels = { observed: 'Reported observation', inferred: 'Source inferred', hypothetical: 'Hypothetical' }
    viewport.append(el('article', 'run-body', controls, el('span', 'badge ' + trace.provenance, labels[trace.provenance]),
      navigation, el('h3', '', step.label), step.detail ? el('p', 'muted', step.detail) : null,
      step.source ? button(step.source.path + ':' + step.source.start, () => act('evidence', { tab: 'source' }),
        { icon: 'evidence' }) : null,
      el('div', 'payload-grid', payload('Input', step.input), payload('Output', step.output)), diffTable(step)))
  }
  return { render }
}
