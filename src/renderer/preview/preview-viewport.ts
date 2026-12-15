import { button, el, icon } from '../dom.js'
import { fitViewport, type Size } from '../../shared/preview-tools.js'
import type { Act, Bridge } from '../../shared/bridge.js'

const presets = [
  { label: 'Fit to panel', glyph: 'fit', size: undefined },
  { label: 'Phone', glyph: 'phone', size: { width: 390, height: 844 } },
  { label: 'Tablet', glyph: 'tablet', size: { width: 768, height: 1024 } },
  { label: 'Desktop', glyph: 'desktop', size: { width: 1440, height: 900 } },
]

function dimension(label: string, value: number) {
  const field = el('input')
  Object.assign(field, { type: 'number', min: 240, max: 2560, required: true, value })
  field.setAttribute('aria-label', label)
  return field
}

export function previewViewport(body: HTMLElement, api: Bridge, act: Act) {
  const stage = el('div', 'preview-area')
  const guest = el('div', 'guest')
  stage.append(guest)
  const set = (size?: Size) => act('preview-size', { size })
  const sizeText = el('span')
  const dimensions = button('', edit, { className: 'pv-size' })
  dimensions.append(sizeText, icon('down'))
  dimensions.setAttribute('aria-label', 'Custom viewport')
  dimensions.setAttribute('aria-haspopup', 'dialog')
  let dialog: HTMLDialogElement | null = null
  let target: Size | undefined
  let visible = false
  let bounds = ''
  const rotate = button('Rotate viewport', () => {
    if (target) void set({ width: target.height, height: target.width })
  }, { icon: 'rotate', only: true })
  const devices = presets.map(({ label, glyph, size }) =>
    button(label, () => set(size), { icon: glyph, only: true,
      tooltip: size ? label + ' · ' + size.width + ' × ' + size.height : label }))
  const tools = el('div', 'pv-devices', devices, dimensions, rotate)
  tools.setAttribute('role', 'group')
  tools.setAttribute('aria-label', 'Viewport size')

  function edit() {
    if (dialog?.open) return
    const modal = dialog = el('dialog', 'chat-dialog pv-custom')
    modal.setAttribute('aria-label', 'Custom viewport')
    modal.setAttribute('closedby', 'any')
    const width = dimension('Width', target?.width ?? Math.max(240, Math.min(2560, stage.clientWidth)))
    const height = dimension('Height', target?.height ?? Math.max(240, Math.min(2560, stage.clientHeight)))
    const form = el('form', '', el('header', '', icon('sliders'), el('strong', '', 'Custom viewport'),
      el('span', 'spacer'), button('Close', () => modal.close(), { icon: 'cross', only: true })),
      el('div', 'pv-dimensions', el('label', '', 'Width', width), '×', el('label', '', 'Height', height)),
      el('p', 'muted', 'Use 240 to 2,560 CSS pixels per side. The page scales to fit the panel.'),
      el('footer', '', button('Fit to panel', () => { modal.close(); void set() }),
        button('Apply size', null, { type: 'submit', className: 'primary' })))
    form.onsubmit = event => {
      event.preventDefault()
      modal.close()
      void set({ width: width.valueAsNumber, height: height.valueAsNumber })
    }
    modal.append(form)
    modal.onclose = () => { modal.remove(); dialog = null }
    document.body.append(modal)
    modal.showModal()
    width.select()
  }

  function hide() {
    if (bounds) void api.previewBounds(null).catch(() => {})
    bounds = ''
  }

  function place() {
    if (!visible || !stage.isConnected || !stage.clientWidth || !stage.clientHeight ||
        document.querySelector('dialog[open], .glass-menu:popover-open, .drawer .guest')) return hide()
    const area = { width: stage.clientWidth, height: stage.clientHeight }
    const { width, height, scale } = fitViewport(area, target)
    guest.style.width = width + 'px'
    guest.style.height = height + 'px'
    const size = target ?? area
    sizeText.textContent = size.width + ' × ' + size.height
    dimensions.dataset.tooltip = 'Custom viewport · ' + sizeText.textContent + ' at ' + Math.round(scale * 100) + '%'
    const rect = guest.getBoundingClientRect()
    if (!rect.width || !rect.height || rect.bottom > innerHeight + 1 || rect.top < 0) return hide()
    // WebContentsView is native. CSS cannot clip or layer a menu above it.
    const key = [rect.x, rect.y, rect.width, rect.height, size.width, size.height, !!target].join(':')
    if (key === bounds) return
    bounds = key
    void api.previewBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }).catch(() => {})
  }
  const observer = new ResizeObserver(place)
  observer.observe(stage)
  observer.observe(body)
  function overlay(event: Event) {
    if (event.target instanceof HTMLDialogElement ||
        event.target instanceof Element && event.target.classList.contains('glass-menu')) place()
  }
  // A menu may be removed before its queued close/toggle event bubbles.
  const overlays = new MutationObserver(place)
  overlays.observe(document.body, { childList: true })
  document.addEventListener('toggle', overlay, true)
  document.addEventListener('close', overlay, true)
  function update(live: boolean, size?: Size) {
    visible = live
    target = size
    stage.hidden = tools.hidden = !live
    stage.classList.toggle('sized', !!target)
    rotate.hidden = !target
    presets.forEach((preset, i) => {
      const option = preset.size
      const selected = !option ? !target : !!target && (
        option.width === target.width && option.height === target.height ||
        option.height === target.width && option.width === target.height)
      devices[i].setAttribute('aria-pressed', String(selected))
    })
    if (live) requestAnimationFrame(place)
    else hide()
  }
  function dispose() {
    visible = false
    observer.disconnect()
    overlays.disconnect()
    dialog?.close()
    document.removeEventListener('toggle', overlay, true)
    document.removeEventListener('close', overlay, true)
    hide()
  }
  return { stage, tools, update, layout: () => requestAnimationFrame(place), dispose }
}
