import type { Investigation, Trace } from '../../shared/workspace.js'
import type { CapturedEvent } from '../../shared/preview-tools.js'
import type { MapNode } from '../../shared/map-types.js'
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { LiveTraces } from './traces.js'
import { alignRuns, preferredPair } from '../../shared/run-comparison.js'
import { rememberMap, selectMap, selectStep } from './investigation.js'

type Archive = Pick<Investigation, 'maps' | 'mapId' | 'traces' | 'comparison'> & {
  version: 1
  revision: string | null
  traceId?: string | null
  showComparison?: boolean
}

export class RunRecorder {
  #state
  #notify
  #directory
  #file
  #live = new LiveTraces()
  #timer?: NodeJS.Timeout

  constructor(state: Investigation, directory: string, notify: () => void) {
    this.#directory = directory
    this.#state = state
    this.#notify = notify
    this.#file = join(directory, state.repo.id + '.json')
    try {
      const saved: Archive = JSON.parse(readFileSync(this.#file, 'utf8'))
      if (saved.version !== 1 || saved.revision !== state.repo.revision) return
      state.maps = saved.maps
      state.mapId = saved.mapId
      state.traces = saved.traces
      // Restore any steps omitted by the old 60-node display limit.
      for (const trace of state.traces) {
        const existing = state.maps.find(map => map.traceId === trace.id)
        if (existing && existing.nodes.length < trace.steps.length + Number(!!trace.browserAction)) this.#traceMap(trace)
      }
      state.traceId = saved.traceId ?? null
      state.focus = state.maps.find(map => map.id === state.mapId)?.focus ?? []
      if (state.maps.find(map => map.id === state.mapId)?.traceId && state.traces.find(trace => trace.id === state.traceId)?.steps.length) selectStep(state, 0)
      if (saved.comparison && saved.showComparison === false) state.comparison = saved.comparison
      else if (saved.comparison) {
        const { left, right, row } = saved.comparison
        this.compare(left, right, row)
      }
    } catch { /* A checkout without saved investigations starts in its overview. */ }
  }

  save() {
    const { repo, maps, mapId, traces, traceId, comparison } = this.#state
    try {
      mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
      const retained = traces.filter(trace => trace.status !== 'recording')
      const keep = new Set(retained.map(trace => trace.id))
      const savedMaps = maps.filter(map => !map.project && (!map.traceId || keep.has(map.traceId)))
      const record: Archive = { version: 1, revision: repo.revision, maps: savedMaps,
        mapId: savedMaps.some(map => map.id === mapId) ? mapId : null, traces: retained,
        traceId: retained.some(trace => trace.id === traceId) ? traceId : retained.at(-1)?.id,
        comparison, showComparison: this.#state.evidence === 'compare' }
      writeFileSync(this.#file + '.tmp', JSON.stringify(record), { mode: 0o600 })
      renameSync(this.#file + '.tmp', this.#file)
    } catch (error) { console.warn('Unable to save Runfacet investigation:', error instanceof Error ? error.message : String(error)) }
  }

  receive(id: unknown, serialized: unknown, browserAction?: Trace['browserAction']) {
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 65_000) return
    try {
      const trace = this.#live.accept(id, JSON.parse(serialized), Buffer.byteLength(serialized), {
        revision: this.#state.repo.revision, browserAction,
      })
      if (trace) this.publish(trace)
    } catch { /* Ignore malformed trace packets from the preview producer. */ }
  }

  #traceMap(trace: Trace) {
    const state = this.#state
    const nodes: MapNode[] = trace.steps.map((step, index) => ({
      id: 'step-' + index, label: step.label, detail: step.detail || 'Step recorded by the trace producer.',
      source: step.source, kind: step.stage ?? (step.after !== undefined ? 'data' : step.branch ? 'logic' : 'entry'),
      parent: null, stepIndex: index,
    }))
    if (trace.browserAction) nodes.unshift({
      id: 'browser-action', label: trace.browserAction.label, detail: 'Browser action at ' + trace.browserAction.path,
      source: null, kind: 'interface', parent: null, stepIndex: -1,
    })
    if (!nodes.length) return
    const id = 'run-' + trace.id
    const reason = trace.provenance === 'observed' ? 'Recorded after the preceding step.' : 'Next step in the supplied trace.'
    const map = { id, title: trace.title, traceId: trace.id, provenance: trace.provenance,
      nodes, edges: nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id,
        reason })), focus: [], createdAt: trace.createdAt }
    const index = state.maps.findIndex(item => item.id === id)
    if (index === -1) state.maps = rememberMap(state.maps, map)
    else state.maps[index] = map
  }

  #focusMap(trace: Trace) {
    const current = this.#state.maps.find(map => map.id === this.#state.mapId)
    if (!current || current.traceId || current.provenance === 'static' || current.entry) {
      const id = 'run-' + trace.id
      if (!this.#state.maps.some(map => map.id === id)) this.#traceMap(trace)
      if (current?.id !== id) selectMap(this.#state, id)
    }
  }

  publish(trace: Trace, open = false) {
    const state = this.#state
    const old = state.traces.find(item => item.id === trace.id)
    const follow = state.following && !['starting', 'live'].includes(state.watch?.status ?? '') && !state.replay && state.evidence !== 'compare' &&
      (open || !old || (state.traceId === trace.id && state.step >= (old.steps.length - 1)))
    state.traces = old ? state.traces.map(item => item.id === trace.id ? trace : item) : [...state.traces, trace].slice(-10)
    const retained = new Set(state.traces.map(item => item.id))
    state.maps = state.maps.filter(map => !map.traceId || retained.has(map.traceId))
    if (state.comparison && ![state.comparison.left, state.comparison.right].every(id => state.traces.some(item => item.id === id))) {
      state.comparison = null
    }
    this.#traceMap(trace)
    if (open) this.open(trace.id)
    else if (follow) {
      this.#focusMap(trace)
      this.pause()
      state.traceId = trace.id
      state.step = 0
      state.eventId = null
      if (!['payload', 'state-changes'].includes(state.evidence)) state.evidence = 'run'
      if (trace.steps.length) selectStep(state, trace.steps.length - 1)
      else if (trace.browserAction && state.mapId === 'run-' + trace.id) {
        Object.assign(state, { activeNodeId: 'browser-action', nodeId: 'browser-action', focus: ['browser-action'] })
      }
    }
    if (trace.status !== 'recording') this.save()
    this.#notify()
  }

  open(id: string) {
    const state = this.#state
    const trace = state.traces.find(item => item.id === id)
    if (!trace) return
    this.#focusMap(trace)
    this.pause()
    Object.assign(state, { traceId: id, step: 0, eventId: null, replay: false, following: false, evidence: 'run' })
    selectStep(state, 0)
  }

  showComparison() {
    const state = this.#state
    if (state.comparison) {
      const { left, right, row } = state.comparison
      this.compare(left, right, row)
    } else {
      const [left, right] = preferredPair(state.traces.filter(trace => trace.status === 'complete'))
      if (left && right) this.compare(left.id, right.id)
      else state.evidence = 'compare'
    }
  }

  compare(left: string, right: string, index?: number, side?: 'left' | 'right') {
    const state = this.#state
    const a = state.traces.find(trace => trace.id === left && trace.status === 'complete')
    const b = state.traces.find(trace => trace.id === right && trace.status === 'complete')
    if (!a || !b || a === b) throw new Error('Choose two completed runs.')
    this.pause()
    const rows = alignRuns(a, b)
    const row = index !== undefined && Number.isInteger(index) && rows[index] ? index : Math.max(0, rows.findIndex(item => item.diverged))
    state.comparison = { left, right, row }
    state.following = false
    state.replay = false
    const aligned = rows[row]
    const preferLeft = aligned.right === null || (side === 'left' && aligned.left !== null)
    state.traceId = preferLeft ? left : right
    this.#focusMap(preferLeft ? a : b)
    selectStep(state, preferLeft ? aligned.left! : aligned.right!)
    state.evidence = 'compare'
    this.save()
  }

  seek(index: number) {
    const trace = this.#state.traces.find(item => item.id === this.#state.traceId)
    if (!Number.isInteger(index) || !trace?.steps[index]) return
    this.pause()
    const tab = this.#state.evidence
    this.#focusMap(trace)
    if (['run', 'state-changes', 'payload'].includes(tab)) this.#state.evidence = tab
    this.#state.following = false
    selectStep(this.#state, index)
  }

  togglePlayback() {
    const state = this.#state
    if (state.playing) {
      this.pause()
      return
    }
    const trace = state.traces.find(item => item.id === state.traceId)
    const events = state.eventId ? [...state.events].reverse() : null
    const length = events ? events.length : trace?.steps.length ?? 0
    if (!length || (!events && trace?.status === 'recording')) return
    if (!events && state.maps.find(map => map.id === state.mapId)?.provenance === 'static') this.seek(state.step)
    const apply = (index: number) => events ? this.#selectBrowserEvent(events[index]) : selectStep(state, index)
    let cursor = events ? events.findIndex(event => event.id === state.eventId) : state.step
    state.replay = true
    state.playing = true
    state.following = false
    if (cursor >= length - 1) { cursor = 0; apply(cursor) }
    this.#timer = setInterval(() => {
      if (++cursor < length) apply(cursor)
      if (cursor >= length - 1) this.pause()
      this.#notify()
    }, 1050)
  }

  pause() {
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#state.playing = false
  }

  inspectEvent(event: CapturedEvent) {
    const state = this.#state
    const linked = event.actionId && state.traces.findLast(trace => trace.browserAction?.id === event.actionId)
    if (linked) this.open(linked.id)
    else {
      this.pause()
      state.replay = false
      this.#selectBrowserEvent(event)
    }
    state.following = false
  }

  #selectBrowserEvent(event: CapturedEvent) {
    Object.assign(this.#state, { eventId: event.id, source: null, directory: null, nodeId: null,
      activeNodeId: null, focus: [], relation: null, evidence: 'payload' })
  }

  seekEvent(id: string) {
    const event = this.#state.events.find(item => item.id === id)
    if (!event) return
    this.pause()
    this.#state.following = false
    this.#selectBrowserEvent(event)
  }

  setFollowing(following: boolean) {
    const state = this.#state
    state.following = following
    if (!following) return
    this.pause()
    state.replay = false
    const event = state.events.find(item => item.kind !== 'http') ?? state.events[0]
    const trace = state.traces.findLast(item => item.live)
    if (event && (!trace || event.at > trace.createdAt)) this.inspectEvent(event)
    else if (trace) {
      this.open(trace.id)
      if (trace.steps.length) selectStep(state, trace.steps.length - 1)
    }
    state.following = true
  }

  endCapture() {
    for (const trace of this.#live.end()) this.publish(trace)
  }

  close() {
    this.pause()
    this.endCapture()
  }
}
