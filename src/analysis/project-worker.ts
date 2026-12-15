import { parentPort, workerData } from 'node:worker_threads'
import { buildProjectMap } from './import-map.js'
import type { Diagram } from '../shared/map-types.js'

export type WorkerMessage =
  | { type: 'progress'; processed: number; total: number }
  | { type: 'files' | 'complete'; map: Diagram }

function send(message: WorkerMessage) {
  parentPort!.postMessage(message)
}

let last = 0
const map = await buildProjectMap({ root: workerData.root }, (processed, total) => {
  if (Date.now() - last < 250) return
  last = Date.now()
  send({ type: 'progress', processed, total })
}, map => send({ type: 'files', map }))
send({ type: 'complete', map })
