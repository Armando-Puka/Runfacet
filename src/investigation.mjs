import { randomUUID } from 'node:crypto'
import { readSource, repositoryPath } from './repository.mjs'

export const kinds = ['interface', 'entry', 'logic', 'data', 'integration']
export const panels = ['map', 'chat', 'evidence', 'preview']
const idPattern = /^[a-zA-Z0-9_-]{1,55}$/

function text(value, size, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > size) throw new Error('Invalid ' + label + '.')
  return value.trim()
}

function items(value, max, label) {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid ' + label + '.')
  return value
}

function source(reference) {
  const path = repositoryPath(reference?.path)
  if (!Number.isInteger(reference.start) || !Number.isInteger(reference.end) || reference.start < 1 ||
      reference.end < reference.start || reference.end - reference.start > 120) throw new Error('Invalid source range.')
  return { path, start: reference.start, end: reference.end }
}

export async function validateMap(workspace, draft) {
  const title = text(draft?.title, 100, 'map title')
  const nodes = items(draft.nodes, 28, 'map nodes').map(node => {
    if (!idPattern.test(node.id) || !kinds.includes(node.kind)) throw new Error('A node has an invalid id or kind.')
    return { id: node.id, kind: node.kind, label: text(node.label, 90, 'node label'),
      detail: text(node.detail, 500, 'node detail'), source: source(node.source), parent: node.parent || null }
  })
  if (!nodes.length) throw new Error('A map needs at least one source-backed node.')
  const byId = new Map(nodes.map(node => [node.id, node]))
  if (byId.size !== nodes.length) throw new Error('Node ids must be unique.')
  for (const node of nodes) {
    const visited = new Set([node.id])
    let parent = node.parent
    while (parent) {
      if (!byId.has(parent) || visited.has(parent)) throw new Error('A node has a missing or circular parent.')
      visited.add(parent)
      parent = byId.get(parent).parent
    }
  }
  const edges = items(draft.edges, 46, 'map edges').map(edge => {
    if (!byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) throw new Error('An edge has an invalid endpoint.')
    return { from: edge.from, to: edge.to, reason: text(edge.reason, 350, 'edge reason') }
  })
  if (new Set(edges.map(edge => edge.from + ':' + edge.to)).size !== edges.length) throw new Error('Each connection needs a unique pair of nodes.')
  await Promise.all(nodes.map(node => readSource(workspace, node.source)))
  const focus = items(draft.focus ?? [], nodes.length, 'focus nodes')
  if (focus.some(id => !byId.has(id))) throw new Error('A focus node is outside this map.')
  return { id: randomUUID(), title, nodes, edges, focus, createdAt: Date.now() }
}

export async function validateTrace(workspace, data) {
  const evidence = new Set(['observed', 'inferred', 'hypothetical'])
  if (data?.version !== 1 || !evidence.has(data.provenance)) throw new Error('Use a Runfacet v1 trace with observed, inferred, or hypothetical provenance.')
  if (!shaMatches(workspace.revision, data.revision)) throw new Error('This trace was recorded for a different revision.')
  const steps = items(data.steps, 300, 'trace steps').map(step => ({
    label: text(step.label, 160, 'step label'),
    detail: step.detail ? text(step.detail, 700, 'step detail') : '',
    source: step.source ? source(step.source) : null,
    input: step.input, output: step.output, before: step.before, after: step.after,
  }))
  if (!steps.length) throw new Error('This trace has no steps.')
  await Promise.all(steps.filter(step => step.source).map(step => readSource(workspace, step.source)))
  return { id: randomUUID(), title: text(data.title, 130, 'trace title'), provenance: data.provenance, steps }
}

function shaMatches(current, incoming) {
  return incoming === undefined || (typeof incoming === 'string' && current === incoming)
}

export function createInvestigation(repo) {
  return {
    repo: { id: repo.id, title: repo.title, source: repo.source, branch: repo.branch,
      revision: repo.revision, base: repo.base, kind: repo.kind },
    maps: [], mapId: null, focus: [], scope: null, nodeId: null, source: null, directory: null, relation: null,
    messages: [], status: 'idle', codex: 'checking', detached: [],
    preview: null, capture: false, events: [], eventId: null,
    traces: [], traceId: null, step: 0, evidence: 'source',
  }
}

export function selectMap(state, id) {
  const map = state.maps.find(item => item.id === id)
  if (!map) return
  Object.assign(state, { mapId: id, focus: map.focus, scope: null, nodeId: null, source: null, directory: null, relation: null })
}

export function selectStep(state, index) {
  const trace = state.traces.find(item => item.id === state.traceId)
  if (!trace || !Number.isInteger(index) || !trace.steps[index]) return
  const step = trace.steps[index]
  const map = state.maps.find(item => item.id === state.mapId)
  const matches = map?.nodes.filter(node =>
    step.source && step.source.path === node.source.path &&
    step.source.start <= node.source.end && node.source.start <= step.source.end) ?? []
  const match = matches[0]
  Object.assign(state, { step: index, eventId: null, source: step.source, directory: null, nodeId: match?.id ?? null,
    scope: match?.parent ?? null, focus: matches.map(node => node.id), relation: null, evidence: 'run' })
}
