const { ipcRenderer } = require('electron')

if (process.isMainFrame) {
  window.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const control = event.target.closest('button, a, [role="button"], input, select, textarea')
    const tag = control?.tagName.toLowerCase() ?? event.target.tagName.toLowerCase()
    const name = control?.getAttribute('data-runfacet-action') ||
      (tag === 'button' ? control.textContent : control?.getAttribute('aria-label'))
    ipcRenderer.send('runfacet:interaction', { kind: 'click', control: tag, label: name?.trim().slice(0, 92) })
  }, { capture: true, passive: true })
  window.addEventListener('change', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    ipcRenderer.send('runfacet:interaction', { kind: 'change', control: event.target.tagName.toLowerCase() })
  }, { capture: true, passive: true })
}
