import type { Act, Report } from '../../shared/bridge.js'
import type { Investigation, Trace } from '../../shared/workspace.js'
import { diffTable, display, payload } from './evidence-data.js'
import { picker } from '../menu.js'
import { button, el, empty } from '../dom.js'
import { alignRuns, diffValues, finalState, preferredPair } from '../../shared/run-comparison.js'
import { sourceChip } from '../chat/markdown.js'

type Side = 'left' | 'right'

export const provenanceLabels = { observed: 'Reported observation', inferred: 'Source inferred', hypothetical: 'Hypothetical' }

export function comparisonDock(state: Investigation, act: Act, report: Report) {
  const runs = state.traces.filter(trace => trace.status === 'complete')
  if (runs.length < 2) return empty('compare', 'Compare two runs', 'Record or import two completed executions.',
    button('Import a trace', () => act('import'), { icon: 'import', className: 'button' }))
  const saved = state.comparison
  const retained = (id?: string) => runs.find(run => run.id === id)
  const [defaultLeft, defaultRight] = preferredPair(runs)
  const left = retained(saved?.left) ?? defaultLeft!
  const right = retained(saved?.right) ?? defaultRight!
  const rows = alignRuns(left, right)
  const divergence = rows.findIndex(row => row.diverged)
  const index = saved && rows[saved.row] ? saved.row : Math.max(0, divergence)
  const row = rows[index]
  const request = (a: string, b: string, row?: number, side?: Side) => act('compare', { left: a, right: b, row, side })
  const final = diffValues(finalState(left), finalState(right), 101)
  const firstField = final[0]
  const summaryValue = (index: number) => firstField && !(typeof firstField[index] === 'object' && firstField[index] !== null) ?
    el('span', 'condition-summary mono', firstField[0].replace(/^\$\./, '') + ' · ' + display(firstField[index])) : null
  const choices = (exclude: string) => runs.filter(run => run.id !== exclude).map<[string, string]>(run => [run.id, run.title])
  const head = (run: Trace, side: Side, other: Trace) => el('div', 'compare-heading',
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
      const a = left.steps[item.left ?? -1], b = right.steps[item.right ?? -1]
      const choice = button('', () => request(left.id, right.id, i), {
        className: 'compare-row' + (i === index ? ' active' : '') + (item.diverged ? ' diverged' : ''),
      })
      choice.append(el('span', '', a?.label ?? 'Skipped'),
        el('span', 'alignment-indicator', i === divergence ? 'First divergence' : item.diverged ? 'Different path' : 'Aligned'),
        el('span', '', b?.label ?? 'Skipped'))
      if (i === index) choice.setAttribute('aria-current', 'step')
      return choice
    }))
  const sideView = (trace: Trace, stepIndex: number | null, side: Side) => {
    const step = trace.steps[stepIndex ?? -1]
    if (!step) return el('div', 'compare-case', el('p', 'muted', 'Skipped in this run'))
    return el('div', 'compare-case', el('strong', '', step.branch ?? step.label),
      step.detail ? el('p', 'muted', step.detail) : null,
      payload('Input', step.input, report), payload('Output', step.output, report), step.source ?
      sourceChip(step.source, async () => {
        await request(left.id, right.id, index, side)
        void act('open-source', { reference: step.source! })
      }) : null)
  }
  const differences = diffValues({ input: left.steps[row.left ?? -1]?.input, output: left.steps[row.left ?? -1]?.output,
    before: left.steps[row.left ?? -1]?.before, after: left.steps[row.left ?? -1]?.after },
  { input: right.steps[row.right ?? -1]?.input, output: right.steps[row.right ?? -1]?.output,
    before: right.steps[row.right ?? -1]?.before, after: right.steps[row.right ?? -1]?.after }, 101)
  const changed = rows.flatMap((item, i) => item.diverged ? [i] : [])
  const next = changed.find(i => i > index) ?? divergence
  const previous = changed.findLast(i => i < index) ?? changed.at(-1)
  const jump = (target?: number) => request(left.id, right.id, target)
  const toolbar = el('div', 'ev-row',
    el('strong', '', changed.length ? changed.length + (changed.length === 1 ? ' path difference' : ' path differences') : 'Aligned paths'),
    changed.length ? button('First divergence', () => jump(divergence), { icon: 'branch', className: 'ev-first' }) : null,
    el('span', 'spacer'),
    changed.length > 1 ? button('Previous divergence', () => jump(previous), { icon: 'up', only: true }) : null,
    changed.length > 1 ? button('Next divergence', () => jump(next), { icon: 'down', only: true }) : null,
    button('Swap runs', () => request(right.id, left.id), { icon: 'network', only: true }))
  requestAnimationFrame(() => {
    const selected = list.querySelector<HTMLElement>('.active')
    if (selected) list.scrollTop = selected.offsetTop - list.clientHeight / 2 + selected.offsetHeight / 2
  })
  return el('article', 'ev-article compare-body', toolbar, el('div', 'compare-sides', head(left, 'left', right), head(right, 'right', left)),
    el('p', 'muted', left.operation && right.operation && left.operation !== right.operation ? 'Different operations · ' + context : context),
    list, el('div', 'ev-row', el('strong', '', 'Selected step'), el('span', 'ev-count muted', (index + 1) + ' / ' + rows.length)),
    differences.length ? diffTable(differences, ['Run A', 'Run B']) : el('p', 'muted', 'No recorded value differences at this step.'),
    el('div', 'compare-sides', sideView(left, row.left, 'left'), sideView(right, row.right, 'right')),
    el('strong', '', 'Final state'), final.length ? diffTable(final, ['Run A', 'Run B']) : el('p', 'muted', 'No final state difference recorded.'))
}
