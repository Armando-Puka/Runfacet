import type { Link } from './map-types.js'
import type { Size } from './preview-tools.js'
import type { Investigation, Reference, Panel, Evidence, Settings, ChatSummary, Repository } from './workspace.js'

export interface Recent {
  id: string
  title: string
  location: string
  kind: Exclude<Repository['kind'], 'experiment'>
  opened: number
  pinned: boolean
  startup: boolean
}
export type OpenRequest = { kind: 'local' } | { kind: 'experiment' | 'recent'; id: string } |
  { kind: 'remote' | 'pull'; url: string }
export interface Appearance { preference: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }
export interface LauncherData {
  experiments: { id: string; title: string; revision: string; at: number }[]
  recent: Recent[]
  warning: string
}
export interface WindowView extends LauncherData { panel: Panel | null; state: Investigation | null; appearance: Appearance }
export interface ChatChange extends Settings {
  id: string
  op: 'new' | 'open' | 'pin' | 'archive' | 'delete' | 'rename' | 'draft' | 'settings' |
    'version' | 'fork' | 'queue' | 'move-to-draft' | 'unqueue'
  messageId?: string
  text?: string
  version?: number
}
interface Payloads {
  dock: { panel: Panel }
  'focus-dock': { panel: Panel }
  'map-imports': { entry: string }
  map: { id: string }
  functions: { path: string }
  scope: { id: string | null }
  node: { id: string; project?: boolean; target?: string }
  edge: Link & { line?: number }
  focus: { clear: boolean }
  evidence: { tab: Evidence; index?: number }
  'open-source': { reference: Reference }
  chat: ChatChange
  ask: { text: string; chatId?: string; editId?: string; aboutEvent?: boolean }
  experiment: Payloads['ask']
  'open-experiment': { id: string }
  'start-backend': { entry: string; keepPreview?: boolean }
  attach: { url: string }
  'preview-size': { size?: Size | null }
  event: { id: string }
  trace: { id: string }
  step: { index: number }
  'event-step': { id: string }
  'preview-replay': { id: string }
  follow: { active?: boolean }
  replay: { active: boolean }
  compare: { left: string; right: string; row?: number; side?: 'left' | 'right' }
}
type Simple = 'refresh-project' | 'project-map' | 'clear-map-selection' | 'reveal-experiment' |
  'codex-status' | 'stop' | 'stop-backend' | 'cancel-connection' | 'preview-screenshot' | 'preview-back' |
  'preview-forward' | 'reload' | 'disconnect' | 'watch-functions' | 'stop-watch' | 'pause-watch' |
  'reset-watch' | 'capture' | 'clear-events' | 'import' | 'play'
export type Action = { name: Simple } | { [K in keyof Payloads]: { name: K } & Payloads[K] }[keyof Payloads]
export type ActionArgs = [name: Simple] | { [K in keyof Payloads]: [name: K, data: Payloads[K]] }[keyof Payloads]
export type ActionResult = string | boolean | null | undefined
export type Act = (...args: ActionArgs) => Promise<ActionResult>
export type Report = (error: unknown) => void
export type Reveal = (panel: Panel) => void
export interface Bridge {
  copyText(text: string): Promise<void>
  entryFiles(query: string): Promise<string[]>
  view(): Promise<WindowView>
  open(request: OpenRequest): Promise<boolean>
  changeWorkspace(id: string, op: 'pin' | 'remove' | 'startup'): Promise<Recent[]>
  showLauncher(): Promise<void>
  action(request: Action): Promise<ActionResult>
  openLink(href: string): Promise<void>
  findSources(query: string): Promise<string[]>
  searchChats(query: string): Promise<ChatSummary[]>
  chooseSource(folder: boolean): Promise<string[]>
  droppedSources(files: File[]): Promise<string[]>
  source(reference: Reference): Promise<{ path: string; first: number; last: number; lines: string[]; offset: number }>
  changes(path?: string): Promise<{ paths: string[] } | { path: string; patch: string; note?: string; reference?: Reference }>
  previewBounds(rect: Electron.Rectangle | null): Promise<void>
  onReveal(listener: Reveal): () => void
  onState(listener: (value: Investigation) => void): () => void
  setAppearance(value: Appearance['preference']): Promise<void>
  onAppearance(listener: (value: Appearance) => void): () => void
}

// The preload translates File objects and packs the two history arguments.
// Every other request crosses IPC with the same signature as the public API.
export interface Channels {
  view: Bridge['view']
  'copy-text': Bridge['copyText']
  'entry-files': Bridge['entryFiles']
  open: Bridge['open']
  'workspace-history': (change: { id: string; op: Parameters<Bridge['changeWorkspace']>[1] }) => Promise<Recent[]>
  launcher: Bridge['showLauncher']
  action: Bridge['action']
  'chat-link': Bridge['openLink']
  'find-sources': Bridge['findSources']
  'search-chats': Bridge['searchChats']
  'choose-source': Bridge['chooseSource']
  'dropped-sources': (paths: string[]) => Promise<string[]>
  source: Bridge['source']
  changes: Bridge['changes']
  'preview-bounds': Bridge['previewBounds']
  appearance: Bridge['setAppearance']
}

export interface Notifications {
  reveal: Panel
  state: Investigation
  appearance: Appearance
}

declare global {
  interface Window { runfacet: Bridge }
}
