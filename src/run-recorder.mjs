import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { LiveTraces } from './traces.mjs'
import { alignRuns, preferredPair } from './run-comparison.mjs'
import { selectMap, selectStep } from './investigation.mjs'

export class RunRecorder {
  #state
  #notify
  #directory
  #file
  #live = new LiveTraces()
  #timer

  constructor(state, directory, notify) {
    this.#directory = directory
    this.#state = state
    this.#notify = notify
    this.#file = join(directory, state.repo.id + '.json')
    try {
      const saved = JSON.parse(readFileSync(this.#file, 'utf8'))
      if (saved.version !== 1 || saved.revision !== state.repo.revision) return
      state.maps = saved.maps
      state.mapId = saved.mapId
      state.traces = saved.traces
      state.traceId = saved.traceId
      state.focus = state.maps.find(map => map.id === state.mapId)?.focus ?? []
      if (state.traces.find(trace => trace.id === state.traceId)?.steps.length) selectStep(state, 0)
      if (saved.comparison) {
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
      const record = { version: 1, revision: repo.revision, maps: maps.filter(map => !map.traceId || keep.has(map.traceId)), mapId, traces: retained,
        traceId: retained.some(trace => trace.id === traceId) ? traceId : retained.at(-1)?.id, comparison }
      writeFileSync(this.#file + '.tmp', JSON.stringify(record), { mode: 0o600 })
      renameSync(this.#file + '.tmp', this.#file)
    } catch (error) { console.warn('Unable to save Runfacet investigation:', error.message) }
  }

  receive(id, serialized, browserAction) {
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 65_000) return
    try {
      const trace = this.#live.accept(id, JSON.parse(serialized), Buffer.byteLength(serialized), {
        revision: this.#state.repo.revision, browserAction,
      })
      if (trace) this.publish(trace)
    } catch { /* Ignore malformed trace packets from the preview producer. */ }
  }

  #traceMap(trace) {
    const state = this.#state
    const nodes = trace.steps.flatMap((step, index) => step.source ? [{
      id: 'step-' + index, label: step.label, detail: step.detail || 'Step recorded by the trace producer.',
      source: step.source, kind: step.after !== undefined ? 'data' : step.branch ? 'logic' : 'entry',
      parent: null, stepIndex: index,
    }] : []).slice(0, 24)
    if (!nodes.length) return
    const id = 'run-' + trace.id
    const map = { id, title: trace.title, traceId: trace.id, provenance: trace.provenance,
      nodes, edges: nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id,
        reason: 'Recorded after the preceding source-linked step.' })), focus: [], createdAt: trace.createdAt }
    const index = state.maps.findIndex(item => item.id === id)
    if (index === -1) state.maps = [...state.maps, map].slice(-40)
    else state.maps[index] = map
  }

  #focusMap(trace) {
    const current = this.#state.maps.find(map => map.id === this.#state.mapId)
    if (!current || current.traceId) selectMap(this.#state, 'run-' + trace.id)
  }

  publish(trace, open = false) {
    const state = this.#state
    const old = state.traces.find(item => item.id === trace.id)
    const follow = !state.replay && state.evidence !== 'compare' &&
      (open || !old || (state.traceId === trace.id && state.step >= (old.steps.length - 1)))
    state.traces = old ? state.traces.map(item => item.id === trace.id ? trace : item) : [...state.traces, trace].slice(-10)
    const retained = new Set(state.traces.map(item => item.id))
    state.maps = state.maps.filter(map => !map.traceId || retained.has(map.traceId))
    if (state.comparison && ![state.comparison.left, state.comparison.right].every(id => state.traces.some(item => item.id === id))) {
      state.comparison = null
    }
    this.#traceMap(trace)
    if (follow) {
      this.#focusMap(trace)
      this.pause()
      state.traceId = trace.id
      state.step = 0
      state.eventId = null
      state.evidence = 'run'
      if (trace.steps.length) selectStep(state, trace.steps.length - 1)
    }
    if (open) this.open(trace.id)
    if (trace.status !== 'recording') this.save()
    this.#notify()
  }

  open(id) {
    const state = this.#state
    const trace = state.traces.find(item => item.id === id)
    if (!trace) return
    this.#focusMap(trace)
    this.pause()
    Object.assign(state, { traceId: id, step: 0, eventId: null, replay: false, evidence: 'run' })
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

  compare(left, right, index, side) {
    const state = this.#state
    const a = state.traces.find(trace => trace.id === left && trace.status === 'complete')
    const b = state.traces.find(trace => trace.id === right && trace.status === 'complete')
    if (!a || !b || a === b) throw new Error('Choose two completed runs.')
    this.pause()
    const rows = alignRuns(a, b)
    const row = Number.isInteger(index) && rows[index] ? index : Math.max(0, rows.findIndex(item => item.diverged))
    state.comparison = { left, right, row }
    state.replay = false
    const aligned = rows[row]
    const preferLeft = aligned.right === null || (side === 'left' && aligned.left !== null)
    state.traceId = preferLeft ? left : right
    this.#focusMap(preferLeft ? a : b)
    selectStep(state, preferLeft ? aligned.left : aligned.right)
    state.evidence = 'compare'
    this.save()
  }

  seek(index) {
    this.pause()
    selectStep(this.#state, index)
  }

  togglePlayback() {
    const state = this.#state
    if (state.playing) {
      this.pause()
      return
    }
    const trace = state.traces.find(item => item.id === state.traceId)
    if (!trace?.steps.length || trace.status === 'recording') return
    state.replay = true
    state.playing = true
    if (state.step === trace.steps.length - 1) selectStep(state, 0)
    this.#timer = setInterval(() => {
      const next = state.step + 1
      if (next < trace.steps.length) selectStep(state, next)
      if (next >= trace.steps.length - 1) this.pause()
      this.#notify()
    }, 1050)
  }

  pause() {
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#state.playing = false
  }

  endCapture() {
    for (const trace of this.#live.end()) this.publish(trace)
  }

  close() {
    this.pause()
    this.endCapture()
  }
}
