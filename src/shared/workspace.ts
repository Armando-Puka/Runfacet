import type { MapState, Source, Stage, TraceStep } from './map-types.js'
import type { CapturedEvent, Size } from './preview-tools.js'

export type Panel = 'map' | 'chat' | 'preview' | 'evidence'
export type View = Panel | 'all'
export type Evidence = 'source' | 'changes' | 'state-changes' | 'payload' | 'run' | 'compare' | 'requests'
export type Reference = Pick<Source, 'path'> & Partial<Source> & { type?: 'source' | 'directory' }
export interface Repository {
  id: string
  title: string
  root: string
  kind: 'local' | 'remote' | 'pull' | 'experiment'
  branch: string
  revision: string | null
  base?: string
  source?: string
  managed?: boolean
  scratch?: string
}

export interface Step extends TraceStep {
  key?: string
  stage?: Stage
  source: Source | null
  checkpoint?: { title: string; message?: string; fields: { label: string; value: string }[] }
}
export interface Trace {
  id: string
  createdAt: number
  title: string
  operation?: string
  seed?: string
  revision: string | null
  provenance: 'inferred' | 'observed' | 'hypothetical'
  status: 'recording' | 'complete' | 'incomplete'
  steps: Step[]
  live?: boolean
  outcome?: string
  browserAction?: Pick<CapturedEvent, 'id' | 'label' | 'path'>
}

export interface Settings { model?: string; effort?: string }
export interface Model {
  id: string
  name: string
  description: string
  isDefault: boolean
  efforts: { id: string; description: string }[]
  defaultEffort?: string
}
export interface Command {
  id: string
  command: string
  kind?: string
  status: string
  exitCode?: number | null
  order: number
}
export interface Part { id: string; text: string; order: number; phase?: string }
export interface Prompt { id: string; role: 'user'; text: string; started: number }
export interface Reply extends Settings {
  id: string
  role: 'assistant'
  started: number
  finished?: number
  text?: string
  error?: string
  parts: Part[]
  commands: Command[]
  mapIds: string[]
  experiment?: string
  usage?: { used: number; limit: number }
}
export type Message = Prompt | Reply
export interface Queued { id: string; text: string; settings: Settings; paused?: boolean }
export interface ChatSummary {
  id: string
  title: string
  pinned?: boolean
  archived?: boolean
  updated: number
  hasDraft: boolean
  queued: number
  snippet?: string
}
export interface Investigation extends MapState {
  repo: Omit<Repository, 'root' | 'scratch' | 'managed'>
  cachedProject?: string
  detached: Panel[]
  directory: { path: string; entries: Reference[] } | null
  evidence: Evidence
  comparison: { left: string; right: string; row: number } | null
  capture: boolean
  previewSize?: Size | null
  previewNav?: { back?: boolean; forward?: boolean; loading?: boolean; failed: boolean } | null
  messages: Message[]
  chats: ChatSummary[]
  models: Model[]
  settings: Settings
  queue: Queued[]
  chatId: string
  runningChat: string | null
  draft: string
  archived?: boolean
  chatVersions: Record<string, { index: number; count: number }>
  status: 'idle' | 'preparing' | 'thinking' | 'working'
  codex: 'checking' | 'ready' | 'sign-in' | 'unavailable'
  chatWarning?: string
  catalogError?: boolean
}
