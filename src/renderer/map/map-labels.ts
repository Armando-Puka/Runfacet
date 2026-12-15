import type { MapNode } from '../../shared/map-types.js'

const directories = new Map([
  ['src', 'Source'], ['ui', 'User interface'], ['docs', 'Documentation'],
  ['test', 'Tests'], ['tests', 'Tests'], ['utils', 'Utilities'], ['lib', 'Library'],
])
const acronyms = new Set(['api', 'cli', 'css', 'dom', 'html', 'http', 'https', 'id', 'ipc', 'js', 'json', 'sdk', 'sql', 'svg', 'ts', 'ui', 'url', 'uuid', 'xml'])

function words(name: string) {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_.#-]+/).filter(Boolean)
  return parts.map((part, i) => {
    if (acronyms.has(part.toLowerCase())) return part.toUpperCase()
    if (i) return part.toUpperCase() === part ? part : part.toLowerCase()
    return part[0].toUpperCase() + part.slice(1)
  }).join(' ') || name
}

const folder = (name: string) => directories.get(name.toLowerCase()) ?? words(name)

function fileTitle(path: string) {
  const parts = path.split('/')
  const basename = parts.pop()!
  const stem = basename.replace(/(?!^)\.[^.]+$/, '')
  if (/^index$/i.test(stem) && parts.length) return folder(parts.at(-1)!)
  return words(stem)
}

/** Keep identifiers intact in the graph. The canvas can show a readable title
 * without changing search keys, code references or exported map content. */
export function readableName(node: MapNode) {
  if (node.kind === 'folder') {
    return node.label.split(' … ').map(part => folder(part.split('/').at(-1)!)).join(' … ')
  }
  if (node.kind === 'module' || node.kind === 'file') return fileTitle(node.source?.path ?? node.label)
  if (!node.fn) {
    // Some trace producers use the source citation as the entire step name.
    const source = node.source?.path
    if (source && (node.label === source || node.label.replace(/:\d+(?:[-–:]\d+)?$/, '') === source)) {
      return fileTitle(source)
    }
    return node.label
  }
  if (node.fn.kind === 'module') return 'Top-level calls'
  if (node.fn.kind === 'constructor') {
    const name = node.label.replace(/\.constructor$/, '')
    return name === node.label ? 'Constructor' : 'Create ' + words(name)
  }
  if (node.fn.kind === 'callback' && node.label.includes(' › ')) {
    const [owner, call] = node.label.split(' › ').slice(-2)
    return words(owner) + ' · ' + words(call)
  }
  if (node.label === 'default') return 'Default export'
  if (node.label === 'anonymous') return 'Anonymous function'
  return words(node.label)
}

export interface CardLabel {
  title: string
  count: number
  representative?: MapNode
  module?: string
}

// Keep enough directory context to distinguish repeated leaf names. This
// runs on the visible cards only, even in a project with thousands of files.
function distinguish(paths: Set<string>, title: string, isFolder: boolean) {
  const labels = new Map<string, string>()
  if (paths.size < 2) return labels
  const parents = [...paths].map(path => {
    const parts = path.split('/')
    const name = parts.pop()!
    if (!isFolder && /^index\.[^.]+$/i.test(name)) parts.pop()
    return { path, parts }
  })
  for (const { path, parts } of parents) {
    for (let depth = 1; depth <= parts.length; depth++) {
      const prefix = parts.at(-depth)!
      if (parents.every(item => item.path === path || item.parts.at(-depth) !== prefix)) {
        labels.set(path, folder(prefix) + ' · ' + title)
        break
      }
    }
  }
  return labels
}

export function cardLabels(visible: MapNode[], nodes: MapNode[]) {
  const captions = new Map<string, CardLabel>()
  const folders = new Map<string, Set<string>>()
  const files = new Map<string, Set<string>>()
  for (const node of visible) {
    const title = readableName(node)
    captions.set(node.id, { title, count: 0 })
    const path = node.kind === 'folder' ? node.label : node.source?.path
    if (!path) continue
    const group = node.kind === 'folder' ? folders : files
    const key = node.fn ? fileTitle(path) : title
    if (!group.has(key)) group.set(key, new Set())
    group.get(key)!.add(path)
  }
  const names = new Map<string, string>()
  for (const group of [folders, files]) {
    for (const [title, paths] of group) {
      for (const [path, name] of distinguish(paths, title, group === folders)) names.set(path, name)
    }
  }
  for (const node of visible) {
    const label = captions.get(node.id)!
    if (node.fn && node.source) label.module = names.get(node.source.path) ?? fileTitle(node.source.path)
    else if (node.kind === 'folder') label.title = names.get(node.label) ?? label.title
    else if (node.kind === 'file' || node.kind === 'module') label.title = names.get(node.detail) ?? label.title
  }
  // Function cards have no children. A live update should not scan every
  // symbol in the project to render a handful of executing functions.
  if (visible.every(node => node.fn)) return captions
  for (const node of nodes) {
    const label = node.parent && captions.get(node.parent)
    if (!label) continue
    label.count++
    if (!node.fn || node.fn.kind === 'callback' || node.fn.kind === 'module') continue
    const previous = label.representative?.fn
    if (!previous || node.fn.exported && !previous.exported ||
        node.fn.exported === previous.exported && node.fn.inbound > previous.inbound) {
      label.representative = node
    }
  }
  return captions
}
