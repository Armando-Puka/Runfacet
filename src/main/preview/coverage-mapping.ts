import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodedMappings, TraceMap } from '@jridgewell/trace-mapping'
import { openWorkspaceFile } from '../repository.js'
import type { Diagram } from '../../shared/map-types.js'

type Script = { url: string; source: string; sourceMapURL?: string }
type Range = { id: string; start: number; end: number }
type File = { path: string; hash?: string; functions: Range[] }
type Lookup = (start: number, end: number, name: string) => string | undefined
type Starts = Map<number, Range | null>
type ResolveSource = (path: string, source: string) => Promise<File | undefined>

const maxSource = 512_000
const maxScript = 3 * 1024 * 1024
const maxDataURL = 2 * 1024 * 1024

function sourceIndex(repo: { root: string }, diagram: Diagram): ResolveSource {
  const files = new Map<string, File>()
  const byName = new Map<string, File[]>()
  for (const node of diagram.nodes) {
    if (node.kind !== 'module' || !node.source || node.warning) continue
    const path = node.source.path
    if (path.split('/').includes('node_modules')) continue
    const file: File = { path, hash: node.sourceHash, functions: [] }
    files.set(node.id, file)
    const name = posix.basename(path)
    if (!byName.has(name)) byName.set(name, [])
    byName.get(name)!.push(file)
  }
  for (const node of diagram.nodes) {
    if (node.kind !== 'function' || !node.parent || !node.fn || node.fn.kind === 'module') continue
    const file = files.get(node.parent)
    const { startOffset: start, endOffset: end } = node.fn
    if (file && node.source?.path === file.path && start !== undefined && end !== undefined) {
      file.functions.push({ id: node.id, start, end })
    }
  }

  return async (path, source) => {
    if (!source || source.length > maxSource) return
    const candidates = byName.get(posix.basename(path))
    if (!candidates) return
    const hash = createHash('sha256').update(source).digest('hex')
    let match: File | undefined
    let reads = 0
    for (const file of candidates) {
      // A dev server can mount a subdirectory at /. Never use its URL as a disk path.
      if (file.path !== path && !file.path.endsWith('/' + path)) continue
      if (file.hash) {
        if (hash !== file.hash) continue
      } else {
        if (++reads > 16) return
        const text = await openWorkspaceFile(repo, file.path, maxSource).catch(() => undefined)
        if (source !== text) continue
      }
      if (match) return // Several mounts would match the same script.
      match = file
    }
    return match
  }
}

function localPath(url: URL, root: string, origin: string) {
  let path: string
  if (url.protocol === 'file:' && !url.host) {
    path = fileURLToPath(url)
    if (!path.startsWith(root + '/')) return
  } else {
    if (url.origin !== origin || url.username || url.password) return
    path = decodeURIComponent(url.pathname)
    if (path.startsWith('/@fs/')) {
      path = path.slice(4)
      if (!path.startsWith(root + '/')) return
    }
  }
  path = path.startsWith(root + '/') ? path.slice(root.length + 1) : path.slice(1)
  if (!path || path.length > 500 || /[\\:\x00-\x1f]/.test(path) ||
    path.split('/').some(p => !p || p === '.' || p === '..' || p === 'node_modules' || p === '.vite')) return
  return path
}

function record(index: Starts, offset: number, fn: Range) {
  const old = index.get(offset)
  index.set(offset, old === undefined || old === fn ? fn : null)
}

// TS includes the export/static modifiers in a declaration. V8 commonly starts
// at the function keyword or the method name. Only allow token boundaries.
function starts(text: string, functions: Range[]) {
  const result: Starts = new Map()
  const modifier = /(?:export|default|static|public|private|protected|override|async|function|get|set)\b|\*|\s+|\/\*[^]*?\*\/|\/\/[^\n\r]*/y
  for (const fn of functions) {
    if (fn.start < 0 || fn.start >= fn.end || fn.end > text.length) continue
    let position = fn.start
    for (let skip = 0; skip < 24 && position < fn.end; skip++) {
      record(result, position, fn)
      modifier.lastIndex = position
      if (!modifier.test(text)) break
      position = modifier.lastIndex
    }
  }
  return result
}

function lineStarts(text: string) {
  const lines = [0]
  const breaks = /\r\n?|\n|\u2028|\u2029/g
  while (lines.length <= 100_000 && breaks.test(text)) lines.push(breaks.lastIndex)
  return lines
}

function readMap(dataURL: string) {
  if (dataURL.length > maxDataURL) return
  const header = /^data:application\/json(?:;charset=utf-?8)?(;base64)?,/i.exec(dataURL)
  if (!header) return
  const payload = dataURL.slice(header[0].length)
  const json = header[1] ? Buffer.from(payload, 'base64').toString('utf8') : decodeURIComponent(payload)
  const { version, mappings, sources, sourcesContent, sourceRoot, ignoreList, x_google_ignoreList } = JSON.parse(json)
  if (version !== 3 || typeof mappings !== 'string' || !Array.isArray(sources) || sources.length > 128 ||
    !Array.isArray(sourcesContent) || !/^[A-Za-z0-9+/,;]+$/.test(mappings)) return
  if (sourceRoot != null && (typeof sourceRoot !== 'string' || sourceRoot.length > 4096)) return
  if (sources.some(name => name !== null && (typeof name !== 'string' || name.length > 4096))) return
  // Limit expansion before decoding. A segment has at most five 32-bit VLQs.
  let segments = 0, width = 0
  for (const c of mappings) {
    if (c === ',' || c === ';') {
      if (++segments > 100_000) return
      width = 0
    } else if (++width > 35) return
  }
  const ignored = ignoreList ?? x_google_ignoreList ?? []
  if (!Array.isArray(ignored) || ignored.length > sources.length) return
  return new TraceMap({ version: 3, names: [], mappings, sources, sourcesContent, sourceRoot, ignoreList: ignored })
}

async function mappedStarts(script: Script, url: URL, root: string, resolve: ResolveSource) {
  const dataURL = script.sourceMapURL || /^[ \t]*\/\/[#@][ \t]*sourceMappingURL=(data:\S+)/m.exec(script.source)?.[1]
  if (!dataURL) return
  const map = readMap(dataURL)
  if (!map) return
  const originals = new Map<number, { lines: number[]; starts: Starts }>()
  const base = map.sourceRoot ? new URL(map.sourceRoot.replace(/\/?$/, '/'), url) : url
  for (const [index, name] of map.sources.entries()) {
    const source = map.sourcesContent?.[index]
    if (!name || typeof source !== 'string' || map.ignoreList?.includes(index)) continue
    const path = localPath(new URL(name, base), root, url.origin)
    if (!path) continue
    const file = await resolve(path, source)
    if (file) originals.set(index, { lines: lineStarts(source), starts: starts(source, file.functions) })
  }
  if (!originals.size) return

  const generated = lineStarts(script.source)
  const result: Starts = new Map()
  for (const [i, segments] of decodedMappings(map).entries()) {
    if (i >= generated.length) break
    for (const segment of segments) {
      if (segment.length === 1) continue
      const [column, index, row, col] = segment
      const original = originals.get(index)
      if (!original || row < 0 || row >= original.lines.length || col < 0 || column < 0 ||
        original.lines[row] + col >= (original.lines[row + 1] ?? Infinity)) continue
      const fn = original.starts.get(original.lines[row] + col)
      if (!fn) continue
      const offset = generated[i] + column
      if (offset >= (generated[i + 1] ?? script.source.length)) continue
      record(result, offset, fn)
      // Sparse maps often only include the start of 'export function'.
      // V8 reports the next token after 'export' even in that case.
      const prefix = /^(?:export\s+(?:default\s+)?|static\s+)/.exec(script.source.slice(offset, offset + 80))
      if (prefix) record(result, offset + prefix[0].length, fn)
    }
  }
  return result
}

// Keep only numeric offsets and identifiers in the long-lived CDP lookup.
function lookup(length: number, index: Starts, direct: boolean): Lookup {
  return (start, end, name) => {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > length || start >= end ||
      (!name && !start && end === length) || name?.startsWith('<')) return
    const match = index.get(start)
    if (match && (!direct || match.end === end)) return match.id
  }
}

export function coverageResolver(repo: { root: string }, map: Diagram) {
  const resolve = sourceIndex(repo, map)
  return async (script: Script): Promise<Lookup | undefined> => {
    try {
      if (!script.source || script.source.length > maxScript || script.url.length > 4096) return
      const url = new URL(script.url)
      if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return
      const path = localPath(url, repo.root, url.origin)
      if (!path) return
      const direct = await resolve(path, script.source)
      const index = direct ? starts(script.source, direct.functions) : await mappedStarts(script, url, repo.root, resolve)
      if (index?.size) return lookup(script.source.length, index, !!direct)
    } catch {
      // Malformed source maps and unavailable files carry no live evidence.
      return
    }
  }
}
