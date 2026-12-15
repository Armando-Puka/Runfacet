import type { Trace } from './workspace.js'
import type { CapturedEvent } from './preview-tools.js'

export interface Source { path: string; start: number; end: number }
export type Stage = 'interface' | 'entry' | 'logic' | 'data' | 'integration' | 'result'
export type NodeKind = Stage | 'function' | 'module' | 'folder' | 'file'
export type Orientation = 'auto' | 'vertical' | 'horizontal'
export type Language = 'TypeScript' | 'JavaScript' | 'CSS' | 'Other'
export type Composition = Record<Language, number>

export interface MapNode {
  id: string
  kind: NodeKind
  label: string
  parent: string | null
  detail: string
  source?: Source | null
  stepIndex?: number
  // Folders and file ranges are navigational groups, never execution steps.
  files?: number
  imports?: number
  composition?: Composition
  range?: boolean
  warning?: string
  /** Number of drillable items, including top-level calls if present. */
  functionCount?: number
  sourceHash?: string
  fn?: {
    startOffset?: number
    endOffset?: number
    kind: 'function' | 'method' | 'constructor' | 'arrow' | 'callback' | 'module'
    signature: string
    exported: boolean
    async: boolean
    end: number
    inbound: number
    outbound: number
    recursive: boolean
  }
}

export interface Link { from: string; to: string }
export interface MapEdge extends Link {
  database?: boolean
  network?: boolean
  reason: string
  source?: Source
  /** Indices of the underlying file links for a connection between groups. */
  members?: number[]
  /** Call sites in the caller's file. Kept separate from folder summaries. */
  sites?: number[]
}

export interface ProjectStats {
  files: number
  modules: number
  imports: number
  skipped: number
  unresolved: number
  unparsed: number
  composition: Composition
  issues: string[]
  functionScan?: 'scanning' | 'ready' | 'error'
  functions?: number
  calls?: number
  crossFileCalls?: number
}

export interface Diagram {
  id: string
  title: string
  createdAt: number
  nodes: MapNode[]
  edges: MapEdge[]
  focus: string[]
  provenance?: 'inferred' | 'observed' | 'hypothetical' | 'static'
  traceId?: string
  entry?: string
  project?: ProjectStats
  limited?: boolean
  skipped?: number
}

export type ScanStatus =
  | { phase: 'scanning'; processed: number; total: number }
  | { phase: 'error'; message: string }
  | { phase: 'ready' }
  | { phase: 'empty'; skipped: number }

export interface TraceStep {
  label: string
  detail?: string
  branch?: string
  before?: unknown
  after?: unknown
  input?: unknown
  output?: unknown
}

export type RequestStep =
  | { kind: 'enter'; id: string; at: number }
  | { kind: 'query'; index: number; engine: string; operation: string; owner?: string; at: number; duration?: number; failed?: boolean }

export interface WatchedRequest {
  method: string
  path: string
  steps: RequestStep[]
  initiators?: string[]
  received?: boolean
  serverMs?: number
  aborted?: boolean
  status?: number
  elapsed?: number
  failed?: boolean
  truncated?: boolean
}

export interface FunctionHit {
  id: string
  calls: number
  reports: number
  server?: number
  revision: number
}

export interface FunctionWatchState {
  status: 'starting' | 'live' | 'error'
  mapId: string
  label: string
  revision: number
  paused: boolean
  unmatched: number
  overflow: boolean
  selectedRequest?: number
  requests: WatchedRequest[]
  hits: FunctionHit[]
}

export interface MapState {
  backend?: { entry: string; status: 'starting' | 'running' | 'error'; origin?: string; error?: string } | null
  preview?: string | null
  watch?: FunctionWatchState | null
  maps: Diagram[]
  mapId: string | null
  projectScan: ScanStatus
  scope: string | null
  nodeId: string | null
  source: Source | null
  activeNodeId: string | null
  relation: MapEdge | null
  focus: string[]
  events: CapturedEvent[]
  eventId: string | null
  traces: Trace[]
  traceId: string | null
  step: number
  playing: boolean
  following: boolean
  replay: boolean
}
