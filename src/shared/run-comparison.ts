import type { Step, Trace } from './workspace.js'

const key = (step: Step) => step.key ?? (step.source ? step.source.path + ':' + step.source.start : step.label)

export function alignRuns(left: Trace, right: Trace) {
  const a = left.steps.map(key), b = right.steps.map(key)
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const rows = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      const branchA = left.steps[i].branch, branchB = right.steps[j].branch
      rows.push({ left: i++, right: j++, diverged: Boolean(branchA && branchB && branchA !== branchB) })
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      rows.push({ left: i++, right: null, diverged: true })
    } else rows.push({ left: null, right: j++, diverged: true })
  }
  return rows
}

export function diffValues(before: unknown, after: unknown, limit = 100) {
  const changes: [string, unknown, unknown][] = []
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'
  function walk(a: unknown, b: unknown, path: string) {
    if (changes.length >= limit || Object.is(a, b)) return
    if (record(a) && record(b) && Array.isArray(a) === Array.isArray(b)) {
      for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
        walk(Object.hasOwn(a, field) ? a[field] : undefined, Object.hasOwn(b, field) ? b[field] : undefined,
          /^[a-zA-Z_]\w*$/.test(field) ? path + '.' + field : path + '[' + JSON.stringify(field) + ']')
      }
    } else changes.push([path, a, b])
  }
  walk(before, after, '$')
  return changes
}

export function finalState(trace: Trace) {
  return trace.steps.findLast(step => step.after !== undefined)?.after
}

export function preferredPair(runs: Trace[]): [Trace | undefined, Trace | undefined] {
  const right = runs.at(-1)
  const left = runs.slice(0, -1).findLast(run => run.operation && right?.operation === run.operation &&
    run.seed && right.seed === run.seed) ?? runs.at(-2)
  return [left, right]
}
