import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { Bridge, Channels, Notifications } from '../shared/bridge.js'

if (process.isMainFrame) {
  function invoke<K extends keyof Channels>(name: K, ...args: Parameters<Channels[K]>): Promise<Awaited<ReturnType<Channels[K]>>> {
    return ipcRenderer.invoke('runfacet:' + name, ...args)
  }
  const subscribe = <K extends keyof Notifications>(name: K, listener: (value: Notifications[K]) => void) => {
    const channel = 'runfacet:' + name
    const update = (_event: IpcRendererEvent, value: Notifications[K]) => listener(value)
    ipcRenderer.on(channel, update)
    return () => ipcRenderer.removeListener(channel, update)
  }
  const bridge: Bridge = {
    entryFiles: query => invoke('entry-files', query),
    copyText: value => invoke('copy-text', value),
    view: () => invoke('view'),
    open: request => invoke('open', request),
    changeWorkspace: (id, op) => invoke('workspace-history', { id, op }),
    showLauncher: () => invoke('launcher'),
    action: request => invoke('action', request),
    openLink: href => invoke('chat-link', href),
    findSources: query => invoke('find-sources', query),
    searchChats: query => invoke('search-chats', query),
    chooseSource: folder => invoke('choose-source', folder),
    droppedSources: files => invoke('dropped-sources', files.map(file => webUtils.getPathForFile(file))),
    source: reference => invoke('source', reference),
    changes: path => invoke('changes', path),
    previewBounds: rect => invoke('preview-bounds', rect),
    onReveal: listener => subscribe('reveal', listener),
    onState: listener => subscribe('state', listener),
    setAppearance: value => invoke('appearance', value),
    onAppearance: listener => subscribe('appearance', listener),
  }
  contextBridge.exposeInMainWorld('runfacet', bridge)
}
