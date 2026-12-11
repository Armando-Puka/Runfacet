import { button, el, empty, picker } from './dom.mjs'
import { alignRuns, diffValues, finalState, preferredPair } from '../run-comparison.mjs'
import { sourceChip } from './markdown.mjs'

export const provenanceLabels = { observed: 'Reported observation', inferred: 'Source inferred', hypothetical: 'Hypothetical' }

function display(value) {
  return value === undefined ? '—' : JSON.stringify(value, null, 2)
}

export function diffTable(rows, columns = ['Before', 'After']) {
  return el('table', 'diff-table',
    el('thead', '', el('tr', '', ['Field', ...columns].map(name => el('th', '', name)))),
    el('tbody', '', rows.map(([path, previous, next]) => el('tr', '',
      el('td', 'mono', path), el('td', 'removed mono', display(previous)), el('td', 'added mono', display(next))))))
}

export function payload(label, value) {
  return value === undefined ? null : el('section', 'payload', el('h3', '', label), el('pre', '', display(value)))
}

export function comparisonDock(state, act) {
  const runs = state.traces.filter(trace => trace.status === 'complete')
  if (runs.length < 2) return empty('compare', 'Compare two runs', 'Record or import two completed executions.')
  const saved = state.comparison
  const retained = id => runs.find(run => run.id === id)
  const [defaultLeft, defaultRight] = preferredPair(runs)
  const left = retained(saved?.left) ?? defaultLeft
  const right = retained(saved?.right) ?? defaultRight
  const rows = alignRuns(left, right)
  const divergence = rows.findIndex(row => row.diverged)
  const index = saved && rows[saved.row] ? saved.row : Math.max(0, divergence)
  const row = rows[index]
  const request = (a, b, row, side) => act('compare', { left: a, right: b, row, side })
  const final = diffValues(finalState(left), finalState(right))
  const firstField = final[0]
  const summaryValue = index => firstField && !(typeof firstField[index] === 'object' && firstField[index] !== null) ?
    el('span', 'condition-summary mono', firstField[0].replace(/^\$\./, '') + ' · ' + display(firstField[index])) : null
  const choices = exclude => runs.filter(run => run.id !== exclude).map(run => [run.id, run.title])
  const head = (run, side, other) => el('div', 'compare-heading',
    el('label', 'muted', side === 'left' ? 'Run A' : 'Run B'),
    picker(side === 'left' ? 'Run A' : 'Run B', choices(other.id), run.id,
      id => side === 'left' ? request(id, right.id) : request(left.id, id)),
    el('div', 'compare-status', el('span', 'badge ' + run.provenance, provenanceLabels[run.provenance]),
      run.outcome ? el('strong', '', run.outcome) : null),
    summaryValue(side === 'left' ? 1 : 2))
  const context = left.seed && right.seed
    ? left.seed === right.seed ? 'Same declared seed · ' + left.seed : 'Different declared seeds'
    : 'Starting states were not both declared'
  const list = el('div', 'compare-alignment',
    rows.map((item, i) => {
      const a = left.steps[item.left], b = right.steps[item.right]
      const choice = button('', () => request(left.id, right.id, i), {
        className: 'compare-row' + (i === index ? ' active' : '') + (item.diverged ? ' diverged' : ''),
      })
      choice.append(el('span', '', a?.label ?? 'Skipped'),
        el('span', 'alignment-indicator', i === divergence ? 'First divergence' : item.diverged ? 'Different path' : 'Aligned'),
        el('span', '', b?.label ?? 'Skipped'))
      if (i === index) choice.setAttribute('aria-current', 'step')
      return choice
    }))
  const sideView = (trace, stepIndex, side) => {
    const step = trace.steps[stepIndex]
    if (!step) return el('div', 'compare-case', el('p', 'muted', 'Skipped in this run'))
    return el('div', 'compare-case', el('strong', '', step.branch ?? step.label),
      step.detail ? el('p', 'muted', step.detail) : null,
      payload('Input', step.input), payload('Output', step.output), step.source ?
      sourceChip(step.source, () => {
        void request(left.id, right.id, index, side)
        void act('open-source', { reference: step.source })
      }) : null)
  }
  const differences = diffValues({ input: left.steps[row.left]?.input, output: left.steps[row.left]?.output,
    before: left.steps[row.left]?.before, after: left.steps[row.left]?.after },
  { input: right.steps[row.right]?.input, output: right.steps[row.right]?.output,
    before: right.steps[row.right]?.before, after: right.steps[row.right]?.after })
  return el('article', 'run-body compare-body', el('div', 'compare-sides', head(left, 'left', right), head(right, 'right', left)),
    el('p', 'muted', left.operation && right.operation && left.operation !== right.operation ? 'Different operations · ' + context : context),
    list, el('div', 'compare-sides', sideView(left, row.left, 'left'), sideView(right, row.right, 'right')),
    differences.length ? diffTable(differences, ['Run A', 'Run B']) : el('p', 'muted', 'Matching payloads at this step.'),
    el('h3', '', 'Final state'), final.length ? diffTable(final, ['Run A', 'Run B']) : el('p', 'muted', 'No final state difference recorded.'))
}
