import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { parse, type ParserPlugin } from '@babel/parser'
import { traverseFast, type Node } from '@babel/types'
import { workspacePaths, openWorkspaceFile } from '../main/repository.js'
import { isRelativeImport, loadImportPaths } from './path-aliases.js'
import { addFunctions } from './function-graph.js'
import { composition, groupProject } from './project-graph.js'
import type { Diagram, MapNode, MapEdge } from '../shared/map-types.js'

type Checkout = { root: string }
type Reference = { specifier: string; line: number; verb: string }
type Resolved = Reference & { target: string; path: string; fromOutput: boolean }
type Progress = (processed: number, total: number) => void
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']
const isModule = (path: string) => extensions.includes(posix.extname(path)) && !/\.d\.[cm]?ts$/.test(path)
const eligible = (path: string) => !path.split('/').includes('node_modules')
// The focused entry view stays intentionally small. Project scans use folder
// groups to bound the number of cards on screen without cutting off the graph.
const maxNodes = 40
const maxEdges = 80

export async function entryFiles(repo: Checkout, query?: string): Promise<string[]> {
  const needle = String(query ?? '').trim().toLowerCase().slice(0, 256)
  const rank = (path: string) => {
    const name = posix.basename(path).toLowerCase()
    if (needle) return name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : 2
    return /^(main|index|app|server|start|cli)\./.test(name) ? 0 : 1
  }
  const paths: string[] = await workspacePaths(repo)
  return paths.filter(path => eligible(path) && isModule(path) && path.toLowerCase().includes(needle))
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b)).slice(0, 24)
}

function references(path: string, text: string): Reference[] {
  const plugins: ParserPlugin[] = ['decorators-legacy']
  if (/tsx?$|[cm]ts$/.test(path)) plugins.push('typescript')
  if (!/\.[cm]?ts$/.test(path)) plugins.push('jsx')
  const { program } = parse(text, { sourceType: 'unambiguous', plugins, attachComment: false, createImportExpressions: true })
  const imports: Reference[] = []
  traverseFast(program, node => {
    let source: Node | null | undefined, verb: string
    switch (node.type) {
      case 'ImportDeclaration':
        source = node.source
        verb = node.importKind === 'type' ? 'Imports types from' : 'Imports'
        break
      case 'ImportExpression':
        source = node.source
        verb = 'Dynamically imports'
        break
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
        source = node.source
        verb = 'Re-exports from'
        break
      case 'TSExternalModuleReference':
        source = node.expression
        verb = 'Requires'
        break
      case 'CallExpression':
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'require') return
        source = node.arguments[0]
        verb = 'Requires'
        break
      default: return
    }
    if (source?.type === 'StringLiteral' && source.loc) {
      imports.push({ specifier: source.value, line: source.loc.start.line, verb })
    }
  })
  return imports.sort((a, b) => a.line - b.line)
}

const replacements: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'],
}
function resolveFile(candidate: string, files: Set<string>) {
  const path = candidate.replace(/\/$/, '')
  if (files.has(path)) return path
  const ext = posix.extname(path)
  const candidates = (replacements[ext] ?? []).map(suffix => path.slice(0, -ext.length) + suffix)
  for (const base of [path, posix.join(path, 'index')]) {
    for (const suffix of extensions) candidates.push(base + suffix)
  }
  return candidates.find(candidate => files.has(candidate))
}

async function readFile(repo: Checkout, path: string) {
  const text = await openWorkspaceFile(repo, path, 512_000)
  if (text.includes('\0')) throw new Error('Binary file')
  return text
}

type ImportPaths = Awaited<ReturnType<typeof loadImportPaths>>

function linksFor(path: string, imports: Reference[], files: Set<string>, candidatesFor: ImportPaths) {
  const targets = new Set<string>()
  const links: Resolved[] = []
  const missing: Reference[] = []
  for (const ref of imports) {
    const relative = isRelativeImport(ref.specifier)
    const candidates = candidatesFor(path, ref.specifier)
    if (relative && candidates[0] && !eligible(candidates[0])) continue
    let target: string | undefined
    let fromOutput = false
    for (const candidate of candidates) {
      target = resolveFile(candidate, files)
      if (target) {
        fromOutput = relative && candidate !== candidates[0]
        break
      }
    }
    if (!target) {
      if (relative) missing.push(ref)
      continue
    }
    if (path === target || targets.has(target)) continue
    targets.add(target)
    links.push({ ...ref, target, path, fromOutput })
  }
  return { links, missing }
}

function fileNode(path: string, index: number, line = 1): MapNode {
  return { id: 'file-' + index, label: posix.basename(path), kind: isModule(path) ? 'module' : 'file',
    parent: null, detail: path, source: { path, start: line, end: line } }
}

function toEdges(modules: Map<string, MapNode>, links: Resolved[]): MapEdge[] {
  return links.filter(link => modules.has(link.target)).map(({ path, target, line, verb, specifier, fromOutput }) => ({
    from: modules.get(path)!.id, to: modules.get(target)!.id,
    reason: verb + ' ' + specifier + ' on line ' + line + '.' + (fromOutput ? ' Source inferred from rootDir and outDir.' : ''),
    source: { path, start: line, end: line },
  }))
}

export async function buildImportMap(repo: Checkout, entry: string): Promise<Diagram> {
  const paths: string[] = (await workspacePaths(repo)).filter(eligible)
  const files = new Set(paths.filter(isModule))
  if (!files.has(entry)) throw new Error('Choose a JavaScript or TypeScript file in this checkout.')
  const candidatesFor = await loadImportPaths(new Set(paths), path => readFile(repo, path))
  const queue = [entry], visited = new Set(queue)
  const modules = new Map<string, MapNode>(), links: Resolved[] = []
  let skipped = 0, limited = false
  for (const path of queue) {
    let imports: Reference[]
    try {
      imports = references(path, await readFile(repo, path))
    } catch {
      if (path === entry) throw new Error('Unable to parse this entry. Choose a readable JS or TS source file under 512 KB.')
      skipped++
      continue
    }
    const result = linksFor(path, imports, files, candidatesFor)
    modules.set(path, fileNode(path, modules.size, result.links[0]?.line))
    skipped += result.missing.length
    for (const link of result.links) {
      if (links.length >= maxEdges || (!visited.has(link.target) && queue.length >= maxNodes)) {
        limited = true
        continue
      }
      if (!visited.has(link.target)) {
        visited.add(link.target)
        queue.push(link.target)
      }
      links.push(link)
    }
  }
  return { id: randomUUID(), entry, title: 'Imports · ' + posix.basename(entry), provenance: 'static',
    createdAt: Date.now(), nodes: [...modules.values()], edges: toEdges(modules, links), focus: [], skipped, limited }
}

export async function buildProjectMap(repo: Checkout, progress?: Progress, onFiles?: (map: Diagram) => void): Promise<Diagram> {
  const paths: string[] = (await workspacePaths(repo)).filter(eligible).sort()
  const nodes = new Map<string, MapNode>(), links: Resolved[] = []
  const importsByPath = new Map<string, Reference[]>()
  const sourcesForCalls = new Map<string, string>()
  let skipped = 0, unparsed = 0, unresolved = 0, modules = 0
  const issues: string[] = []
  const note = (text: string) => { if (issues.length < 20) issues.push(text) }
  progress?.(0, paths.length)
  const candidatesFor = await loadImportPaths(new Set(paths), path => readFile(repo, path))
  // Bounded IO, stable ordering and no checkout code, resolvers or plugins.
  for (let i = 0; i < paths.length; i += 12) {
    const batch = paths.slice(i, i + 12)
    const sources = await Promise.all(batch.map(path => readFile(repo, path).catch(() => null)))
    for (const [j, text] of sources.entries()) {
      const path = batch[j]
      if (text === null) { skipped++; note('Skipped ' + path); continue }
      const node = fileNode(path, nodes.size)
      if (isModule(path)) {
        try {
          importsByPath.set(path, references(path, text))
          if (onFiles) {
            node.sourceHash = createHash('sha256').update(text).digest('hex')
            sourcesForCalls.set(path, text)
          }
          modules++
        } catch {
          node.warning = 'Could not parse this file. Its outgoing imports are unknown.'
          unparsed++
          note('Parse error in ' + path)
        }
      }
      nodes.set(path, node)
    }
    progress?.(i + batch.length, paths.length)
  }
  const files = new Set(nodes.keys())
  for (const [path, imports] of importsByPath) {
    const result = linksFor(path, imports, files, candidatesFor)
    const first = result.links[0]
    if (first) nodes.get(path)!.source = { path, start: first.line, end: first.line }
    unresolved += result.missing.length
    for (const ref of result.missing) note(path + ':' + ref.line + ' → ' + ref.specifier)
    for (const link of result.links) links.push(link)
  }
  const edges = toEdges(nodes, links)
  const entries = [...nodes.values()]
  const graph = groupProject(entries, edges)
  const map: Diagram = { id: randomUUID(), title: 'Project overview', provenance: 'static', createdAt: Date.now(), ...graph, focus: [],
    project: { files: nodes.size, modules, imports: edges.length, skipped, unparsed, unresolved,
      composition: composition(entries), issues } }
  if (onFiles && sourcesForCalls.size) {
    // Publish the file graph before loading the compiler in the worker.
    map.project!.functionScan = 'scanning'
    onFiles(map)
    const { analyzeFunctions } = await import('./function-analysis.js')
    const modules = new Set(sourcesForCalls.keys())
    const resolve = (from: string, specifier: string) => {
      for (const candidate of candidatesFor(from, specifier)) {
        const target = resolveFile(candidate, modules)
        if (target) return target
      }
    }
    addFunctions(map, analyzeFunctions(sourcesForCalls, resolve))
  }
  return map
}
