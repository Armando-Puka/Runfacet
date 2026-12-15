import type { WebContents, WebContentsDidStartNavigationEventParams } from 'electron'
import { requestHeader } from '../../backend/backend-protocol.js'

type Lookup = (start: number, end: number, name: string) => string | undefined
type Resolve = (input: { url: string; source: string; sourceMapURL?: string }) => Promise<Lookup | undefined>

interface ParsedScript {
  scriptId: string
  url: string
  length: number
  executionContextAuxData?: { isDefault: boolean; frameId: string }
  sourceMapURL?: string
  scriptLanguage?: string
  startLine?: number
  startColumn?: number
}

interface Caller { scriptId: string; lineNumber: number; columnNumber: number }
interface RequestInfo {
  requestId: string
  frameId?: string
  redirectResponse?: unknown
  initiator?: { stack?: { callFrames?: Caller[] } }
  headers?: Record<string, unknown>
}
interface Pending { token?: string; callers?: Caller[]; remaining: number }
interface FunctionRange { start: number; end: number; id?: string }

interface Script {
  url: string
  length: number
  startLine: number
  startColumn: number
  sourceMapURL?: string
  lookup?: Lookup | null
  locations?: { lines: number[]; ranges: Map<number, FunctionRange> }
}

interface Sample {
  scriptId: string
  functions: {
    functionName: string
    ranges: { startOffset: number; endOffset: number; count: number }[]
  }[]
}

const maxSource = 3 * 1024 * 1024
const maxMap = 2 * 1024 * 1024
const maxCache = 24 * 1024 * 1024
const weight = (script: Script) => script.length + (script.sourceMapURL?.length ?? 0) +
  (script.locations ? script.locations.lines.length * 8 + script.locations.ranges.size * 96 : 0)

function locations(source: string) {
  const lines = [0]
  const breaks = /\r\n?|[\n\u2028\u2029]/g
  while (breaks.test(source)) {
    if (lines.length >= 100_000) return
    lines.push(breaks.lastIndex)
  }
  return { lines, ranges: new Map<number, FunctionRange>() }
}

function callerAt(script: Script | undefined, { lineNumber, columnNumber }: Caller) {
  if (!script?.locations) return
  const { lines, ranges } = script.locations
  if (lineNumber >= lines.length) return
  const offset = lines[lineNumber] + columnNumber
  if (offset >= (lines[lineNumber + 1] ?? script.length)) return
  // Include unresolved nested ranges as blockers. A frame inside an
  // unverified callback cannot be attributed to its enclosing function.
  let inner: FunctionRange | undefined
  for (const range of ranges.values()) {
    if (offset < range.start || offset >= range.end) continue
    if (!inner || range.start >= inner.start && range.end <= inner.end) inner = range
    else if (range.start > inner.start || range.end < inner.end) return
  }
  return inner?.id
}

// Chromium reports increments since the last read, including calls that
// start and finish synchronously. A sample has no ordering or caller data.
export class PreviewCoverage {
  private readonly port
  private readonly scripts = new Map<string, Script>()
  private readonly requests = new Map<string, Pending>()
  private size = 0
  private timer?: NodeJS.Timeout
  private frame = ''
  private origin = ''
  private session = 0
  private document = 0
  private attached = false
  private ready = false

  constructor(
    private readonly contents: WebContents,
    private readonly allow: (url: string) => boolean,
    private readonly resolve: Resolve,
    private readonly emit: (hits: Map<string, number>, unmatched: number) => void,
    private readonly failed: () => void,
    private readonly initiator?: (token: string, ids: string[]) => void,
  ) {
    this.port = contents.debugger
  }

  private readonly navigate = (event: WebContentsDidStartNavigationEventParams) => {
    if (!event.isMainFrame || event.isSameDocument) return
    this.document++
    this.scripts.clear()
    this.requests.clear()
    this.size = 0
  }

  // Chromium can deliver the header and initiator in either order. Only
  // retain our one-use token and script coordinates, never raw CDP packets.
  private readonly network = (_event: unknown, method: string, data: RequestInfo, sessionId?: string) => {
    if (!this.ready || sessionId || (method !== 'Network.requestWillBeSent' &&
        method !== 'Network.requestWillBeSentExtraInfo')) return
    const id = data.requestId
    if (typeof id !== 'string' || !id || id.length > 128) return
    const pending = this.requests.get(id) ?? { remaining: 16 }
    if (method === 'Network.requestWillBeSent') {
      const stack = data.initiator?.stack?.callFrames
      // Redirect hops reuse the request ID. Never join across them.
      if (pending.callers || data.redirectResponse || data.frameId !== this.frame || !Array.isArray(stack)) {
        this.requests.delete(id)
        return
      }
      const callers: Caller[] = []
      for (const frame of stack.slice(0, 24)) {
        const script = frame && this.scripts.get(frame.scriptId)
        if (!script || !Number.isSafeInteger(frame.lineNumber) || !Number.isSafeInteger(frame.columnNumber)) continue
        const lineNumber = frame.lineNumber - script.startLine
        const columnNumber = frame.columnNumber - (lineNumber === 0 ? script.startColumn : 0)
        if (lineNumber >= 0 && columnNumber >= 0) callers.push({ scriptId: frame.scriptId, lineNumber, columnNumber })
      }
      if (!callers.length) {
        this.requests.delete(id)
        return
      }
      pending.callers = callers
    } else {
      const headers = data.headers
      const key = headers && Object.keys(headers).find(name => name.toLowerCase() === requestHeader)
      const token = headers && key && headers[key]
      if (pending.token || typeof token !== 'string' ||
          !/^rf-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(token)) {
        this.requests.delete(id)
        return
      }
      pending.token = token
    }
    this.requests.set(id, pending)
    if (this.requests.size > 64) this.requests.delete(this.requests.keys().next().value!)
  }

  private readonly parsed = (_event: unknown, method: string, data: ParsedScript, sessionId?: string) => {
    if (method !== 'Debugger.scriptParsed' || sessionId || !this.frame) return
    const context = data.executionContextAuxData
    if (!context?.isDefault || context.frameId !== this.frame || !this.allow(data.url)) return
    if (data.scriptLanguage && data.scriptLanguage !== 'JavaScript') return
    if (!Number.isSafeInteger(data.length) || data.length < 1 || data.length > maxSource) return
    const url = URL.parse(data.url)
    if (!url || url.origin !== this.origin || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return
    let path
    try { path = decodeURIComponent(url.pathname) } catch { return }
    if (/(^|\/)(node_modules|\.vite|@vite|@react-refresh|@webpack|__vite_ping)(\/|$)/i.test(path)) return
    const script: Script = { url: url.origin + url.pathname, length: data.length,
      startLine: data.startLine ?? 0, startColumn: data.startColumn ?? 0 }
    const map = data.sourceMapURL
    if (map?.startsWith('data:application/json') && map.length <= maxMap) script.sourceMapURL = map
    // Bound metadata and retained lookup tables even during long HMR sessions.
    const previous = this.scripts.get(data.scriptId)
    if (previous) this.size -= weight(previous)
    this.scripts.set(data.scriptId, script)
    this.size += weight(script)
    this.trim()
  }

  private trim() {
    while (this.scripts.size > 1024 || this.size > maxCache) {
      const [id, entry] = this.scripts.entries().next().value!
      this.size -= weight(entry)
      this.scripts.delete(id)
    }
  }

  private readonly detached = () => {
    const notify = this.ready
    this.release()
    if (notify) this.failed()
  }

  private release() {
    this.attached = this.ready = false
    this.frame = ''
    this.origin = ''
    this.session++
    clearTimeout(this.timer)
    this.contents.off('did-start-navigation', this.navigate)
    this.contents.off('destroyed', this.detached)
    this.port.off('message', this.parsed)
    this.port.off('message', this.network)
    this.port.off('detach', this.detached)
    this.scripts.clear()
    this.requests.clear()
    this.size = 0
  }

  async start() {
    const url = !this.contents.isDestroyed() && URL.parse(this.contents.getURL())
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || !this.allow(url.href) ||
        this.attached || this.port.isAttached()) {
      throw new Error('Live coverage needs an attached preview with an available debugger.')
    }
    this.port.attach()
    this.attached = true
    this.origin = url.origin
    const session = ++this.session
    this.port.on('message', this.parsed)
    this.port.on('detach', this.detached)
    this.contents.on('destroyed', this.detached)
    this.contents.on('did-start-navigation', this.navigate)
    const enable = async (method: string, options?: object) => {
      const result = await this.port.sendCommand(method, options)
      if (this.session !== session) throw new Error('Preview coverage cancelled.')
      return result
    }
    try {
      this.frame = (await enable('Page.getFrameTree')).frameTree.frame.id
      await enable('Debugger.enable', { maxScriptsCacheSize: maxCache })
      await enable('Debugger.setSkipAllPauses', { skip: true })
      if (this.initiator) {
        this.port.on('message', this.network)
        await enable('Network.enable', { maxPostDataSize: 0 })
      }
      await enable('Profiler.enable')
      await enable('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
      await enable('Profiler.takePreciseCoverage')
      this.ready = true
      this.schedule(session)
    } catch (error) {
      if (this.session === session) await this.stop()
      throw error
    }
  }

  async stop() {
    if (!this.attached) return
    this.release()
    // Detach synchronously so a rapid stop / restart never detaches the next
    // session. Chromium disposes the domain agents with the owned session.
    if (!this.contents.isDestroyed() && this.port.isAttached()) this.port.detach()
  }

  private schedule(session: number) {
    if (session !== this.session) return
    this.timer = setTimeout(async () => {
      try {
        await this.sample(session, this.document)
        this.schedule(session)
      } catch {
        if (session !== this.session) return
        await this.stop()
        this.failed()
      }
    }, 150)
    this.timer.unref()
  }

  private async sample(session: number, document: number) {
    const stale = () => session !== this.session || document !== this.document
    const pending = [...this.requests]
    const { result }: { result: Sample[] } = await this.port.sendCommand('Profiler.takePreciseCoverage')
    if (stale() || !this.allow(this.contents.getURL())) return
    const hits = new Map<string, number>()
    let unmatched = 0
    for (const { scriptId, functions } of result) {
      const script = this.scripts.get(scriptId)
      if (!script) continue
      const before = weight(script)
      for (const fn of functions) {
        const range = fn.ranges[0]
        if (!range || range.count <= 0) continue
        const { startOffset, endOffset, count } = range
        if (!fn.functionName && startOffset === 0 && endOffset === script.length) continue
        if (script.lookup === undefined) {
          // Resolve lazily. Never forward source text or debugger packets to
          // the renderer, and isolate script eviction from session failures.
          try {
            const { scriptSource } = await this.port.sendCommand('Debugger.getScriptSource', { scriptId })
            if (stale()) return
            if (typeof scriptSource === 'string' && scriptSource.length === script.length) {
              script.lookup = await this.resolve({ url: script.url, source: scriptSource, sourceMapURL: script.sourceMapURL })
              if (this.initiator && script.lookup) script.locations = locations(scriptSource)
            }
          } catch { /* The script may have been unloaded by a hot update. */ }
          if (stale()) return
          script.lookup ??= null
        }
        const id = script.lookup?.(startOffset, endOffset, fn.functionName)
        if (script.locations) {
          const { ranges } = script.locations
          if (ranges.size >= 4096 && !ranges.has(startOffset)) script.locations = undefined
          else ranges.set(startOffset, { start: startOffset, end: endOffset, id })
        }
        if (!id) unmatched += count
        else hits.set(id, (hits.get(id) ?? 0) + count)
      }
      if (this.scripts.get(scriptId) === script) this.size += weight(script) - before
    }
    this.trim()
    if (hits.size || unmatched) this.emit(hits, unmatched)
    for (const [key, request] of pending) {
      if (this.requests.get(key) !== request) continue
      if (--request.remaining <= 0) this.requests.delete(key)
      if (!request.callers || !request.token) continue
      const ids = request.callers.map(frame => callerAt(this.scripts.get(frame.scriptId), frame))
        .filter((id): id is string => !!id)
      if (!ids.length) continue
      this.requests.delete(key)
      this.initiator?.(request.token, ids.reverse())
    }
  }
}
