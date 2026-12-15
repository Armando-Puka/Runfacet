import type { Investigation, Panel, Reply, Repository, Settings } from '../shared/workspace.js'
import type { Action, Appearance, Channels, Notifications, OpenRequest } from '../shared/bridge.js'
import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, session, shell } from 'electron'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { Conversations, modelOptions, recentContext } from './chat/conversations.js'
import { findSources, localRepository, importRepository, readSource, readChanges, createExperiment, listExperiments, loadExperiment, resolveReference, openWorkspaceFile } from './repository.js'
import { createInvestigation, rememberMap, selectMap, validateMap, validateTrace, panels } from './runs/investigation.js'
import { linkDestination } from '../shared/references.js'
import { Codex } from './chat/codex.js'
import { buildImportMap, entryFiles } from '../analysis/import-map.js'
import { ProjectIndex } from '../analysis/project-index.js'
import { WorkspaceHistory, reopenLocal } from './workspace-history.js'
import { record, reference } from './runs/validation.js'
import { RunRecorder } from './runs/run-recorder.js'
import { validSize } from '../shared/preview-tools.js'
import { LocalPreview, registerInteractions } from './preview/preview.js'

class Project {
  repo: Repository
  state: Investigation
  docks = new Map<Panel, BrowserWindow>()
  codex = new Codex()
  closed = false
  scheduled = false
  attaching = false
  chats: Conversations
  traces: RunRecorder
  preview: LocalPreview
  index: ProjectIndex
  window: BrowserWindow

  constructor(repo: Repository) {
    this.repo = repo
    const state = this.state = createInvestigation(repo)
    const notify = () => broadcast(this)
    this.chats = new Conversations(state, join(app.getPath('userData'), 'chats'))
    this.traces = new RunRecorder(state, join(app.getPath('userData'), 'investigations'), notify)
    this.preview = new LocalPreview(state, notify, this.traces)
    this.index = new ProjectIndex(repo.root, state, notify)
    this.window = createWindow(repo.title + ' · Runfacet', 1490, 950, this)
  }
}

interface Sender {
  window: BrowserWindow
  project: Project | null
  panel: Panel | null
  projectMap?: string
}

app.setName('Runfacet')
const icon = fileURLToPath(new URL('../runfacet.png', import.meta.url))
const ui = fileURLToPath(new URL('../renderer/index.html', import.meta.url))
const preload = fileURLToPath(new URL('../preload/preload.cjs', import.meta.url))
const projects = new Map<string, Project>()
const senders = new Map<number, Sender>()
let launcher: BrowserWindow | null, history: WorkspaceHistory
let launcherWarning = ''
let importing = false
let shuttingDown = false
const importRoots = new Set<string>()
const experimentDirectory = () => join(app.getPath('userData'), 'experiments')
const appearances = new Set(['dark', 'light', 'system'])
let appearance: Appearance['preference'] = 'system'

function appearanceFile() {
  return join(app.getPath('userData'), 'appearance.json')
}

function loadAppearance() {
  try {
    const value: unknown = JSON.parse(readFileSync(appearanceFile(), 'utf8'))
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch { return 'system' }
}

function applyAppearance(value: Appearance['preference']) {
  if (!appearances.has(value)) throw new Error('Choose Light, Dark, or System appearance.')
  const file = appearanceFile()
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 })
  renameSync(file + '.tmp', file)
  appearance = value
  publishAppearance()
}

function appearanceState(): Appearance {
  return {
    preference: appearance,
    resolved: appearance === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : appearance,
  }
}

function chromeBackground() {
  if (process.platform === 'darwin') return '#00000000'
  return appearanceState().resolved === 'dark' ? '#121214' : '#ffffff'
}

function notify<K extends keyof Notifications>(window: BrowserWindow, name: K, data: Notifications[K]) {
  window.webContents.send('runfacet:' + name, data)
}

function publishAppearance() {
  const state = appearanceState()
  for (const { window } of senders.values()) {
    if (window.isDestroyed()) continue
    window.setBackgroundColor(chromeBackground())
    notify(window, 'appearance', state)
  }
}

function createWindow(title: string, width: number, height: number, project: Project | null = null, panel: Panel | null = null) {
  const window = new BrowserWindow({
    title, width, height, icon, minWidth: project && !panel ? 760 : 420, minHeight: 420,
    vibrancy: process.platform === 'darwin' ? 'sidebar' : undefined,
    backgroundColor: chromeBackground(), trafficLightPosition: { x: 14, y: 14 },
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, navigateOnDragDrop: false },
  })
  const id = window.webContents.id
  senders.set(id, { window, project, panel })
  window.on('closed', () => senders.delete(id))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-attach-webview', event => event.preventDefault())
  void window.loadFile(ui)
  return window
}

function showLauncher() {
  if (launcher && !launcher.isDestroyed()) { launcher.focus(); return }
  launcher = createWindow('Open workspace · Runfacet', 680, history.list().length ? 690 : 560)
  launcher.once('closed', () => { launcher = null; launcherWarning = '' })
}

function broadcast(project: Project) {
  if (project.closed || project.scheduled) return
  project.scheduled = true
  setTimeout(() => {
    project.scheduled = false
    // Send each phase of the project index once per window,
    // not with every streamed chat delta and replay frame.
    const state = project.state
    const overview = state.maps.find(map => map.project)
    const version = overview && overview.id + ':' + overview.project?.functionScan
    const delta = overview && { ...state, maps: state.maps.filter(map => !map.project), cachedProject: overview.id }
    for (const window of [project.window, ...project.docks.values()]) {
      if (window.isDestroyed()) continue
      const sender = senders.get(window.webContents.id)
      if (!sender) continue
      notify(window, 'state', delta && sender.projectMap === version ? delta : state)
      sender.projectMap = version
    }
  }, 25)
}

function rememberWorkspace(repo: Repository) {
  try { history.remember(repo) }
  catch { launcherWarning = 'Could not save workspace history. Check disk space and permissions.' }
}

function openProject(repo: Repository) {
  const existing = projects.get(repo.id)
  if (existing) {
    if (existing.window.isMinimized()) existing.window.restore()
    existing.window.focus()
    rememberWorkspace(existing.repo)
    if (repo.managed) void cleanImport(repo.root)
    return existing
  }
  const project = new Project(repo)
  project.index.scan()
  projects.set(repo.id, project)
  rememberWorkspace(repo)
  project.window.once('closed', () => {
    project.closed = true
    project.index.close()
    projects.delete(repo.id)
    project.chats.flush()
    project.codex.close()
    project.traces.close()
    project.preview.close()
    for (const dock of project.docks.values()) dock.close()
    if (repo.managed) void cleanImport(repo.root)
  })
  void checkCodex(project)
  return project
}

async function cleanImport(root: string) {
  try {
    await rm(root, { recursive: true, force: true, maxRetries: 2 })
    importRoots.delete(root)
  } catch { /* Retain the path for cleanup on exit. */ }
}

async function checkCodex(project: Project) {
  try { project.state.codex = await project.codex.status() ? 'ready' : 'sign-in' }
  catch { project.state.codex = 'unavailable' }
  broadcast(project)
  if (project.state.codex !== 'ready') return
  try {
    project.state.models = await project.codex.models()
    project.state.catalogError = !project.state.models.length
  } catch { project.state.catalogError = true }
  broadcast(project)
}

type ResponseFor<K extends keyof Channels> = Awaited<ReturnType<Channels[K]>>
function handle<K extends keyof Channels>(name: K,
  callback: (sender: Sender, input: Parameters<Channels[K]>[0]) => ResponseFor<K> | Promise<ResponseFor<K>>) {
  ipcMain.handle('runfacet:' + name, async (event, value) => {
    const sender = senders.get(event.sender.id)
    if (!sender || event.senderFrame !== event.sender.mainFrame || !event.senderFrame.url.startsWith('file:')) {
      throw new Error('This action requires a Runfacet window.')
    }
    return callback(sender, value)
  })
}

function projectOf(sender: Sender) {
  if (!sender.project || sender.project.closed) throw new Error('Open a workspace first.')
  return sender.project
}

async function openWorkspace({ window }: Sender, request: OpenRequest) {
  if (importing) throw new Error('A workspace is already opening.')
  importing = true
  try {
    let repo
    if (request?.kind === 'recent') {
      const item = history.get(request.id)
      if (item.kind === 'local') repo = await reopenLocal(item.source)
      else request = { kind: item.kind, url: item.source }
    }
    if (request?.kind === 'experiment') {
      repo = await loadExperiment(experimentDirectory(), request.id)
    } else if (request?.kind === 'local') {
      const result = await dialog.showOpenDialog(window, { title: 'Open a Git repository', properties: ['openDirectory'] })
      if (result.canceled) return false
      repo = await localRepository(result.filePaths[0])
    } else if (!repo) {
      if (!('url' in request) || typeof request.url !== 'string' || request.url.length > 1800) throw new Error('Enter a repository or pull request URL.')
      repo = await importRepository(request.kind, request.url, join(app.getPath('userData'), 'checkouts'))
      importRoots.add(repo.root)
    }
    openProject(repo)
    if (launcher && !launcher.isDestroyed()) launcher.close()
    return true
  } finally { importing = false }
}

function toggleDock(project: Project, panel: Panel) {
  if (!panels.includes(panel)) return
  if (project.docks.has(panel)) { project.docks.get(panel)?.close(); return }
  const titles = { map: 'System map', chat: 'Codex', evidence: 'Evidence', preview: 'App preview' }
  const dock = createWindow(titles[panel] + ' · ' + project.repo.title, panel === 'chat' ? 540 : 925, 680, project, panel)
  project.docks.set(panel, dock)
  project.state.detached = [...project.docks.keys()]
  dock.on('close', () => { if (panel === 'preview') project.preview.position(dock, null) })
  dock.once('closed', () => {
    project.docks.delete(panel)
    project.state.detached = [...project.docks.keys()]
    broadcast(project)
  })
}

function prompt(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 32000) throw new Error('Enter a question of up to 32,000 characters.')
  return value.trim()
}

async function startExperiment(project: Project, value: string) {
  if (project.state.status !== 'idle') throw new Error('An investigation is already running.')
  const question = prompt(value)
  const settings = selectedOptions(project.state)
  const message = project.chats.begin(question, settings)
  project.state.status = 'preparing'
  broadcast(project)
  try {
    const repo = await createExperiment(project.repo, experimentDirectory())
    message.experiment = repo.id
    message.text = 'Created a separate checkout from ' + repo.revision.slice(0, 8) + '. Follow Codex and inspect changes in the experiment window.'
    if (!project.closed) {
      const child = openProject(repo)
      void ask(child, question, false, settings)
    }
  } catch (error) {
    message.error = error instanceof Error ? error.message : String(error)
  } finally {
    project.chats.finish(message)
    broadcast(project)
  }
}

async function openChatLink(project: Project, href: string) {
  const target = linkDestination(href)
  if (!target) throw new Error('This link is unavailable.')
  if (target.type === 'external') return shell.openExternal(target.url)
  const opened = await resolveReference(project.repo, target)
  Object.assign(project.state, { source: null, directory: null, ...opened, evidence: 'source', nodeId: null, relation: null })
  project.docks.get('evidence')?.focus()
  broadcast(project)
}

async function sourceReferences(project: Project, paths: string[]) {
  if (!Array.isArray(paths) || paths.length > 16) throw new Error('Choose up to 16 files or folders.')
  return Promise.all(paths.map(async path => {
    if (typeof path !== 'string' || !path) throw new Error('Choose files or folders from this checkout.')
    const opened = await resolveReference(project.repo, { type: 'source', path })
    return opened.source ? opened.source.path : opened.directory.path + '/'
  }))
}

async function chooseSource(sender: Sender, folder: boolean) {
  const project = projectOf(sender)
  const result = await dialog.showOpenDialog(sender.window, {
    defaultPath: project.repo.root, properties: [folder === true ? 'openDirectory' : 'openFile', 'multiSelections'],
  })
  return result.canceled ? [] : sourceReferences(project, result.filePaths)
}

function selectedOptions(state: Investigation, options = state.settings) {
  const model = options.model ?? state.models.find(entry => entry.isDefault)?.id
  return modelOptions(state.models, model, options.effort)
}

function ask(project: Project, text: string, aboutEvent: boolean, settings = selectedOptions(project.state), editId?: string) {
  const { state } = project
  if (state.status !== 'idle') throw new Error('An investigation is already running.')
  const question = prompt(text)
  const message = project.chats.begin(question, settings, editId)
  if (editId !== undefined) project.codex.forget(state.chatId)
  state.status = 'thinking'
  broadcast(project)
  return runTurn(project, question, aboutEvent, settings, message)
}

async function runTurn(project: Project, question: string, aboutEvent: boolean, settings: Settings, message: Reply) {
  const { state, repo } = project
  const event = aboutEvent ? state.events.find(item => item.id === state.eventId) : null
  const chatId = state.chatId
  const history = recentContext(state.messages.slice(0, -2))
  let order = 0
  const selected = state.maps.find(map => map.id === state.mapId)?.nodes.find(node => node.id === state.nodeId)
  const trace = state.traces.find(item => item.id === state.traceId)
  const step = trace?.steps[state.step]
  try {
    await project.codex.ask(repo, question, {
      selectedSource: selected?.source,
      selectedStep: step ? { label: step.label, branch: step.branch, source: step.source, provenance: trace?.provenance } : undefined,
      comparedRuns: state.evidence === 'compare' && state.comparison ? [state.comparison.left, state.comparison.right]
        .map(id => state.traces.find(run => run.id === id)).filter(run => !!run)
        .map(run => ({ title: run.title, outcome: run.outcome, seed: run.seed, provenance: run.provenance })) : undefined,
      browserEvent: event ? { kind: event.kind, path: event.path, method: event.method, status: event.status, control: event.control } : undefined,
    }, update => {
      if (update.type === 'usage') message.usage = { used: update.used, limit: update.limit }
      if (update.type === 'status') state.status = update.value
      if (update.type === 'command') {
        const command = message.commands.find(item => item.id === update.id)
        if (command) Object.assign(command, update)
        else message.commands = [...message.commands, { ...update, order: order++ }].slice(-30)
      }
      if (update.type === 'message') {
        let part = message.parts.find(item => item.id === update.id)
        if (!part && message.parts.length < 25) {
          part = { id: update.id, text: '', order: order++ }
          message.parts.push(part)
        }
        if (part) {
          if (update.phase) part.phase = update.phase
          if (typeof update.value === 'string') part.text = ((update.append ? part.text : '') + update.value).slice(0, 30_000)
        }
      }
      broadcast(project)
    }, async (tool, arguments_) => {
      if (tool === 'publish_map') {
        const map = await validateMap(repo, arguments_)
        project.preview.stopWatch()
        project.traces.pause()
        state.maps = rememberMap(state.maps, map)
        message.mapIds.push(map.id)
        selectMap(state, map.id)
        project.traces.save()
        broadcast(project)
        return 'Opened a source-backed map with ' + map.nodes.length + ' nodes.'
      }
      if (tool === 'import_experiment_trace' && repo.kind === 'experiment') {
        if (!record(arguments_)) throw new Error('Invalid trace reference.')
        const raw = await openWorkspaceFile(repo, arguments_.path, 400_000)
        const trace = await validateTrace(repo, JSON.parse(raw))
        project.preview.stopWatch()
        project.traces.publish(trace, true)
        const previous = state.traces.findLast(item => item.id !== trace.id && item.status === 'complete' &&
          item.operation && item.operation === trace.operation && item.seed && item.seed === trace.seed)
        if (previous) project.traces.compare(previous.id, trace.id)
        broadcast(project)
        return 'Opened trace ' + trace.title + ' (' + trace.steps.length + ' steps).'
      }
      if (tool === 'show_source') {
        const source = await readSource(repo, reference(arguments_))
        state.source = { path: source.path, start: source.first, end: source.last }
        state.directory = null
        state.nodeId = state.relation = null
        state.evidence = 'source'
        broadcast(project)
        return 'Opened the cited source range.'
      }
      throw new Error('Unknown Runfacet tool.')
    }, { chatId, history, ...settings })
    state.codex = 'ready'
  } catch (error) {
    message.error = error instanceof Error ? error.message : String(error)
  } finally {
    const record = project.chats.finish(message)
    const next = record.queue.find(task => !task.paused)
    if (next && !project.closed) {
      try {
        const options = selectedOptions(state, next.settings)
        record.queue.splice(record.queue.indexOf(next), 1)
        void ask(project, next.text, false, options)
      } catch {
        for (const task of record.queue) task.paused = true
        project.chats.save(record)
      }
    }
    broadcast(project)
  }
}

async function importTrace(project: Project, window: BrowserWindow) {
  const result = await dialog.showOpenDialog(window, {
    title: 'Import Runfacet trace', properties: ['openFile'], filters: [{ name: 'Runfacet trace', extensions: ['json'] }],
  })
  if (result.canceled) return
  const path = result.filePaths[0]
  if ((await stat(path)).size > 512_000) throw new Error('Import a trace under 512 KB.')
  const data = JSON.parse(await readFile(path, 'utf8'))
  const trace = await validateTrace(project.repo, data)
  // An explicit import opens the run itself. The source map stays in history.
  project.state.mapId = null
  project.traces.publish(trace, true)
}

async function action(sender: Sender, request: Action) {
  const project = projectOf(sender)
  const { state } = project
  const map = state.maps.find(item => item.id === state.mapId)
  // Explicit navigation exits live profiling. Selecting a card or edge
  // instead freezes the current sample so its evidence stays in view.
  if (state.watch) {
    if (['map', 'map-imports', 'project-map', 'refresh-project', 'scope', 'functions', 'trace', 'import', 'compare',
      'event', 'play', 'preview-replay', 'event-step', 'step', 'replay', 'follow'].includes(request?.name) ||
      request?.name === 'evidence' && request.tab === 'compare') {
      project.preview.stopWatch()
      broadcast(project)
    } else if (request?.name === 'node' || request?.name === 'edge') state.watch.paused = true
  }
  switch (request?.name) {
    case 'dock': toggleDock(project, request.panel); break
    case 'focus-dock': {
      if (!panels.includes(request.panel)) return
      const dock = project.docks.get(request.panel)
      if (dock) dock.focus()
      else {
        notify(project.window, 'reveal', request.panel)
        project.window.focus()
      }
      return
    }
    case 'refresh-project':
      project.preview.stopBackend()
      project.index.scan()
      return
    case 'project-map': {
      const overview = state.maps.find(item => item.project)
      project.traces.pause()
      if (!overview) {
        Object.assign(state, { mapId: null, scope: null, nodeId: null, activeNodeId: null, focus: [],
          source: null, directory: null, relation: null, eventId: null, replay: false })
        project.index.scan()
        break
      }
      selectMap(state, overview.id)
      project.traces.save()
      break
    }
    case 'map-imports': {
      const graph = await buildImportMap(project.repo, request.entry)
      if (project.closed) return
      project.traces.pause()
      state.maps = rememberMap(state.maps, graph)
      selectMap(state, graph.id)
      project.traces.save()
      broadcast(project)
      return true
    }
    case 'map': {
      const chosen = state.maps.find(item => item.id === request.id)
      if (!chosen) return
      project.traces.pause()
      selectMap(state, chosen.id)
      if (chosen.traceId) project.traces.open(chosen.traceId)
      project.traces.save()
      break
    }
    case 'functions':
    case 'scope': {
      const node = request.name === 'scope' ? map?.nodes.find(item => item.id === request.id) : undefined
      if (request.name === 'functions' || node?.kind === 'module' && map?.entry) {
        const projectMap = state.maps.find(item => item.project)
        const path = request.name === 'functions' ? request.path : node!.detail
        const file = projectMap?.nodes.find(item => item.kind === 'module' && item.detail === path)
        if (!projectMap || !file?.functionCount) return
        project.traces.pause()
        selectMap(state, projectMap.id)
        state.scope = file.id
        state.following = false
        break
      }
      if (!map || (request.id !== null && !node) || !map.nodes.some(item => item.parent === request.id)) return
      project.traces.pause()
      Object.assign(state, { scope: request.id, relation: null, nodeId: null, source: null, directory: null, following: false })
      break
    }
    case 'clear-map-selection':
      Object.assign(state, { nodeId: null, relation: null, source: null, directory: null })
      break
    case 'node': {
      const graph = request.project === true ? state.maps.find(item => item.project) : map
      const node = graph?.nodes.find(item => item.id === request.id)
      if (node && graph) {
        project.traces.pause()
        if (graph !== map) selectMap(state, graph.id)
        if (graph.traceId && node.stepIndex !== undefined && Number.isInteger(node.stepIndex) && node.stepIndex >= 0) {
          if (state.traceId !== graph.traceId) project.traces.open(graph.traceId)
          project.traces.seek(node.stepIndex)
        }
        const link = graph.project && request.target ? graph.edges.find(edge => edge.from === node.id && edge.to === request.target) : undefined
        const source = node.fn && node.source && node.fn.kind !== 'module' ?
          { ...node.source, end: Math.min(node.fn.end, node.source.start + 120) } : link?.source ?? node.source
        Object.assign(state, { nodeId: node.id, scope: node.parent, eventId: null, source, directory: null,
          evidence: node.source || node.kind === 'folder' ? 'source' : 'payload', relation: null, following: false })
      }
      break
    }
    case 'edge': {
      const edge = map?.edges.find(item => item.from === request.from && item.to === request.to)
      if (edge && map) {
        project.traces.pause()
        const origin = map.nodes.find(node => node.id === edge.from)
        const line = request.line !== undefined && edge.sites?.includes(request.line) ? request.line : null
        const source = line && edge.source ? { path: edge.source.path, start: line, end: line } : edge.source ?? origin?.source
        Object.assign(state, { relation: edge, nodeId: null, source, directory: null,
          evidence: 'source', following: false })
      }
      break
    }
    case 'focus':
      if (request.clear) state.focus = []
      else if (state.activeNodeId && state.traceId) project.traces.seek(state.step)
      else state.focus = map?.focus ?? []
      break
    case 'evidence':
      if (['source', 'payload', 'state-changes', 'changes', 'run', 'compare', 'requests'].includes(request.tab)) {
        if (request.tab === 'compare') {
          project.traces.pause()
          state.replay = false
          project.traces.showComparison()
        }
        if (request.tab === 'requests' && request.index !== undefined && Number.isInteger(request.index) && state.watch?.requests[request.index]) {
          state.watch.selectedRequest = request.index
        }
        state.evidence = request.tab
      }
      break
    case 'open-source': {
      const source = await readSource(project.repo, request.reference)
      Object.assign(state, { source: { path: source.path, start: source.first, end: source.last }, directory: null, evidence: 'source', nodeId: null, relation: null })
      break
    }
    case 'chat':
      const hadDraft = Boolean(state.draft)
      project.chats.change(request)
      if (request.op === 'draft' && hadDraft === Boolean(state.draft) && !state.detached.includes('chat')) return true
      if (request.op === 'delete' || request.op === 'version') project.codex.forget(request.id)
      broadcast(project)
      return request.op === 'move-to-draft' ? state.draft : true
    case 'experiment':
    case 'ask': {
      if (request.chatId && request.chatId !== state.chatId) throw new Error('The active chat changed. Try again.')
      if (state.runningChat) throw new Error('An investigation is already running.')
      if (state.archived) throw new Error('Restore this chat before sending a message.')
      const text = prompt(request.text)
      const settings = selectedOptions(state)
      if (request.name === 'experiment') {
        if (project.repo.kind === 'experiment') throw new Error('Already in an experiment.')
        void startExperiment(project, text)
      } else void ask(project, text, request.aboutEvent === true, settings, request.editId)
      return true
    }
    case 'open-experiment':
      openProject(await loadExperiment(experimentDirectory(), request.id))
      return
    case 'reveal-experiment': {
      if (project.repo.kind !== 'experiment') return
      const error = await shell.openPath(project.repo.root)
      if (error) throw new Error(error)
      break
    }
    case 'codex-status': await checkCodex(project); return
    case 'stop': await project.codex.stop(); break
    case 'start-backend':
      if (project.attaching) return
      await project.preview.startBackend(project.repo, request.entry, request.keepPreview === true)
      break
    case 'stop-backend': project.preview.stopBackend(); break
    case 'attach':
      if (typeof request.url !== 'string' || project.attaching) return
      project.attaching = true
      try {
        await project.preview.attach(request.url)
        return state.preview
      } finally { project.attaching = false; broadcast(project) }
    case 'cancel-connection':
      if (project.attaching) project.preview.cancelConnection()
      break
    case 'preview-size': {
      if (request.size == null) state.previewSize = null
      else if (validSize(request.size)) {
        const { width, height } = request.size
        state.previewSize = { width, height }
      }
      break
    }
    case 'preview-screenshot': {
      const bytes = await project.preview.screenshot()
      const result = await dialog.showSaveDialog(sender.window, { title: 'Save preview screenshot',
        defaultPath: 'Runfacet-' + Date.now() + '.png', filters: [{ name: 'PNG image', extensions: ['png'] }] })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, bytes)
      return true
    }
    case 'preview-back': project.preview.navigate('back'); break
    case 'preview-forward': project.preview.navigate('forward'); break
    case 'reload': project.preview.reload(); break
    case 'disconnect': project.preview.close(); break
    case 'watch-functions': await project.preview.watch(project.repo); break
    case 'stop-watch': project.preview.stopWatch(); break
    case 'pause-watch':
      if (state.watch?.status === 'live') {
        state.watch.paused = !state.watch.paused
        if (!state.watch.paused) Object.assign(state, { nodeId: null, scope: null, source: null, relation: null })
      }
      break
    case 'reset-watch':
      project.preview.resetWatch()
      Object.assign(state, { nodeId: null, scope: null, source: null, relation: null })
      break
    case 'capture':
      state.capture = Boolean(state.preview && !state.capture)
      if (!state.capture) project.traces.endCapture()
      break
    case 'event': {
      const event = state.events.find(item => item.id === request.id)
      if (event) project.traces.inspectEvent(event)
      break
    }
    case 'follow': project.traces.setFollowing(request.active ?? !state.following); break
    case 'clear-events': Object.assign(state, { events: [], eventId: null }); break
    case 'import': await importTrace(project, sender.window); break
    case 'trace': project.traces.open(request.id); break
    case 'step': project.traces.seek(request.index); break
    case 'event-step': project.traces.seekEvent(request.id); break
    case 'play': project.traces.togglePlayback(); break
    case 'preview-replay': {
      const trace = state.traces.find(item => item.id === request.id)
      if (!trace?.steps.length || trace.status === 'recording') return
      project.traces.open(trace.id)
      state.replay = true
      break
    }
    case 'replay':
      project.traces.pause()
      state.replay = Boolean(request.active && state.traces.some(trace => trace.id === state.traceId && trace.steps[state.step]))
      if (state.replay) state.following = false
      else project.traces.setFollowing(true)
      break
    case 'compare': project.traces.compare(request.left, request.right, request.row, request.side); break
    default: throw new Error('Unknown workspace action.')
  }
  broadcast(project)
}

function configure() {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  registerInteractions()
  appearance = loadAppearance()
  history = new WorkspaceHistory(app.getPath('userData'))
  nativeTheme.on('updated', publishAppearance)
  handle('view', async ({ project, panel }) => ({
    panel, state: project?.state ?? null, appearance: appearanceState(),
    experiments: project ? [] : await listExperiments(experimentDirectory()),
    recent: project ? [] : history.list(), warning: project ? '' : launcherWarning,
  }))
  handle('chat-link', (sender, href) => openChatLink(projectOf(sender), href))
  handle('choose-source', chooseSource)
  handle('dropped-sources', (sender, paths) => sourceReferences(projectOf(sender), paths))
  handle('find-sources', (sender, query) => findSources(projectOf(sender).repo, query))
  handle('entry-files', (sender, query) => entryFiles(projectOf(sender).repo, query))
  handle('search-chats', (sender, query) => projectOf(sender).chats.search(query))
  handle('copy-text', (_sender, value) => {
    if (typeof value !== 'string' || value.length > 200_000) throw new Error('This selection is too large to copy.')
    clipboard.writeText(value)
  })
  handle('appearance', (_sender, value) => applyAppearance(value))
  handle('workspace-history', ({ window }, { id, op }) => {
    if (window !== launcher || importing) throw new Error('Change history from the workspace picker.')
    return history.change(id, op)
  })
  handle('open', openWorkspace)
  handle('launcher', () => showLauncher())
  handle('action', action)
  handle('source', (sender, reference) => readSource(projectOf(sender).repo, reference, true))
  handle('changes', (sender, path) => readChanges(projectOf(sender).repo, path))
  handle('preview-bounds', (sender, rect) => {
    const { window, panel } = sender
    const project = projectOf(sender)
    if (panel ? panel !== 'preview' : project.docks.has('preview')) return
    if (!rect) return project.preview.position(window, null)
    const [width, height] = window.getContentSize()
    const values = [rect.x, rect.y, rect.width, rect.height]
    if (!values.every(Number.isFinite)) return
    const x = Math.round(Math.max(0, Math.min(rect.x, width)))
    const y = Math.round(Math.max(0, Math.min(rect.y, height)))
    const bounds = { x, y, width: Math.round(Math.max(0, Math.min(rect.width, width - x))),
      height: Math.round(Math.max(0, Math.min(rect.height, height - y))) }
    project.preview.position(window, bounds.width && bounds.height ? bounds : null, project.state.previewSize)
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: 'File', submenu: [{ label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', click: showLauncher }, { role: 'close' }] },
    { role: 'editMenu' }, { role: 'windowMenu' },
  ]))
}

app.whenReady().then(async () => {
  if (!app.isPackaged) app.dock?.setIcon(icon)
  configure()
  const directory = app.commandLine.getSwitchValue('runfacet-workspace')
  if (!directory) {
    if (history.startup) {
      try { openProject(await reopenLocal(history.startup.source)); return }
      catch (error) { launcherWarning = error instanceof Error ? error.message : String(error) }
    }
    showLauncher()
    return
  }
  try { openProject(await localRepository(directory)) }
  catch (error) { dialog.showErrorBox('Open workspace', error instanceof Error ? error.message : String(error)); showLauncher() }
}).catch(error => {
  dialog.showErrorBox('Runfacet', error instanceof Error ? error.message : String(error))
  app.quit()
})
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) showLauncher() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', event => {
  if (shuttingDown) return
  event.preventDefault()
  shuttingDown = true
  for (const project of projects.values()) {
    project.chats.flush()
    project.codex.close()
  }
  Promise.allSettled([...importRoots].map(cleanImport)).then(() => app.quit())
})
