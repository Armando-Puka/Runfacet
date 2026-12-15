// A single top-layer hint can follow controls in clipped panels and dialogs.
export function installTooltips() {
  const tip = document.createElement('div')
  tip.id = 'control-hint'
  tip.popover = 'manual'
  tip.setAttribute('role', 'tooltip')
  document.body.append(tip)
  let owner: HTMLElement | null, showTimer: ReturnType<typeof setTimeout>, hideTimer: ReturnType<typeof setTimeout>
  const observer = new ResizeObserver(() => {
    if (!owner?.getClientRects().length) dismiss()
    else if (tip.matches(':popover-open')) position()
  })

  function position() {
    if (!owner) return
    const rect = owner.getBoundingClientRect()
    const fitsBelow = innerHeight - rect.bottom >= tip.offsetHeight + 16
    const above = rect.top >= tip.offsetHeight + 16 && !(fitsBelow && owner.closest('.message-actions, .pv-capture, .pv-activity'))
    const left = rect.left + (rect.width - tip.offsetWidth) / 2
    tip.dataset.side = above ? 'above' : 'below'
    tip.style.left = Math.round(Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, left))) + 'px'
    tip.style.top = Math.round(above ? rect.top - tip.offsetHeight - 7 : Math.min(innerHeight - tip.offsetHeight - 8, rect.bottom + 7)) + 'px'
  }

  function dismiss() {
    clearTimeout(showTimer)
    clearTimeout(hideTimer)
    observer.disconnect()
    if (owner?.getAttribute('aria-describedby') === tip.id) owner.removeAttribute('aria-describedby')
    owner = null
    if (tip.matches(':popover-open')) tip.hidePopover()
  }

  function show() {
    if (!owner?.getClientRects().length || !owner.dataset.tooltip) return dismiss()
    tip.textContent = owner.dataset.tooltip
    if (owner.dataset.shortcut) {
      const key = document.createElement('kbd')
      key.textContent = owner.dataset.shortcut
      tip.append(key)
    }
    if (!owner.hasAttribute('aria-describedby')) owner.setAttribute('aria-describedby', tip.id)
    if (!tip.matches(':popover-open')) tip.showPopover()
    position()
  }

  function enter(target: EventTarget | null, immediate: boolean) {
    if (!(target instanceof Element)) return
    if (tip.contains(target)) {
      clearTimeout(hideTimer)
      return
    }
    const control = target.closest<HTMLElement>('[data-tooltip]')
    if (!control || control.getAttribute('aria-expanded') === 'true') return
    if (control === owner) {
      clearTimeout(hideTimer)
      if (immediate) show()
      else if (!tip.matches(':popover-open')) {
        clearTimeout(showTimer)
        showTimer = setTimeout(show, 330)
      }
      return
    }
    const warm = tip.matches(':popover-open')
    dismiss()
    owner = control
    observer.observe(owner)
    if (immediate) show()
    else showTimer = setTimeout(show, warm ? 55 : 330)
  }

  document.addEventListener('pointerover', event => {
    if (event.pointerType !== 'touch' && !event.buttons) enter(event.target, false)
  })
  document.addEventListener('pointerout', event => {
    if (!owner || event.relatedTarget instanceof Node && (owner.contains(event.relatedTarget) || tip.contains(event.relatedTarget))) return
    if (event.target instanceof Node && (owner.contains(event.target) || tip.contains(event.target))) {
      clearTimeout(showTimer)
      hideTimer = setTimeout(dismiss, 90)
    }
  })
  document.addEventListener('focusin', event => {
    // Native popovers restore focus during dismissal. Wait until that operation finishes.
    const target = event.target
    setTimeout(() => {
      if (target instanceof Element && target === document.activeElement && target.matches(':focus-visible')) enter(target, true)
    }, 0)
  })
  document.addEventListener('focusout', event => { if (event.target === owner) dismiss() })
  document.addEventListener('pointerdown', dismiss, true)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && tip.matches(':popover-open')) {
      event.preventDefault()
      event.stopPropagation()
    }
    dismiss()
  }, true)
  document.addEventListener('scroll', dismiss, true)
  window.addEventListener('resize', dismiss)
  window.addEventListener('blur', dismiss)
  document.addEventListener('hint-change', event => {
    if (event.target === owner || (event.detail && event.target instanceof Element && event.target.matches(':hover, :focus-visible'))) enter(event.target, true)
  })
}
