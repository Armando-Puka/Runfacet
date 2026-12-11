import { ipcMain, session, WebContentsView } from 'electron'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const guests = new Map()
const preload = join(fileURLToPath(new URL('.', import.meta.url)), 'preview-preload.cjs')

export function localAddress(input) {
  if (typeof input !== 'string' || input.length > 1800) throw new Error('Enter a local preview URL.')
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password) throw new Error('Use a loopback URL such as http://localhost:3000.')
  return url
}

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
  #view
  #window
  #url
  #session
  #state
  #emit
  #traces

  constructor(state, emit, traces) {
    this.#state = state
    this.#emit = emit
    this.#traces = traces
  }

  allows(value) {
    try { return localAddress(value).origin === this.#url?.origin } catch { return false }
  }

  record(data) {
    if (!this.#state.capture || !this.#state.preview) return
    const entry = { ...data, id: randomUUID(), at: Date.now() }
    this.#state.events = [entry, ...this.#state.events].slice(0, 180)
    if (this.#state.evidence !== 'compare' && !this.#state.replay &&
        (data.kind !== 'http' || (!this.#state.eventId && !this.#state.traceId))) {
      this.#state.eventId = entry.id
      this.#state.evidence = 'run'
    }
    this.#emit()
  }

  receiveTrace(id, packet, actionId) {
    if (!this.#state.capture || !this.#state.preview) return
    const action = actionId ? this.#state.events.find(event => event.actionId === actionId) : null
    this.#traces.receive(id, packet, action ? { id: actionId, label: action.label, path: action.path } : undefined)
  }

  async attach(input) {
    const url = localAddress(input)
    this.close()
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
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      contents.on(event, navigation => { if (!this.allows(navigation.url)) navigation.preventDefault() })
    }
    contents.once('destroyed', () => guests.delete(contentsId))
    const captureRequest = details => {
      if (!['xhr', 'fetch'].includes(details.resourceType) || !this.allows(details.url)) return
      const path = new URL(details.url).pathname
      this.record({ kind: 'http', label: details.method + ' ' + path, path, method: details.method,
        status: details.statusCode || null, error: details.error || null })
    }
    this.#session.webRequest.onCompleted(captureRequest)
    this.#session.webRequest.onErrorOccurred(captureRequest)
    try { await contents.loadURL(url.href) }
    catch {
      if (this.#view === view) this.close()
      throw new Error('Could not load the preview. Confirm its development server is running.')
    }
    if (this.#view !== view) return
    this.#state.preview = url.href
    this.#emit()
  }

  position(window, rect) {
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
  }

  reload() { this.#traces.endCapture(); this.#view?.webContents.reload() }

  close() {
    this.#traces.endCapture()
    if (this.#view) {
      if (this.#window && !this.#window.isDestroyed()) this.#window.contentView.removeChildView(this.#view)
      this.#view.webContents.close()
    }
    this.#session?.webRequest.onCompleted(null)
    this.#session?.webRequest.onErrorOccurred(null)
    this.#view = null
    this.#window = null
    this.#session = null
    this.#state.preview = null
    this.#state.capture = false
  }
}
