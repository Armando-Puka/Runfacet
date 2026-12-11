const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  const invoke = (name, value) => ipcRenderer.invoke('runfacet:' + name, value)
  const subscribe = (name, listener) => {
    const channel = 'runfacet:' + name
    const update = (_event, value) => listener(value)
    ipcRenderer.on(channel, update)
    return () => ipcRenderer.removeListener(channel, update)
  }
  contextBridge.exposeInMainWorld('runfacet', {
    view: () => invoke('view'),
    open: request => invoke('open', request),
    showLauncher: () => invoke('launcher'),
    action: request => invoke('action', request),
    openLink: href => invoke('chat-link', href),
    chooseSource: () => invoke('choose-source'),
    copyText: value => invoke('copy-text', value),
    source: reference => invoke('source', reference),
    changes: path => invoke('changes', path),
    previewBounds: rect => invoke('preview-bounds', rect),
    onState: listener => subscribe('state', listener),
    setAppearance: value => invoke('appearance', value),
    onAppearance: listener => subscribe('appearance', listener),
  })
}
