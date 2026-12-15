import type { Investigation, Repository } from '../../shared/workspace.js'
import type { CapturedEvent, Size } from '../../shared/preview-tools.js'
import type { RunRecorder } from '../runs/run-recorder.js'
import { ipcMain, session, WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { coverageResolver } from './coverage-mapping.js'
import { BackendRunner } from '../../backend/backend-runner.js'
import { requestHeader } from '../../backend/backend-protocol.js'
import { FunctionWatch } from './function-watch.js'
import { PreviewCoverage } from './preview-coverage.js'
import { localAddress } from '../../shared/preview-tools.js'
import { selectMap } from '../runs/investigation.js'

const guests = new Map<number, LocalPreview>()
const preload = join(fileURLToPath(new URL('.', import.meta.url)), '../../preload/preview-preload.cjs')

export { localAddress }

export function registerInteractions() {
  ipcMain.on('runfacet:interaction', (event, payload) => {
    const guest = guests.get(event.sender.id)
    if (!guest || event.senderFrame !== event.sender.mainFrame || !guest.allows(event.senderFrame.url)) return
    if (!['click', 'change'].includes(payload?.kind) || typeof payload.control !== 'string') return
    const control = payload.control.slice(0, 25)
    const label = typeof payload.label === 'string' ? payload.label.trim().slice(0, 92) : ''
    guest.record({ kind: payload.kind, label: label || (payload.kind === 'change' ? 'Changed ' : 'Clicked ') + control,
      path: new URL(event.senderFrame.url).pathname, control,
      actionId: typeof payload.actionId === 'string' ? payload.actionId.slice(0, 85) : null })
  })
  ipcMain.on('runfacet:trace', (event, id, packet, actionId) => {
    const guest = guests.get(event.sender.id)
    if (!guest || event.senderFrame !== event.sender.mainFrame || !guest.allows(event.senderFrame.url)) return
    guest.receiveTrace(id, packet, actionId)
  })
}

export class LocalPreview {
  #view?: WebContentsView | null
  #window?: Electron.BrowserWindow | null
  #url?: URL | null
  #session?: Electron.Session | null
  #state
  #emit
  #traces
  #coverage?: PreviewCoverage | null
  #backend?: BackendRunner | null
  #ownsPreview = false
  #watch?: FunctionWatch | null
  #stopping?: Promise<void> | null
  #emulation?: string | null

  constructor(state: Investigation, emit: () => void, traces: RunRecorder) {
    this.#state = state
    this.#emit = emit
    this.#traces = traces
  }

  allows(value: string) {
    try { return localAddress(value).origin === this.#url?.origin } catch { return false }
  }

  async startBackend(repo: Repository, entry: string, keepPreview: boolean) {
    const state = this.#state
    const graph = state.maps.find(map => map.project)
    if (this.#backend) throw new Error('Stop the running backend before starting another one.')
    if (repo.kind !== 'local' || typeof entry !== 'string' || state.projectScan.phase !== 'ready' ||
        graph?.project?.functionScan !== 'ready') throw new Error('Choose an indexed local Node entry file.')
    const fail = (error: string) => {
      if (this.#backend !== runner) return
      this.stopBackend()
      state.backend = { status: 'error', entry, error }
      this.#emit()
    }
    const runner = this.#backend = new BackendRunner((token, batch) => {
      if (this.#backend === runner && this.#watch?.backend(token, batch)) this.#emit()
    }, fail)
    state.backend = { status: 'starting', entry }
    this.#emit()
    try {
      const origin = await runner.start(repo, graph, entry)
      if (this.#backend !== runner) return
      if (!keepPreview || !state.preview) {
        this.#ownsPreview = true
        await this.attach(origin, true)
      }
      if (this.#backend !== runner) return
      state.backend = { status: 'running', entry, origin }
      // A connected frontend can already be profiling. Start a fresh
      // observation window for the newly launched server.
      this.stopWatch()
      await this.watch(repo)
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
    this.#emit()
  }

  stopBackend() {
    const runner = this.#backend
    this.#backend = null
    this.#state.backend = null
    if (!runner) return
    runner.stop()
    this.stopWatch()
    if (this.#ownsPreview) this.#disconnect()
    this.#ownsPreview = false
  }

  async watch(repo: Repository) {
    const state = this.#state
    const graph = state.maps.find(map => map.project)
    if (!this.#view || !state.preview || state.projectScan.phase !== 'ready' || graph?.project?.functionScan !== 'ready') {
      throw new Error('Connect your app and wait for the function index to finish.')
    }
    if (this.#watch) return
    const watch = this.#watch = new FunctionWatch(graph)
    state.watch = watch.state
    this.#traces.pause()
    selectMap(state, graph.id)
    this.#emit()
    await this.#stopping
    if (watch !== this.#watch) return
    const failed = () => {
      if (watch !== this.#watch) return
      this.stopWatch()
      state.watch = { ...watch.state, status: 'error', hits: [] }
      this.#emit()
    }
    try {
      const coverage = this.#coverage = new PreviewCoverage(this.#view.webContents, url => this.allows(url),
        coverageResolver(repo, graph), (counts, unmatched) => {
          if (watch === this.#watch && watch.browser(counts, unmatched)) this.#emit()
        }, failed, this.#backend ? (token, ids) => {
          if (watch === this.#watch && watch.initiators(token, ids)) this.#emit()
        } : undefined)
      await coverage.start()
      if (watch !== this.#watch) return
      watch.state.status = 'live'
      this.#emit()
    } catch { failed() }
  }

  stopWatch() {
    this.#watch = null
    this.#state.watch = null
    const coverage = this.#coverage
    this.#coverage = null
    if (coverage) this.#stopping = coverage.stop().catch(() => {})
  }

  resetWatch() {
    this.#watch?.reset()
  }

  record(data: Omit<CapturedEvent, 'at' | 'id'>) {
    if (this.#watch && !this.#watch.state.paused && data.kind === 'click') {
      this.#watch.reset(data.label)
      this.#emit()
    }
    if (!this.#state.capture || !this.#state.preview) return
    const entry = { ...data, id: randomUUID(), at: Date.now() }
    this.#state.events = [entry, ...this.#state.events].slice(0, 180)
    if (!this.#watch && this.#state.following && this.#state.evidence !== 'compare' && !this.#state.replay &&
        (data.kind !== 'http' || (!this.#state.eventId && !this.#state.traceId))) {
      Object.assign(this.#state, { eventId: entry.id, source: null, directory: null, nodeId: null,
        activeNodeId: null, focus: [], relation: null, evidence: 'payload' })
    }
    this.#emit()
  }

  receiveTrace(id: string, packet: string, actionId?: string) {
    if (this.#watch?.report(id, packet)) this.#emit()
    if (!this.#state.capture || !this.#state.preview) return
    const action = actionId ? this.#state.events.find(event => event.actionId === actionId) : null
    this.#traces.receive(id, packet, action && actionId ? { id: actionId, label: action.label, path: action.path } : undefined)
  }

  async attach(input: string, owned = false) {
    const url = localAddress(input)
    if (!owned && this.#view && this.#state.preview && this.allows(url.href)) {
      await this.#view.webContents.loadURL(url.href).catch(error => {
        if (error.code === 'ERR_ABORTED') return
        throw new Error('Could not open this page. Check that the development server is running.')
      })
      return
    }
    if (!owned && this.#backend) throw new Error('Stop the backend before switching to a different local server.')
    this.#disconnect()
    this.#url = url
    const partition = 'runfacet-preview-' + randomUUID()
    this.#session = session.fromPartition(partition)
    this.#session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    this.#session.setPermissionCheckHandler(() => false)
    this.#session.on('will-download', event => event.preventDefault())
    const view = new WebContentsView({ webPreferences: {
      preload, partition, sandbox: true, contextIsolation: true, nodeIntegration: false, navigateOnDragDrop: false,
    } })
    this.#view = view
    const contents = view.webContents
    const contentsId = contents.id
    guests.set(contentsId, this)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const restrict = (event: Electron.Event & { url: string }) => {
      if (!this.allows(event.url)) event.preventDefault()
    }
    contents.on('will-navigate', restrict)
    contents.on('will-redirect', restrict)
    contents.on('will-frame-navigate', restrict)
    const navigation = () => {
      if (this.#view !== view || !this.#state.preview) return
      const href = contents.getURL()
      if (this.allows(href)) this.#state.preview = href
      this.#state.previewNav = {
        back: this.#destination(-1) !== null, forward: this.#destination(1) !== null,
        loading: contents.isLoadingMainFrame(),
        failed: this.#state.previewNav?.failed ?? false,
      }
      this.#emit()
    }
    contents.on('did-navigate', navigation)
    contents.on('did-navigate-in-page', navigation)
    contents.on('did-stop-loading', navigation)
    // A cross-document navigation can replace Chromium's render widget.
    // Apply the selected CSS viewport even when the panel bounds didn't change.
    contents.on('did-navigate', () => {
      if (this.#view !== view || !this.#state.previewSize) return
      this.#emulation = null
      if (this.#window) this.#applySize(view.getBounds(), this.#state.previewSize)
    })
    contents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
      if (this.#view !== view || !mainFrame || code === -3 || !this.#state.preview) return
      this.#state.previewNav = { ...this.#state.previewNav, failed: true }
      navigation()
    })
    contents.on('did-start-navigation', details => {
      if (this.#view !== view) return
      if (details.isMainFrame && this.#state.preview) {
        this.#state.previewNav = { ...this.#state.previewNav, failed: false }
        navigation()
      }
      if (details.isMainFrame && !details.isSameDocument && this.#watch && !this.#watch.state.paused) {
        this.resetWatch()
        this.#emit()
      }
    })
    contents.once('destroyed', () => guests.delete(contentsId))
    // Bind each request to the exact backend process we launched, even
    // when the frontend runs on its own local development port.
    const starts = new Map<number, number>()
    this.#session.webRequest.onBeforeRequest((details, proceed) => {
      if (this.#state.capture && ['xhr', 'fetch'].includes(details.resourceType) && this.allows(details.url))
        starts.set(details.id, performance.now())
      proceed({})
    })
    this.#session.webRequest.onBeforeSendHeaders((details, proceed) => {
      const headers = details.requestHeaders
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === requestHeader && headers[key]?.startsWith('rf-')) delete headers[key]
      }
      if (this.#view === view && this.#watch && this.#backend?.accepts(details.url) &&
          details.webContentsId === contentsId && details.method !== 'OPTIONS' &&
          (details.resourceType === 'mainFrame' || details.resourceType === 'xhr' && details.frame === contents.mainFrame)) {
        const token = this.#watch.request(details.id, details.method, details.url)
        if (token) {
          headers[requestHeader] = token
          this.#emit()
        }
      }
      proceed({ requestHeaders: headers })
    })
    const captureRequest = (details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails, failed: boolean) => {
      if (this.#view !== view) return
      if (this.#watch?.complete(details.id, 'statusCode' in details ? details.statusCode : undefined, failed)) this.#emit()
      if (!['xhr', 'fetch'].includes(details.resourceType) || !this.allows(details.url)) return
      const start = starts.get(details.id)
      starts.delete(details.id)
      const duration = start === undefined ? undefined : Math.round(performance.now() - start)
      const path = new URL(details.url).pathname
      this.record({ kind: 'http', label: details.method + ' ' + path, path, duration, method: details.method,
        status: 'statusCode' in details ? details.statusCode || null : null, error: 'error' in details ? details.error : null })
    }
    this.#session.webRequest.onBeforeRedirect(details => {
      starts.delete(details.id)
      if (this.#view === view && this.#watch?.complete(details.id, details.statusCode, false)) this.#emit()
    })
    this.#session.webRequest.onCompleted(details => captureRequest(details, false))
    this.#session.webRequest.onErrorOccurred(details => captureRequest(details, true))
    try { await contents.loadURL(url.href) }
    catch {
      if (this.#view !== view) return
      this.#disconnect()
      throw new Error('Could not load the preview. Confirm its development server is running.')
    }
    if (this.#view !== view) return
    this.#state.preview = url.href
    this.#traces.pause()
    this.#state.replay = false
    navigation()
  }

  // Chromium's canGoBack skips some pushState entries without user activation.
  // A developer stepping through app routes needs the adjacent entry.
  #destination(delta: number) {
    if (!this.#view || !this.#state.preview) return null
    const history = this.#view.webContents.navigationHistory
    const index = history.getActiveIndex() + delta
    if (index < 0 || index >= history.length() || !this.allows(history.getEntryAtIndex(index)?.url)) return null
    return index
  }

  navigate(direction: 'back' | 'forward') {
    const destination = this.#destination(direction === 'back' ? -1 : 1)
    if (destination !== null) this.#view?.webContents.navigationHistory.goToIndex(destination)
  }

  async screenshot() {
    if (!this.#view || !this.#window || this.#state.replay) throw new Error('Open a live preview first.')
    const image = await this.#view.webContents.capturePage()
    if (image.isEmpty()) throw new Error('This page is still loading. Try again in a moment.')
    return image.toPNG()
  }

  position(window: Electron.BrowserWindow, rect: Electron.Rectangle | null, size?: Size | null) {
    if (!this.#view) return
    if (!rect) {
      if (this.#window !== window) return
      this.#window.contentView.removeChildView(this.#view)
      this.#window = null
      return
    }
    if (this.#window !== window) {
      if (this.#window && !this.#window.isDestroyed()) this.#window.contentView.removeChildView(this.#view)
      window.contentView.addChildView(this.#view)
      this.#window = window
    }
    this.#view.setBounds(rect)
    this.#applySize(rect, size)
  }

  #applySize(rect: Electron.Rectangle, size?: Size | null) {
    if (!this.#view) return
    const contents = this.#view.webContents
    if (size) {
      const scale = Math.min(1, rect.width / size.width, rect.height / size.height)
      const key = [size.width, size.height, scale].join(':')
      if (this.#emulation === key) return
      contents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: size, viewSize: size,
        viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, scale })
      this.#emulation = key
    } else if (this.#emulation) {
      contents.disableDeviceEmulation()
      this.#emulation = null
    }
  }

  cancelConnection() {
    if (this.#state.preview) this.#view?.webContents.stop()
    else this.#disconnect()
  }

  reload() { this.#traces.endCapture(); this.#view?.webContents.reload() }

  close() {
    this.stopBackend()
    this.#disconnect()
  }

  #disconnect() {
    this.stopWatch()
    this.#traces.endCapture()
    if (this.#view) {
      if (this.#window && !this.#window.isDestroyed()) this.#window.contentView.removeChildView(this.#view)
      this.#view.webContents.close()
    }
    this.#session?.webRequest.onBeforeRequest(null)
    this.#session?.webRequest.onBeforeSendHeaders(null)
    this.#session?.webRequest.onBeforeRedirect(null)
    this.#session?.webRequest.onCompleted(null)
    this.#session?.webRequest.onErrorOccurred(null)
    this.#view = null
    this.#window = null
    this.#session = null
    this.#emulation = null
    this.#state.previewNav = null
    this.#state.preview = null
    this.#state.capture = false
  }
}
