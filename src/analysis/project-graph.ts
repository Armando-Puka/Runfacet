import { posix } from 'node:path'
import type { Composition, Language, MapEdge, MapNode } from '../shared/map-types.js'

const order = new Intl.Collator('en', { numeric: true })
const maxFolders = 12
const maxFiles = 32

function language(path: string): Language {
  if (/\.(ts|tsx|mts|cts)$/.test(path)) return 'TypeScript'
  if (/\.(js|jsx|mjs|cjs)$/.test(path)) return 'JavaScript'
  if (path.endsWith('.css')) return 'CSS'
  return 'Other'
}

export function composition(nodes: MapNode[]): Composition {
  const counts = { TypeScript: 0, JavaScript: 0, CSS: 0, Other: 0 }
  for (const node of nodes) {
    if (node.composition) {
      for (const key of Object.keys(counts) as Language[]) counts[key] += node.composition[key]
    } else counts[language(node.detail)]++
  }
  return counts
}

// Split a wide level into named ranges. Unlike a node limit, this leaves
// every file reachable through the diagram and through search.
export function groupProject(files: MapNode[], links: MapEdge[]) {
  if (files.length <= maxFolders) return { nodes: files, edges: links }
  const folders: MapNode[] = []
  const directories = new Map<string, MapNode[]>()
  for (const file of files) {
    const directory = posix.dirname(file.detail)
    if (!directories.has(directory)) directories.set(directory, [])
    directories.get(directory)!.push(file)
  }

  function folder(label: string, children: MapNode[], range = false) {
    const id = 'folder-' + folders.length
    const count = children.reduce((n, child) => n + (child.files ?? 1), 0)
    for (const child of children) child.parent = id
    const node: MapNode = { id, label, kind: 'folder', detail: label, parent: null, files: count,
      imports: 0, range, composition: composition(children) }
    folders.push(node)
    return node
  }

  function partition(items: MapNode[], size: number) {
    let level = items
    while (level.length > size) {
      const next: MapNode[] = []
      const width = Math.ceil(level.length / Math.ceil(level.length / size))
      for (let i = 0; i < level.length; i += width) {
        const group = level.slice(i, i + width)
        const first = group[0].label.split(' … ')[0]
        const last = group.at(-1)!.label.split(' … ').at(-1)
        next.push(folder(first + ' … ' + last, group, true))
      }
      level = next
      size = maxFolders
    }
    return level
  }

  for (const items of directories.values()) items.sort((a, b) => order.compare(a.label, b.label))
  if (directories.size === 1) partition([...directories.values()][0], maxFiles)
  else {
    const groups = [...directories].sort(([a], [b]) => order.compare(a, b)).map(([path, items]) =>
      folder(path === '.' ? 'Root files' : path, partition(items, maxFiles)))
    // Preserve directory names wherever possible, even in a large monorepo.
    if (groups.length > maxFolders) {
      const packages = new Map<string, MapNode[]>()
      for (const group of groups) {
        const name = group.label.split('/')[0]
        if (!packages.has(name)) packages.set(name, [])
        packages.get(name)!.push(group)
      }
      const roots = [...packages].map(([name, items]) =>
        items.length === 1 ? items[0] : folder(name, partition(items, maxFolders)))
      partition(roots, maxFolders)
    }
  }

  const nodes = [...files, ...folders]
  const byId = new Map(nodes.map(node => [node.id, node]))
  const parents = new Map(files.map(file => {
    const path: MapNode[] = []
    for (let id = file.parent; id; id = byId.get(id)!.parent) path.unshift(byId.get(id)!)
    return [file.id, path]
  }))
  const connections = new Map<string, MapEdge>()
  // Keep file edges distinct from group summaries. Each cross-group link
  // contributes once, at the first level where the two paths diverge.
  for (const [index, link] of links.entries()) {
    const left = parents.get(link.from)!, right = parents.get(link.to)!
    for (const node of left) node.imports = (node.imports ?? 0) + 1
    const level = left.findIndex((node, i) => node !== right[i])
    if (level < 0) continue
    const from = left[level].id, to = right[level].id
    const key = from + ':' + to
    let edge = connections.get(key)
    if (!edge) {
      edge = { from, to, members: [], reason: '', source: link.source }
      connections.set(key, edge)
    }
    edge.members!.push(index)
  }
  for (const edge of connections.values()) {
    const n = edge.members!.length
    edge.reason = n + (n === 1 ? ' file connection' : ' file connections') + ' from ' +
      byId.get(edge.from)!.label + ' to ' + byId.get(edge.to)!.label + '.'
  }
  for (const node of folders) {
    node.detail = node.files + (node.files === 1 ? ' file' : ' files') + ' · ' + node.imports +
      (node.imports === 1 ? ' import' : ' imports')
  }
  return { nodes, edges: [...links, ...connections.values()] }
}
