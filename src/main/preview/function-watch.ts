import { randomUUID } from 'node:crypto'
import { databaseEngines, databaseOperations } from '../../backend/backend-database.js'
import { maxSteps, type BackendEvent } from '../../backend/backend-protocol.js'
import type { WatchedRequest, Diagram, FunctionHit, FunctionWatchState, MapNode } from '../../shared/map-types.js'

const maxFunctions = 1500
const validTime = (value: number) => Number.isFinite(value) && value >= 0 && value < 86_400_000

// This is a transient set of observed functions. Coverage counters arrive
// in batches and cannot establish the order of calls or causality.
export class FunctionWatch {
  readonly state: FunctionWatchState
  private symbols = new Map<string, MapNode[]>()
  private known = new Set<string>()
  private hits = new Map<string, FunctionHit>()
  private routes = new Map<string, WatchedRequest>()
  private pending = new Map<number, { request: WatchedRequest; start: number }>()
  private reports = new Set<string>()

  constructor(graph: Diagram) {
    this.state = { mapId: graph.id, status: 'starting', revision: 0, paused: false, label: '',
      hits: [], requests: [], unmatched: 0, overflow: false }
    for (const node of graph.nodes) {
      if (!node.fn || node.fn.kind === 'module' || !node.source) continue
      this.known.add(node.id)
      const path = node.source.path
      if (!this.symbols.has(path)) this.symbols.set(path, [])
      this.symbols.get(path)!.push(node)
    }
  }

  reset(label = '') {
    this.hits.clear()
    this.routes.clear()
    this.pending.clear()
    delete this.state.selectedRequest
    this.state.requests = []
    this.reports.clear()
    this.state.hits = []
    this.state.label = label
    this.state.unmatched = 0
    this.state.overflow = false
    this.state.revision++
  }

  private hit(id: string, calls: number, reports: number, server = 0) {
    const entry = this.hits.get(id)
    if (entry) {
      entry.calls += calls
      if (server) entry.server = (entry.server ?? 0) + server
      entry.reports += reports
      entry.revision = this.state.revision
    } else if (this.hits.size < maxFunctions) {
      const hit = { id, calls, reports, ...(server && { server }), revision: this.state.revision }
      this.state.hits.push(hit)
      this.hits.set(id, hit)
    } else this.state.overflow = true
  }

  browser(counts: Map<string, number>, unmatched: number) {
    if (this.state.paused || this.state.status !== 'live') return false
    let changed = false
    for (const [id, calls] of counts) {
      if (!this.known.has(id) || !Number.isSafeInteger(calls) || calls <= 0) continue
      if (!changed) this.state.revision++
      changed = true
      this.hit(id, calls, 0)
    }
    if (Number.isSafeInteger(unmatched) && unmatched > 0) {
      if (!changed) this.state.revision++
      changed = true
      this.state.unmatched += unmatched
    }
    return changed
  }

  // Browser network IDs stay in the parent. The child only receives a
  // one-use random token and cannot supply labels, paths or HTTP status.
  request(id: number, method: string, url: string) {
    if (this.state.paused || this.state.status !== 'live' || this.pending.has(id)) return
    if (this.routes.size >= 24) {
      const last = this.state.requests.at(-1)
      if (last && !last.truncated) { last.truncated = true; this.state.revision++ }
      return
    }
    const parsed = URL.parse(url)
    if (!parsed) return
    const request: WatchedRequest = { method: method.slice(0, 12), path: parsed.pathname.slice(0, 160), steps: [] }
    const token = 'rf-' + randomUUID()
    this.routes.set(token, request)
    this.pending.set(id, { request, start: performance.now() })
    this.state.requests.push(request)
    this.state.revision++
    return token
  }

  complete(id: number, status: number | undefined, failed: boolean) {
    const pending = this.pending.get(id)
    if (!pending || this.state.paused) return false
    this.pending.delete(id)
    Object.assign(pending.request, { status, failed, elapsed: performance.now() - pending.start })
    this.state.revision++
    return true
  }

  initiators(token: string, ids: string[]) {
    const request = this.routes.get(token)
    if (!request || this.state.paused || request.initiators || !ids.length ||
        !ids.every(id => this.hits.get(id)?.calls)) return false
    request.initiators = ids
    this.state.revision++
    return true
  }

  backend(token: string, batch: BackendEvent[]) {
    const request = this.routes.get(token)
    if (!request || this.state.paused || this.state.status !== 'live' || request.serverMs !== undefined) return false
    const before = this.state.revision
    for (const event of batch) {
      if (!event || typeof event !== 'object') continue
      if (event.kind === 'receive' && !request.received) {
        request.received = true
        this.state.revision++
      } else if (!request.received) continue
      else if (event.kind === 'finish' && validTime(event.duration)) {
        request.serverMs = event.duration
        request.aborted = event.aborted === true
        this.state.revision++
        break
      } else if (event.kind === 'settle' && validTime(event.duration)) {
        const step = request.steps.find(s => s.kind === 'query' && s.index === event.index)
        if (step?.kind !== 'query' || step.duration !== undefined) continue
        step.duration = event.duration
        step.failed = event.failed === true
        this.state.revision++
      } else if (event.kind === 'truncated' || request.steps.length >= maxSteps) {
        if (!request.truncated) { request.truncated = true; this.state.revision++ }
      } else if (event.kind === 'enter' && this.known.has(event.id) && validTime(event.at)) {
        request.steps.push({ kind: 'enter', at: event.at, id: event.id })
        this.state.revision++
        this.hit(event.id, 0, 0, 1)
      } else if (event.kind === 'query' && Number.isSafeInteger(event.index) && validTime(event.at) &&
                 databaseEngines.some(x => x === event.engine) && databaseOperations.some(x => x === event.operation)) {
        const owner = event.owner && request.steps.some(step => step.kind === 'enter' && step.id === event.owner) ?
          event.owner : undefined
        request.steps.push({ kind: 'query', index: event.index, at: event.at, engine: event.engine, operation: event.operation, owner })
        this.state.revision++
      }
    }
    return this.state.revision !== before
  }

  // The preview bridge can report instrumented server steps. Only keep
  // source locations that resolve to one containing implementation. An
  // application-reported step is separate from a browser invocation.
  report(id: unknown, packet: unknown) {
    if (this.state.status !== 'live' ||
        typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,85}$/.test(id) ||
        typeof packet !== 'string' || packet.length > 65000) return false
    let message
    try { message = JSON.parse(packet) } catch { return false }
    if (message?.type === 'finish') this.reports.delete(id)
    if (this.state.paused) return false
    if (message?.type === 'start' && this.reports.size < 8) this.reports.add(id)
    if (message?.type !== 'step' || !this.reports.has(id)) return false
    const source = message.step?.source
    if (!source || !Number.isInteger(source.start) || !Number.isInteger(source.end) ||
        source.start < 1 || source.start > source.end) return false
    const matches = this.symbols.get(source.path)?.filter(node =>
      node.source!.start <= source.start && node.fn!.end >= source.end)
    if (!matches?.length) return false
    const inner = matches.filter(node => matches.every(other =>
      node.source!.start >= other.source!.start && node.fn!.end <= other.fn!.end))
    if (inner.length !== 1) return false
    this.state.revision++
    this.hit(inner[0].id, 0, 1)
    return true
  }
}
