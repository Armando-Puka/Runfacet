const glyphs = {
  map: 'Workflow', chat: 'MessagesSquare', evidence: 'CodeXml', preview: 'PanelTop',
  open: 'FolderOpen', remote: 'CloudDownload', pull: 'GitPullRequest', detach: 'SquareArrowOutUpRight',
  dock: 'PanelTopClose', arrow: 'ArrowRight', back: 'ArrowLeft', cross: 'X', stop: 'Square',
  send: 'Send', interface: 'Monitor', entry: 'LogIn', logic: 'GitBranch', data: 'Database',
  integration: 'Plug', reload: 'RotateCw', file: 'FileText', copy: 'Copy', paperclip: 'Paperclip',
  markdown: 'FileCode', terminal: 'Terminal', flask: 'FlaskConical', atom: 'Atom', record: 'CircleDot',
  play: 'Play', pause: 'Pause', compare: 'GitCompareArrows', history: 'History', activity: 'Activity',
}

export function svg(tag, attributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  return element
}
export function icon(name) {
  const attributes = { width: 17, height: 17, 'stroke-width': 1.65, 'aria-hidden': 'true' }
  if (name !== 'logo') {
    const lucide = window.lucide
    return lucide.createElement(lucide[glyphs[name]], attributes)
  }
  const image = svg('svg', { ...attributes, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
  image.append(svg('path', { d: 'M12 2 21 7v10l-9 5-9-5V7z M8 16V8h5a2 2 0 0 1 0 4H8m4 0 4 4' }))
  return image
}
export function el(tag, className, ...children) {
  const element = document.createElement(tag)
  if (className) element.className = className
  element.append(...children.flat().filter(child => child !== null && child !== undefined))
  return element
}
export function button(label, onClick, options = {}) {
  const element = el('button', options.className || '', options.icon ? icon(options.icon) : null, options.only ? null : label)
  element.type = options.type || 'button'
  if (options.only) {
    element.title = label
    element.setAttribute('aria-label', label)
  }
  if (onClick) element.addEventListener('click', onClick)
  element.disabled = Boolean(options.disabled)
  return element
}
export function empty(symbol, title, description, extra) {
  return el('div', 'empty', el('div', 'empty-icon', icon(symbol)), el('strong', '', title),
    description ? el('p', '', description) : null, extra)
}
export function picker(label, choices, selected, onChange) {
  const dropdown = el('select', 'select')
  dropdown.setAttribute('aria-label', label)
  for (const [id, title] of choices) {
    const option = el('option', '', title)
    option.value = id
    dropdown.append(option)
  }
  dropdown.value = selected ?? ''
  dropdown.onchange = () => onChange(dropdown.value)
  return dropdown
}
export function titleBar(name, subtitle, symbol, extra) {
  return el('header', 'panel-title', icon(symbol), el('h2', '', name),
    subtitle ? el('span', 'panel-subtitle', subtitle) : null, el('span', 'spacer'), extra)
}
