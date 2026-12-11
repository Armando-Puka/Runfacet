import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, session, shell } from 'electron'
import { readFile, rm, stat } from 'node:fs/promises'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { localRepository, importRepository, readSource, readChanges, createExperiment, listExperiments, loadExperiment, resolveReference, openWorkspaceFile } from './repository.mjs'
import { createInvestigation, selectMap, validateMap, validateTrace, panels } from './investigation.mjs'
import { linkDestination } from './references.mjs'
import { Codex } from './codex.mjs'
import { RunRecorder } from './run-recorder.mjs'
import { LocalPreview, registerInteractions } from './preview.mjs'

app.setName('Runfacet')
const ui = fileURLToPath(new URL('ui/index.html', import.meta.url))
const preload = fileURLToPath(new URL('preload.cjs', import.meta.url))
const projects = new Map()
const senders = new Map()
let launcher
let importing = false
let shuttingDown = false
const importRoots = new Set()
const experimentDirectory = () => join(app.getPath('userData'), 'experiments')
const appearances = new Set(['dark', 'light', 'system'])
let appearance = 'dark'

function appearanceFile() {
  return join(app.getPath('userData'), 'appearance.json')
}

function loadAppearance() {
  try {
    const value = JSON.parse(readFileSync(appearanceFile(), 'utf8'))
    return appearances.has(value) ? value : 'dark'
  } catch { return 'dark' }
}

function applyAppearance(value) {
  if (!appearances.has(value)) throw new Error('Choose Light, Dark, or System appearance.')
  const file = appearanceFile()
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 })
  renameSync(file + '.tmp', file)
  appearance = value
  publishAppearance()
}

function appearanceState() {
  return {
    preference: appearance,
    resolved: appearance === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : appearance,
  }
}

function chromeBackground() {
  return appearanceState().resolved === 'dark' ? '#11141e' : '#edf0f6'
}

function publishAppearance() {
  const state = appearanceState()
  for (const { window } of senders.values()) {
    if (window.isDestroyed()) continue
    window.setBackgroundColor(chromeBackground())
    window.webContents.send('runfacet:appearance', state)
  }
}

function createWindow(title, width, height, project = null, panel = null) {
  const window = new BrowserWindow({
    title, width, height, minWidth: project && !panel ? 760 : 420, minHeight: 420,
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
  launcher = createWindow('Open workspace · Runfacet', 640, 575)
  launcher.once('closed', () => { launcher = null })
}

function broadcast(project) {
  if (project.closed || project.scheduled) return
  project.scheduled = true
  setTimeout(() => {
    project.scheduled = false
    for (const window of [project.window, ...project.docks.values()]) {
      if (!window.isDestroyed()) window.webContents.send('runfacet:state', project.state)
    }
  }, 25)
}

function openProject(repo) {
  const existing = projects.get(repo.id)
  if (existing) {
    existing.window.focus()
    if (repo.managed) void cleanImport(repo.root)
    return existing
  }
  const state = createInvestigation(repo)
  const project = { repo, state, docks: new Map(), codex: new Codex(), closed: false }
  project.traces = new RunRecorder(state, join(app.getPath('userData'), 'investigations'), () => broadcast(project))
  project.preview = new LocalPreview(state, () => broadcast(project), project.traces)
  project.window = createWindow(repo.title + ' · Runfacet', 1490, 950, project)
  projects.set(repo.id, project)
  project.window.once('closed', () => {
    project.closed = true
    projects.delete(repo.id)
    project.codex.close()
    project.traces.close()
    project.preview.close()
    for (const dock of project.docks.values()) dock.close()
    if (repo.managed) void cleanImport(repo.root)
  })
  void checkCodex(project)
  return project
}

async function cleanImport(root) {
  try {
    await rm(root, { recursive: true, force: true, maxRetries: 2 })
    importRoots.delete(root)
  } catch { /* Retain the path for cleanup on exit. */ }
}

async function checkCodex(project) {
  try { project.state.codex = await project.codex.status() ? 'ready' : 'sign-in' }
  catch { project.state.codex = 'unavailable' }
  broadcast(project)
}

function handle(name, callback) {
  ipcMain.handle('runfacet:' + name, async (event, value) => {
    const sender = senders.get(event.sender.id)
    if (!sender || event.senderFrame !== event.sender.mainFrame || !event.senderFrame.url.startsWith('file:')) {
      throw new Error('This action requires a Runfacet window.')
    }
    return callback(sender, value)
  })
}

function projectOf(sender) {
  if (!sender.project || sender.project.closed) throw new Error('Open a workspace first.')
  return sender.project
}

async function openWorkspace({ window }, request) {
  if (importing) throw new Error('A workspace is already opening.')
  importing = true
  try {
    let repo
    if (request?.kind === 'experiment') {
      repo = await loadExperiment(experimentDirectory(), request.id)
    } else if (request?.kind === 'local') {
      const result = await dialog.showOpenDialog(window, { title: 'Open a Git repository', properties: ['openDirectory'] })
      if (result.canceled) return false
      repo = await localRepository(result.filePaths[0])
    } else {
      if (typeof request?.url !== 'string' || request.url.length > 1800) throw new Error('Enter a repository or pull request URL.')
      repo = await importRepository(request.kind, request.url, join(app.getPath('userData'), 'checkouts'))
      importRoots.add(repo.root)
    }
    openProject(repo)
    if (launcher && !launcher.isDestroyed()) launcher.close()
    return true
  } finally { importing = false }
}

function toggleDock(project, panel) {
  if (!panels.includes(panel)) return
  if (project.docks.has(panel)) { project.docks.get(panel).close(); return }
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

function prompt(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000) throw new Error('Enter a question of up to 4,000 characters.')
  return value.trim()
}

function addExchange(state, question) {
  const message = { id: randomUUID(), role: 'assistant', parts: [], mapIds: [], commands: [] }
  state.messages = [...state.messages.slice(-70), { id: randomUUID(), role: 'user', text: question }, message]
  return message
}

async function startExperiment(project, value) {
  if (project.state.status !== 'idle') throw new Error('An investigation is already running.')
  const question = prompt(value)
  const message = addExchange(project.state, question)
  project.state.status = 'preparing'
  broadcast(project)
  try {
    const repo = await createExperiment(project.repo, experimentDirectory())
    message.experiment = repo.id
    message.text = 'Created a separate checkout from ' + repo.revision.slice(0, 8) + '. Follow Codex and inspect changes in the experiment window.'
    if (!project.closed) {
      const child = openProject(repo)
      void ask(child, question)
    }
  } catch (error) {
    message.error = error.message
  } finally {
    project.state.status = 'idle'
    broadcast(project)
  }
}

async function openChatLink(project, href) {
  const target = linkDestination(href)
  if (!target) throw new Error('This link is unavailable.')
  if (target.type === 'external') return shell.openExternal(target.url)
  const opened = await resolveReference(project.repo, target)
  Object.assign(project.state, { source: null, directory: null, ...opened, evidence: 'source', nodeId: null })
  project.docks.get('evidence')?.focus()
  broadcast(project)
}

async function chooseSource({ project, window }) {
  if (!project || project.closed) throw new Error('Open a workspace first.')
  const result = await dialog.showOpenDialog(window, { defaultPath: project.repo.root, properties: ['openFile'] })
  if (result.canceled) return null
  const opened = await resolveReference(project.repo, { type: 'source', path: result.filePaths[0] })
  return opened.source.path
}

async function ask(project, text, aboutEvent) {
  const { state, repo } = project
  if (state.status !== 'idle') throw new Error('An investigation is already running.')
  const question = prompt(text)
  const event = aboutEvent ? state.events.find(item => item.id === state.eventId) : null
  const message = addExchange(state, question)
  state.status = 'thinking'
  broadcast(project)
  const selected = state.maps.find(map => map.id === state.mapId)?.nodes.find(node => node.id === state.nodeId)
  try {
    await project.codex.ask(repo, question, {
      selectedSource: selected?.source,
      browserEvent: event ? { kind: event.kind, path: event.path, method: event.method, status: event.status, control: event.control } : undefined,
    }, update => {
      if (update.type === 'status') state.status = update.value
      if (update.type === 'command') {
        const command = message.commands.find(item => item.id === update.id)
        if (command) Object.assign(command, update)
        else message.commands = [...message.commands, update].slice(-30)
      }
      if (update.type === 'message') {
        let part = message.parts.find(item => item.id === update.id)
        if (!part && message.parts.length < 25) {
          part = { id: update.id, text: '' }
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
        state.maps = [...state.maps, map].slice(-36)
        message.mapIds.push(map.id)
        selectMap(state, map.id)
        project.traces.save()
        broadcast(project)
        return 'Opened a source-backed map with ' + map.nodes.length + ' nodes.'
      }
      if (tool === 'import_experiment_trace' && repo.kind === 'experiment') {
        const raw = await openWorkspaceFile(repo, arguments_?.path, 400_000)
        const trace = await validateTrace(repo, JSON.parse(raw))
        project.traces.publish(trace, true)
        const previous = state.traces.findLast(item => item.id !== trace.id && item.status === 'complete' &&
          item.operation && item.operation === trace.operation && item.seed && item.seed === trace.seed)
        if (previous) project.traces.compare(previous.id, trace.id)
        broadcast(project)
        return 'Opened trace ' + trace.title + ' (' + trace.steps.length + ' steps).'
      }
      if (tool === 'show_source') {
        const source = await readSource(repo, arguments_)
        state.source = { path: source.path, start: source.first, end: source.last }
        state.directory = null
        state.evidence = 'source'
        broadcast(project)
        return 'Opened the cited source range.'
      }
      throw new Error('Unknown Runfacet tool.')
    })
    state.codex = 'ready'
  } catch (error) {
    message.error = error.message
  } finally {
    state.status = 'idle'
    broadcast(project)
  }
}

async function importTrace(project, window) {
  const result = await dialog.showOpenDialog(window, {
    title: 'Import Runfacet trace', properties: ['openFile'], filters: [{ name: 'Runfacet trace', extensions: ['json'] }],
  })
  if (result.canceled) return
  const path = result.filePaths[0]
  if ((await stat(path)).size > 512_000) throw new Error('Import a trace under 512 KB.')
  const data = JSON.parse(await readFile(path, 'utf8'))
  const trace = await validateTrace(project.repo, data)
  project.traces.publish(trace, true)
}

async function action(sender, request) {
  const project = projectOf(sender)
  const { state } = project
  const map = state.maps.find(item => item.id === state.mapId)
  switch (request?.name) {
    case 'dock': toggleDock(project, request.panel); break
    case 'focus-dock': project.docks.get(request.panel)?.focus(); break
    case 'map': selectMap(state, request.id); project.traces.save(); break
    case 'scope': {
      const node = map?.nodes.find(item => item.id === request.id)
      state.scope = node?.id ?? null
      break
    }
    case 'node': {
      const node = map?.nodes.find(item => item.id === request.id)
      if (node) Object.assign(state, { nodeId: node.id, source: node.source, directory: null, evidence: 'source', relation: null })
      break
    }
    case 'edge': {
      const edge = map?.edges.find(item => item.from === request.from && item.to === request.to)
      if (edge) state.relation = edge
      break
    }
    case 'focus': state.focus = request.clear ? [] : map?.focus ?? []; break
    case 'evidence':
      if (['source', 'changes', 'run', 'compare'].includes(request.tab)) {
        if (request.tab === 'compare') {
          project.traces.pause()
          state.replay = false
          project.traces.showComparison()
        }
        state.evidence = request.tab
      }
      break
    case 'open-source': {
      const source = await readSource(project.repo, request.reference)
      Object.assign(state, { source: { path: source.path, start: source.first, end: source.last }, directory: null, evidence: 'source', nodeId: null })
      break
    }
    case 'experiment': return startExperiment(project, request.text)
    case 'open-experiment':
      openProject(await loadExperiment(experimentDirectory(), request.id))
      return
    case 'reveal-experiment': {
      if (project.repo.kind !== 'experiment') return
      const error = await shell.openPath(project.repo.root)
      if (error) throw new Error(error)
      break
    }
    case 'ask': return ask(project, request.text, request.aboutEvent === true)
    case 'codex-status': return checkCodex(project)
    case 'stop': await project.codex.stop(); break
    case 'attach':
      if (typeof request.url !== 'string' || project.attaching) return
      project.attaching = true
      try { await project.preview.attach(request.url) } finally { project.attaching = false; broadcast(project) }
      break
    case 'reload': project.preview.reload(); break
    case 'disconnect': project.preview.close(); break
    case 'capture':
      state.capture = Boolean(state.preview && !state.capture)
      if (!state.capture) project.traces.endCapture()
      break
    case 'event': {
      const event = state.events.find(item => item.id === request.id)
      const linked = event?.actionId && state.traces.findLast(trace => trace.browserAction?.id === event.actionId)
      if (linked) project.traces.open(linked.id)
      else if (event) {
        project.traces.pause()
        Object.assign(state, { eventId: request.id, replay: false, evidence: 'run' })
      }
      break
    }
    case 'clear-events': Object.assign(state, { events: [], eventId: null }); break
    case 'import': await importTrace(project, sender.window); break
    case 'trace': project.traces.open(request.id); break
    case 'step': project.traces.seek(request.index); break
    case 'play': project.traces.togglePlayback(); break
    case 'replay':
      project.traces.pause()
      state.replay = Boolean(request.active && state.traces.some(trace => trace.id === state.traceId && trace.steps[state.step]))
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
  nativeTheme.on('updated', publishAppearance)
  handle('view', async ({ project, panel }) => ({
    panel, state: project?.state ?? null, appearance: appearanceState(),
    experiments: project ? [] : await listExperiments(experimentDirectory()),
  }))
  handle('chat-link', (sender, href) => openChatLink(projectOf(sender), href))
  handle('choose-source', chooseSource)
  handle('copy-text', (_sender, value) => {
    if (typeof value !== 'string' || value.length > 200_000) throw new Error('This selection is too large to copy.')
    clipboard.writeText(value)
  })
  handle('appearance', (_sender, value) => applyAppearance(value))
  handle('open', openWorkspace)
  handle('launcher', () => showLauncher())
  handle('action', action)
  handle('source', (sender, reference) => readSource(projectOf(sender).repo, reference))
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
    project.preview.position(window, { x, y, width: Math.round(Math.max(0, Math.min(rect.width, width - x))),
      height: Math.round(Math.max(0, Math.min(rect.height, height - y))) })
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', click: showLauncher }, { role: 'close' }] },
    { role: 'editMenu' }, { role: 'windowMenu' },
  ]))
}

app.whenReady().then(async () => {
  configure()
  const directory = app.commandLine.getSwitchValue('runfacet-workspace')
  if (!directory) { showLauncher(); return }
  try { openProject(await localRepository(directory)) }
  catch (error) { dialog.showErrorBox('Open workspace', error.message); showLauncher() }
}).catch(error => {
  dialog.showErrorBox('Runfacet', error.message)
  app.quit()
})
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) showLauncher() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', event => {
  if (shuttingDown) return
  event.preventDefault()
  shuttingDown = true
  for (const project of projects.values()) project.codex.close()
  Promise.allSettled([...importRoots].map(cleanImport)).then(() => app.quit())
})
