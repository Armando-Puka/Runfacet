import type { Trace, Step, Repository } from '../../shared/workspace.js'
import { text, record, reference, kinds } from './validation.js'
import { randomUUID } from 'node:crypto'
import { readSource } from '../repository.js'

const origins: Trace['provenance'][] = ['observed', 'inferred', 'hypothetical']
const runId = /^[a-zA-Z0-9_-]{1,85}$/
const limit = 360_000
const maxLiveSteps = 120

function checkpoint(value: unknown) {
  if (value === undefined) return undefined
  if (!record(value) || !Array.isArray(value.fields) || value.fields.length > 12) throw new Error('Invalid checkpoint fields.')
  return {
    title: text(value.title, 120, 'checkpoint title'),
    message: text(value.message, 320, 'checkpoint description', true),
    fields: value.fields.map((field: unknown) => {
      if (!record(field)) throw new Error('Invalid checkpoint field.')
      return { label: text(field.label, 80, 'field label'), value: text(field.value, 160, 'field value') }
    }),
  }
}

function snapshot(value: unknown, depth = 0): unknown {
  if (value === undefined || value === null || typeof value !== 'object') return value
  if (depth >= 18) throw new Error('Trace values are nested too deeply.')
  if (Array.isArray(value)) return value.map(item => snapshot(item, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, depth + 1)]))
}

function traceStep(step: unknown): Step {
  if (!record(step)) throw new Error('Invalid step.')
  return {
    label: text(step.label, 160, 'step label'),
    detail: text(step.detail, 700, 'step detail', true) ?? '',
    key: text(step.key, 100, 'step key', true),
    branch: text(step.branch, 100, 'branch', true),
    stage: kinds.find(kind => kind === step.stage),
    source: step.source ? reference(step.source) : null,
    input: snapshot(step.input), output: snapshot(step.output), before: snapshot(step.before), after: snapshot(step.after),
    checkpoint: checkpoint(step.checkpoint),
  }
}

function header(data: Record<string, unknown>) {
  return {
    title: text(data.title, 130, 'trace title'),
    operation: text(data.operation, 120, 'operation', true),
    seed: text(data.seed, 160, 'run seed', true),
  }
}

export async function validateTrace(workspace: Repository, data: unknown) {
  const provenance = record(data) && origins.find(origin => origin === data.provenance)
  if (!record(data) || data.version !== 1 || !provenance) throw new Error('Use a Runfacet v1 trace with observed, inferred, or hypothetical provenance.')
  if (data.revision !== undefined && data.revision !== workspace.revision) throw new Error('This trace was recorded for a different revision.')
  if (!Array.isArray(data.steps) || !data.steps.length || data.steps.length > 300) throw new Error('Use between 1 and 300 trace steps.')
  const steps = data.steps.map(traceStep)
  await Promise.all(steps.map(step => step.source && readSource(workspace, step.source)))
  const trace: Trace = { ...header(data), id: randomUUID(), provenance, status: 'complete',
    revision: workspace.revision, outcome: text(data.outcome, 120, 'outcome', true), steps, createdAt: Date.now() }
  if (Buffer.byteLength(JSON.stringify(trace)) > limit) throw new Error('This normalized trace exceeds the storage limit.')
  return trace
}

export class LiveTraces {
  #active = new Map<string, { trace: Trace; bytes: number }>()

  accept(id: unknown, packet: unknown, bytes: number, context: Pick<Trace, 'revision' | 'browserAction'>): Trace | null {
    if (typeof id !== 'string' || !runId.test(id) || !record(packet)) return null
    if (packet.type === 'start') {
      if (this.#active.has(id) || this.#active.size >= 8) return null
      const trace: Trace = { ...header(packet), id: randomUUID(), browserAction: context.browserAction, provenance: 'observed',
        status: 'recording', live: true, revision: context.revision, steps: [], createdAt: Date.now() }
      this.#active.set(id, { trace, bytes })
      return trace
    }
    const run = this.#active.get(id)
    if (!run) return null
    if (packet.type === 'step' && run.trace.steps.length < maxLiveSteps && run.bytes + bytes <= limit) {
      run.bytes += bytes
      run.trace = { ...run.trace, steps: [...run.trace.steps, traceStep(packet.step)] }
    } else if (packet.type === 'finish') {
      this.#active.delete(id)
      return { ...run.trace, status: run.trace.steps.length && packet.incomplete !== true ? 'complete' : 'incomplete',
        outcome: text(packet.outcome, 120, 'outcome', true) }
    } else if (packet.type === 'step') {
      this.#active.delete(id)
      return { ...run.trace, status: 'incomplete', outcome: 'Capture limit reached' }
    } else return null
    return run.trace
  }

  end() {
    const runs = [...this.#active.values()].map<Trace>(({ trace }) => ({ ...trace, status: 'incomplete', outcome: 'Capture ended' }))
    this.#active.clear()
    return runs
  }
}
