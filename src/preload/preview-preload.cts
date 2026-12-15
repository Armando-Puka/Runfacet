import { contextBridge, ipcRenderer } from 'electron'

if (process.isMainFrame) {
  let action: { id: string; time: number } | undefined
  const runs = new Set<string>()
  window.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const control = event.target.closest('button, a, [role="button"], input, select, textarea')
    const tag = control?.tagName.toLowerCase() ?? event.target.tagName.toLowerCase()
    const name = control?.getAttribute('data-runfacet-action') ||
      (tag === 'button' ? control?.textContent : control?.getAttribute('aria-label'))
    action = { id: crypto.randomUUID(), time: Date.now() }
    ipcRenderer.send('runfacet:interaction', { kind: 'click', control: tag, label: name?.trim().slice(0, 92), actionId: action.id })
  }, { capture: true, passive: true })
  window.addEventListener('change', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    ipcRenderer.send('runfacet:interaction', { kind: 'change', control: event.target.tagName.toLowerCase() })
  }, { capture: true, passive: true })

  function send(id: string, packet: object, actionId?: string | null) {
    try {
      const serialized = JSON.stringify(packet)
      if (!serialized || serialized.length > 65_000) return false
      ipcRenderer.send('runfacet:trace', id, serialized, actionId)
      return true
    } catch { return false }
  }

  contextBridge.exposeInMainWorld('runfacetTrace', {
    begin: (metadata: object) => {
      if (runs.size >= 8) return null
      const id = crypto.randomUUID()
      const actionId = action && Date.now() - action.time < 1500 ? action.id : null
      if (!send(id, { ...metadata, type: 'start' }, actionId)) return null
      runs.add(id)
      return id
    },
    step: (id: string, step: unknown) => runs.has(id) && send(id, { type: 'step', step }),
    finish: (id: string, outcome?: string, options?: { incomplete?: boolean }) => {
      if (runs.delete(id)) send(id, { type: 'finish', outcome, incomplete: options?.incomplete === true })
    },
  })
}
