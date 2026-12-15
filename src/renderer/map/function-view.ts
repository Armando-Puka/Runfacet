import type { Diagram, MapEdge, MapNode } from '../../shared/map-types.js'

const localLimit = 16
const externalLimit = 8

// Index once per immutable project snapshot. Changing scope and paging should
// only visit the selected file and its immediate neighbours.
function buildIndex(graph: Diagram) {
  const files = new Map<string, MapNode>()
  const children = new Map<string, MapNode[]>()
  const byId = new Map<string, MapNode>()
  const incoming = new Map<string, MapEdge[]>()
  const outgoing = new Map<string, MapEdge[]>()
  function append<T>(index: Map<string, T[]>, key: string, item: T) {
    if (!index.has(key)) index.set(key, [])
    index.get(key)!.push(item)
  }
  for (const node of graph.nodes) {
    byId.set(node.id, node)
    if (node.kind === 'module') files.set(node.detail, node)
    if (node.parent) append(children, node.parent, node)
  }
  for (const edge of graph.edges) {
    append(incoming, edge.to, edge)
    append(outgoing, edge.from, edge)
  }
  return { files, children, byId, incoming, outgoing }
}

const cache = new WeakMap<Diagram, ReturnType<typeof buildIndex>>()

export function indexFor(graph: Diagram) {
  let index = cache.get(graph)
  if (!index) {
    index = buildIndex(graph)
    cache.set(graph, index)
  }
  return index
}

export function functionPage(graph: Diagram, file: MapNode, page: number, selected: string | null,
    includeExternal: boolean, externalPage: number, includeCallbacks = true) {
  const index = indexFor(graph)
  const all = index.children.get(file.id) ?? []
  const named = all.filter(node => node.fn?.kind !== 'callback')
  const items = includeCallbacks || !named.length ? all : named
  const selectedIndex = items.findIndex(node => node.id === selected)
  const pages = Math.max(1, Math.ceil(items.length / localLimit))
  page = selectedIndex < 0 ? Math.max(0, Math.min(page, pages - 1)) : Math.floor(selectedIndex / localLimit)
  const local = items.slice(page * localLimit, (page + 1) * localLimit)
  const peers = new Map<string, MapNode>()
  const links = new Set<MapEdge>()
  let hasCallbacks = named.length !== all.length && named.length > 0
  function visit(edge: MapEdge, id: string) {
    const other = index.byId.get(id)!
    if (other.parent !== file.id && other.fn?.kind === 'callback') hasCallbacks = true
    if (other.parent !== file.id && (includeCallbacks || other.fn?.kind !== 'callback')) peers.set(other.id, other)
    links.add(edge)
  }
  for (const node of local) {
    for (const edge of index.incoming.get(node.id) ?? []) visit(edge, edge.from)
    for (const edge of index.outgoing.get(node.id) ?? []) visit(edge, edge.to)
  }
  const external = [...peers.values()]
  const externalPages = Math.max(1, Math.ceil(external.length / externalLimit))
  externalPage = Math.max(0, Math.min(externalPage, externalPages - 1))
  const offset = externalPage * externalLimit
  const nodes = includeExternal ? local.concat(external.slice(offset, offset + externalLimit)) : local
  const shown = new Set(nodes.map(node => node.id))
  const edges = [...links].filter(edge => shown.has(edge.from) && shown.has(edge.to))
  return { file, items, all, hasCallbacks, page, pages, nodes, edges, external, externalPage, externalPages }
}

export type FunctionPage = ReturnType<typeof functionPage>
