import { randomUUID } from 'node:crypto'
import { readSource } from '../repository.js'
import { kinds, record, reference, text } from './validation.js'
import type { Diagram, MapNode } from '../../shared/map-types.js'
import type { Investigation, Panel, Repository, Step } from '../../shared/workspace.js'

export { kinds }
export const panels: Panel[] = ['map', 'chat', 'evidence', 'preview']
const idPattern = /^[a-zA-Z0-9_-]{1,55}$/

function items(value: unknown, max: number, label: string): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid ' + label + '.')
  return value
}

export async function validateMap(workspace: Repository, draft: unknown): Promise<Diagram> {
  if (!record(draft)) throw new Error('Invalid map.')
  const title = text(draft.title, 100, 'map title')
  const nodes = items(draft.nodes, 28, 'map nodes').map(node => {
    if (!record(node) || typeof node.id !== 'string' || !idPattern.test(node.id) ||
        (node.parent != null && typeof node.parent !== 'string')) throw new Error('Invalid map node.')
    const kind = kinds.find(value => value === node.kind)
    if (!kind) throw new Error('A node has an invalid id or kind.')
    return { id: node.id, kind, label: text(node.label, 90, 'node label'),
      detail: text(node.detail, 500, 'node detail'), source: reference(node.source), parent: node.parent || null }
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
      parent = byId.get(parent)!.parent
    }
  }
  const edges = items(draft.edges, 46, 'map edges').map(edge => {
    if (!record(edge) || typeof edge.from !== 'string' || typeof edge.to !== 'string' || !byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) throw new Error('An edge has an invalid endpoint.')
    return { from: edge.from, to: edge.to, reason: text(edge.reason, 350, 'edge reason') }
  })
  if (new Set(edges.map(edge => edge.from + ':' + edge.to)).size !== edges.length) throw new Error('Each connection needs a unique pair of nodes.')
  await Promise.all(nodes.map(node => readSource(workspace, node.source)))
  const focus = items(draft.focus ?? [], nodes.length, 'focus nodes').map(id => {
    if (typeof id !== 'string' || !byId.has(id)) throw new Error('A focus node is outside this map.')
    return id
  })
  return { id: randomUUID(), title, nodes, edges, focus, createdAt: Date.now() }
}

export { validateTrace } from './traces.js'

export function createInvestigation(repo: Repository): Investigation {
  return {
    repo: { id: repo.id, title: repo.title, source: repo.source, branch: repo.branch,
      revision: repo.revision, base: repo.base, kind: repo.kind },
    maps: [], mapId: null, projectScan: { phase: 'scanning', processed: 0, total: 0 },
    focus: [], scope: null, nodeId: null, source: null, directory: null, relation: null,
    chatId: '', chatVersions: {}, models: [], chats: [], settings: {}, draft: '', queue: [], runningChat: null,
    messages: [], status: 'idle', codex: 'checking', detached: [],
    preview: null, backend: null, watch: null, capture: false, events: [], eventId: null, following: true, activeNodeId: null,
    traces: [], traceId: null, step: 0, comparison: null, replay: false, playing: false, evidence: 'source',
  }
}

export function rememberMap(maps: Diagram[], graph: Diagram) {
  const project = maps.filter(map => map.project)
  const history = maps.filter(map => !map.project && (!graph.entry || graph.entry !== map.entry))
  return [...project, ...history.slice(-39), graph]
}

export function selectMap(state: Investigation, id: string) {
  const map = state.maps.find(item => item.id === id)
  if (!map) return
  Object.assign(state, { mapId: id, focus: map.focus, evidence: 'source', replay: false, eventId: null, scope: null, nodeId: null, source: null, directory: null, relation: null, activeNodeId: null })
}

export function selectStep(state: Investigation, index: number) {
  const trace = state.traces.find(item => item.id === state.traceId)
  if (!trace || !Number.isInteger(index) || !trace.steps[index]) return
  const step = trace.steps[index]
  const map = state.maps.find(item => item.id === state.mapId)
  const runMap = map?.traceId === trace.id
  const overlaps = (node: MapNode, candidate: Step) => candidate.source && node.source && candidate.source.path === node.source.path &&
    candidate.source.start <= node.source.end && node.source.start <= candidate.source.end
  const match = map?.nodes.find(node => runMap ? node.stepIndex === index : overlaps(node, step))
  const scope = match?.parent ?? null
  const prefix = runMap ? [] : trace.steps.slice(0, index + 1)
  const traversed = map?.nodes.filter(node => node.parent === scope &&
    (runMap ? node.stepIndex !== undefined && node.stepIndex <= index : prefix.some(candidate => overlaps(node, candidate)))) ?? []
  Object.assign(state, { step: index, eventId: null, source: step.source, directory: null, nodeId: match?.id ?? null,
    activeNodeId: match?.id ?? null, scope, focus: traversed.map(node => node.id), relation: null, evidence: ['source', 'payload', 'state-changes'].includes(state.evidence) ? state.evidence : 'run' })
}
