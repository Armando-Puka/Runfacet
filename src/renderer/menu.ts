import { button, el, icon } from './dom.js'

export interface Option {
  label: string
  glyph?: string
  selected?: boolean
  description?: string
  run(): void
  danger?: boolean
  disabled?: boolean
}
let current: { anchor: HTMLElement; close(): void } | null

export function popup(anchor: HTMLElement, options: Option[], title: string) {
  // Native light dismissal runs before click. Keep the trigger inside the
  // dismissal boundary so a second click only closes the existing menu.
  const toggleOff = current?.anchor === anchor
  current?.close()
  if (toggleOff) return
  const menu = el('div', 'glass-menu')
  menu.popover = 'manual'
  const events = new AbortController()
  const { signal } = events
  const observer = new ResizeObserver(() => {
    if (!anchor.getClientRects().length) close()
  })
  function close() {
    if (signal.aborted) return
    events.abort()
    observer.disconnect()
    current = null
    anchor.setAttribute('aria-expanded', 'false')
    if (menu.matches(':popover-open')) menu.hidePopover()
    menu.remove()
  }
  current = { anchor, close }
  observer.observe(anchor)
  function outside(event: Event) {
    if (!(event.target instanceof Node)) return
    if (!menu.contains(event.target) && !anchor.contains(event.target)) close()
  }
  document.addEventListener('pointerdown', outside, { signal, capture: true })
  document.addEventListener('focusin', outside, { signal })
  document.addEventListener('scroll', event => {
    if (event.target instanceof Node && event.target.contains(anchor)) close()
  }, { signal, capture: true })
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
    anchor.focus()
  }, { signal, capture: true })
  window.addEventListener('resize', close, { signal })
  window.addEventListener('blur', close, { signal })
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', title)
  menu.append(el('div', 'menu-title', title))
  const items = options.map(({ label, glyph, selected, description, run, danger, disabled }) => {
    const control = button('', () => {
      close()
      anchor.focus()
      run()
    }, { icon: glyph, disabled, className: danger ? 'danger' : '' })
    control.append(el('span', '', label, description ? el('small', '', description) : null))
    control.setAttribute('role', selected == null ? 'menuitem' : 'menuitemradio')
    if (selected != null) control.setAttribute('aria-checked', String(selected))
    control.setAttribute('aria-label', label)
    if (selected) control.append(icon('check'))
    return control
  })
  menu.append(...items)
  document.body.append(menu)
  anchor.setAttribute('aria-expanded', 'true')
  menu.showPopover()
  const rect = anchor.getBoundingClientRect()
  const above = rect.top > innerHeight - rect.bottom
  menu.style.maxHeight = Math.max(110, (above ? rect.top : innerHeight - rect.bottom) - 18) + 'px'
  menu.style.left = Math.max(9, Math.min(innerWidth - menu.offsetWidth - 9, rect.right - menu.offsetWidth)) + 'px'
  menu.style.top = (above ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6) + 'px'
  const enabled = items.filter(item => !item.disabled)
  const active = items[options.findIndex(option => option.selected)] ?? enabled[0]
  active?.focus({ preventScroll: true })
  if (active && active.offsetTop + active.offsetHeight > menu.clientHeight) menu.scrollTop = active.offsetTop - menu.clientHeight / 2
  let prefix = '', lastKey = 0
  menu.onkeydown = event => {
    const index = enabled.findIndex(item => item === document.activeElement)
    if (event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      prefix = (event.timeStamp - lastKey > 700 ? '' : prefix) + event.key.toLowerCase()
      lastKey = event.timeStamp
      enabled.find(item => item.getAttribute('aria-label')?.toLowerCase().startsWith(prefix))?.focus()
      return
    }
    if (event.key === 'Tab') {
      close()
      anchor.focus()
      return
    }
    const step = { ArrowUp: -1, ArrowDown: 1, Home: -index, End: enabled.length - index - 1 }[event.key]
    if (step == null) return
    event.preventDefault()
    enabled[(index + step + enabled.length) % enabled.length]?.focus()
  }
}

export function picker<T extends string>(label: string, choices: [T, string, string?, string?][], selected: T,
  onChange: (value: T) => void, className = '') {
  const control = Object.assign(button('', open, { className: 'select ' + className }), { setChoice })
  control.setAttribute('aria-label', label)
  control.setAttribute('aria-haspopup', 'menu')
  control.setAttribute('aria-expanded', 'false')

  function open() {
    popup(control, choices.map(([value, title, glyph, description]) => ({
      label: title, glyph, description, selected: value === selected,
      run: () => {
        if (selected === value) return
        control.setChoice(value)
        onChange(value)
      },
    })), label)
  }

  function setChoice(value: T) {
    selected = value
    const [, title, glyph] = choices.find(choice => choice[0] === value) ?? choices[0] ?? ['', label]
    control.replaceChildren(el('span', '', title), icon('down'))
    if (glyph) control.prepend(icon(glyph))
    control.setAttribute('aria-description', title)
  }
  control.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open()
  }
  control.setChoice(selected)
  return control
}
