import { Worker } from 'node:worker_threads'
import type { WorkerMessage } from './project-worker.js'
import type { Diagram, MapState } from '../shared/map-types.js'

export function installProjectMap(state: MapState, graph: Diagram) {
  const active = state.maps.find(map => map.id === state.mapId)
  const saved = state.maps.filter(map => !map.project)
  const ready = graph.nodes.length > 0
  state.maps = ready ? [graph, ...saved] : saved
  state.projectScan = ready ? { phase: 'ready' } : { phase: 'empty', skipped: graph.project!.skipped }

  // A scan can finish after the user has opened a focused map, a run, or
  // an independent source citation. Only update the project view itself.
  if (active && !active.project) return
  if (active && (state.nodeId || state.relation)) state.source = null
  Object.assign(state, { mapId: ready ? graph.id : null, scope: null, focus: [],
    nodeId: null, activeNodeId: null, relation: null })
}

export class ProjectIndex {
  private worker?: Worker

  constructor(private root: string, private state: MapState, private notify: () => void) {}

  scan() {
    if (this.worker) {
      if (this.state.projectScan.phase === 'scanning') return
      this.close()
    }
    this.state.projectScan = { phase: 'scanning', processed: 0, total: 0 }
    this.notify()
    let worker: Worker
    try {
      worker = new Worker(new URL('./project-worker.js', import.meta.url), {
        workerData: { root: this.root }, execArgv: [],
      })
    } catch {
      this.failed()
      return
    }
    this.worker = worker
    let provisional: Diagram | undefined
    worker.on('message', (message: WorkerMessage) => {
      if (this.worker !== worker) return
      if (message.type === 'progress') {
        this.state.projectScan = { phase: 'scanning', processed: message.processed, total: message.total }
      } else if (message.type === 'files') {
        provisional = message.map
        installProjectMap(this.state, message.map)
      } else {
        this.worker = undefined
        if (provisional) {
          // Preserve any user navigation since the import graph was displayed.
          this.state.maps = this.state.maps.map(map => map === provisional ? message.map : map)
        } else installProjectMap(this.state, message.map)
      }
      this.notify()
    })
    const failed = () => {
      if (this.worker !== worker) return
      if (!provisional) return this.failed()
      this.worker = undefined
      provisional.project!.functionScan = 'error'
      this.notify()
    }
    worker.once('error', failed)
    worker.once('exit', failed)
  }

  private failed() {
    this.worker = undefined
    this.state.projectScan = { phase: 'error', message: 'Could not index this checkout. Check that Git can read it and retry.' }
    this.notify()
  }

  close() {
    const active = this.worker
    this.worker = undefined
    if (active) {
      const pending = this.state.maps.find(map => map.project?.functionScan === 'scanning')
      if (pending) pending.project!.functionScan = 'error'
      void active.terminate()
    }
  }
}
